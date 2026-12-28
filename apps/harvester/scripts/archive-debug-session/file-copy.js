import { createHash, randomUUID, lstat, link, rename, rm, stat, writeFile, createReadStream, createWriteStream, Readable, pipeline, createGzip, path, copyRegularTree, sha256File } from "./shared.js"

export async function sha256FileRange({ filename, size } = {}) {
  const hash = createHash("sha256")
  if (size > 0) {
    for await (const chunk of createReadStream(filename, {
        start: 0,
        end: size - 1,
      })) {
      hash.update(chunk)
    }
  }
  return hash.digest("hex")
}

export async function copyFileRange({ sourcePath, destinationPath, size, compressed = false } = {}) {
  if (size === 0) {
    if (compressed) {
      await pipeline(Readable.from([]), createGzip({ level: 6 }), createWriteStream(destinationPath, {
        flags: "wx",
        mode: 0o600,
      }))
    } else {
      await writeFile(destinationPath, "", {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      })
    }
    return
  }
  // Read only the prefix observed before copying so a live append-only writer can continue safely.
  const source = createReadStream(sourcePath, {
    start: 0,
    end: size - 1,
  })
  if (compressed) {
    await pipeline(source, createGzip({ level: 6 }), createWriteStream(destinationPath, {
      flags: "wx",
      mode: 0o600,
    }))
    return
  }
  await pipeline(source, createWriteStream(destinationPath, {
      flags: "wx",
      mode: 0o600,
    }))
}

export async function copyStableFile({ sourcePath, destinationPath } = {}) {
  const before = await lstat(sourcePath)
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new Error(`Refusing to snapshot a non-regular file: ${sourcePath}`)
  }
  const sourceSha256Before = await sha256FileRange({
      filename: sourcePath,
      size: before.size,
    })
  const temporaryPath = `${destinationPath}.${randomUUID()}.tmp`
  try {
    await copyFileRange({
      sourcePath,
      destinationPath: temporaryPath,
      size: before.size,
    })
    const after = await lstat(sourcePath)
    const sourceSha256After = await sha256FileRange({
      filename: sourcePath,
      size: before.size,
    })
    const copiedSha256 = await sha256File(temporaryPath)
    if (
      after.isSymbolicLink()
      || !after.isFile()
      || before.dev !== after.dev
      || before.ino !== after.ino
      || after.size < before.size
      || sourceSha256Before !== sourceSha256After
      || sourceSha256Before !== copiedSha256
    ) {
      throw new Error(`Source file was replaced, truncated, or modified before the snapshot boundary: ${sourcePath}`)
    }
    const copied = await lstat(temporaryPath)
    if (copied.size !== before.size) {
      throw new Error(`Snapshot copy size changed while collecting: ${sourcePath}`)
    }
    await rename(temporaryPath, destinationPath)
    return before.size
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  }
}

export async function writeCompressedTemporaryFile({ sourcePath, temporaryPath, sourceAlreadyCompressed, sourceSize } = {}) {
  if (sourceAlreadyCompressed) {
    await copyFileRange({
      sourcePath,
      destinationPath: temporaryPath,
      size: sourceSize,
    })
    return
  }
  await copyFileRange({
    sourcePath,
    destinationPath: temporaryPath,
    size: sourceSize,
    compressed: true,
  })
}

export async function assertSourceFileStable({ sourcePath, sourceBefore, sourceSha256Before } = {}) {
  const sourceAfter = await lstat(sourcePath)
  const sourceSha256After = await sha256FileRange({
    filename: sourcePath,
    size: sourceBefore.size,
  })
  const sourceChanged = sourceSha256Before !== sourceSha256After
    || sourceAfter.isSymbolicLink()
    || !sourceAfter.isFile()
    || sourceBefore.dev !== sourceAfter.dev
    || sourceBefore.ino !== sourceAfter.ino
    || sourceAfter.size < sourceBefore.size
  if (sourceChanged) {
    throw new Error(`Source file was replaced, truncated, or modified before the snapshot boundary: ${sourcePath}`)
  }
  return sourceSha256After
}

export async function copyCompressedFile({ sourcePath, destinationPath, childRelative, onFileCopied } = {}) {
  const sourceBefore = await lstat(sourcePath)
  if (sourceBefore.isSymbolicLink() || !sourceBefore.isFile()) {
    throw new Error(`Refusing to compress a non-regular source file: ${sourcePath}`)
  }
  const sourceSha256Before = await sha256FileRange({
    filename: sourcePath,
    size: sourceBefore.size,
  })
  const sourceAlreadyCompressed = /\.gz$/i.test(childRelative)
  const compressedRelative = sourceAlreadyCompressed ? childRelative : `${childRelative}.gz`
  const temporaryPath = `${destinationPath}.${randomUUID()}.tmp`
  let sourceSha256After
  try {
    await writeCompressedTemporaryFile({
      sourcePath,
      temporaryPath,
      sourceAlreadyCompressed,
      sourceSize: sourceBefore.size,
    })
    sourceSha256After = await assertSourceFileStable({
      sourcePath,
      sourceBefore,
      sourceSha256Before,
    })
    try {
      // Publish the completed temporary file without ever replacing an existing archive path.
      // Two source names can normalize to the same .gz destination (for example,
      // harvester.log and harvester.log.gz); that is an evidence collision, not an overwrite.
      await link(temporaryPath, destinationPath)
    } catch (error) {
      if (error?.code === "EEXIST") {
        throw new Error(`Archive path collision: multiple source files map to ${destinationPath}.`, {
          cause: error,
        })
      }
      throw error
    }
    await rm(temporaryPath, { force: true })
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  }
  const archiveStats = await stat(destinationPath)
  await onFileCopied?.({
    relativePath: compressedRelative.split(path.sep).join("/"),
    sourceRelativePath: childRelative.split(path.sep).join("/"),
    sourceSize: sourceBefore.size,
    sourceSha256: sourceSha256After,
    size: archiveStats.size,
    archiveSha256: await sha256File(destinationPath),
    compression: sourceAlreadyCompressed ? "source-gzip-preserved" : "gzip-created",
  })
}

export async function copyCompressedTree({
  sourceDirectory,
  destinationDirectory,
  relative = "",
  onFileCopied,
} = {}) {
  await copyRegularTree({
    sourceDirectory,
    destinationDirectory,
    relative,
    copyRegularFile: async ({ sourcePath, destinationPath }) => {
      const childRelative = path.relative(destinationDirectory, destinationPath)
      const compressedRelative = childRelative.toLowerCase().endsWith(".gz") ? childRelative : `${childRelative}.gz`
      await copyCompressedFile({
        sourcePath,
        destinationPath: path.join(destinationDirectory, compressedRelative),
        childRelative,
        onFileCopied,
      })
    },
  })
}
