import { lstat, mkdir, readdir, stat, writeFile, createReadStream, createWriteStream, finished, pipeline, createInterface, createGzip, path, copyRegularTree, getTreeSize, readRegularJsonFile, UUID_PATTERN } from "./shared.js"

export function resolveArchiveDataDirectory({ packageDirectory, env } = {}) {
  const configuredDirectory = env.HARVESTER_DATABASE_DIRECTORY
  if (configuredDirectory === undefined) {
    return path.join(packageDirectory, "data")
  }
  if (
    typeof configuredDirectory !== "string"
    || configuredDirectory.trim() !== configuredDirectory
    || configuredDirectory === ""
    || !path.isAbsolute(configuredDirectory)
  ) {
    throw new TypeError("HARVESTER_DATABASE_DIRECTORY must be a non-empty absolute path before archiving.")
  }
  const resolvedDirectory = path.resolve(configuredDirectory)
  if (path.parse(resolvedDirectory).root === resolvedDirectory) {
    throw new TypeError("HARVESTER_DATABASE_DIRECTORY must not be a filesystem root before archiving.")
  }
  return resolvedDirectory
}

export async function copyCompressedTree({ sourceDirectory, destinationDirectory, relative = "", onFileCopied } = {}) {
  await copyRegularTree({
    sourceDirectory,
    destinationDirectory,
    relative,
    copyRegularFile: async ({ sourcePath, destinationPath }) => {
      const childRelative = path.relative(destinationDirectory, destinationPath)
      const compressedRelative = `${childRelative}.gz`
      const compressedPath = path.join(destinationDirectory, compressedRelative)
      await pipeline(
        createReadStream(sourcePath),
        createGzip({ level: 6 }),
        createWriteStream(compressedPath, {
          flags: "w",
          mode: 0o600,
        }),
      )
      const { size } = await stat(compressedPath)
      await onFileCopied?.({
        relativePath: compressedRelative.split(path.sep).join("/"),
        size,
      })
      return size
    },
  })
}

export function isCompletedTestnetSession({ identity, completion } = {}) {
  return (
    identity?.application === "harvester"
    && identity?.formatVersion === 1
    && identity?.environment === "testnet"
    && UUID_PATTERN.test(identity?.runtimeSessionId ?? "")
    && completion?.runtimeSessionId === identity.runtimeSessionId
    && completion?.logStreamsComplete === true
  )
}

export async function readCompletedTestnetSession(sessionDirectory) {
  try {
    const identityFilename = path.join(sessionDirectory, "process-identity.json")
    const completionFilename = path.join(sessionDirectory, "process-completed.json")
    const [identity, completion] = await Promise.all([
      readRegularJsonFile(identityFilename),
      readRegularJsonFile(completionFilename),
    ])
    return isCompletedTestnetSession({
      identity,
      completion,
    }) ? identity : null
  } catch {
    return null
  }
}

export async function findNewestCompletedTestnetSession(sessionsDirectory) {
  const sessionNames = (await readdir(sessionsDirectory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .toReversed()
  for (const sessionName of sessionNames) {
    const identity = await readCompletedTestnetSession(path.join(sessionsDirectory, sessionName))
    if (identity) {
      return {
        sessionName,
        identity,
      }
    }
  }
  throw new Error("No completed TESTNET DEV session with valid process identity was found under logs/sessions; run pnpm dev and stop it gracefully before archiving.")
}

export async function copyLogRootEntry({
  entry,
  sourceDirectory,
  destinationDirectory,
  selectedSessionName,
  runtimeSessionId,
  onFileCopied,
} = {}) {
  const sourcePath = path.join(sourceDirectory, entry.name)
  const sourceStats = await lstat(sourcePath)
  if (sourceStats.isSymbolicLink() || !sourceStats.isDirectory()) {
    throw new Error(`Log root entry must be a real directory: ${sourcePath}`)
  }
  if (entry.name === "sessions") {
    await copyCompressedTree({
      sourceDirectory,
      destinationDirectory,
      relative: path.join("sessions", selectedSessionName),
      onFileCopied,
    })
    return
  }
  if (entry.name === "cumulative") {
    await copyCumulativeTailTree({
      sourceDirectory,
      destinationDirectory,
      relative: "cumulative",
      runtimeSessionId,
      onFileCopied,
    })
    return
  }
  throw new Error("The logs root contains unsupported entries; refusing to archive unclassified log data.")
}

export async function copySelectedLogs({ sourceDirectory, destinationDirectory, onFileCopied } = {}) {
  await mkdir(destinationDirectory, {
    recursive: true,
    mode: 0o700,
  })
  const entries = await readdir(sourceDirectory, { withFileTypes: true })
  const allowedEntries = entries.filter((entry) => ["sessions", "cumulative"].includes(entry.name))
  if (allowedEntries.length !== entries.length) {
    throw new Error("The logs root contains unsupported entries; refusing to archive unclassified log data.")
  }
  const sessionsEntry = entries.find((entry) => entry.name === "sessions" && entry.isDirectory())
  if (!sessionsEntry) {
    throw new Error("The logs/sessions directory is missing; refusing to publish an archive without session evidence.")
  }
  const sessionsDirectory = path.join(sourceDirectory, "sessions")
  const selection = await findNewestCompletedTestnetSession(sessionsDirectory)
  for (const entry of entries) {
    await copyLogRootEntry({
      entry,
      sourceDirectory,
      destinationDirectory,
      selectedSessionName: selection.sessionName,
      runtimeSessionId: selection.identity.runtimeSessionId,
      onFileCopied,
    })
  }
  return selection.identity
}

export async function visitSessionLogRecords({ filename, runtimeSessionId, visit } = {}) {
  const lines = createInterface({
    input: createReadStream(filename),
    crlfDelay: Infinity,
  })
  for await (const line of lines) {
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (record?.context?.runtimeSessionId === runtimeSessionId) {
      await visit(line)
    }
  }
}

export async function copySessionFilteredTailFile({ source, destination, runtimeSessionId } = {}) {
  let totalBytes = 0
  await visitSessionLogRecords({
    filename: source,
    runtimeSessionId,
    visit: (line) => {
      totalBytes += Buffer.byteLength(line) + 1
    },
  })
  if (totalBytes === 0) {
    await writeFile(destination, "", {
      encoding: "utf8",
      mode: 0o600,
    })
    return 0
  }
  const bytesToKeep = Math.max(1, Math.ceil(totalBytes * 0.05))
  const startOffset = totalBytes - bytesToKeep
  let currentOffset = 0
  const output = createWriteStream(destination, {
    flags: "w",
    mode: 0o600,
  })
  try {
    await visitSessionLogRecords({
      filename: source,
      runtimeSessionId,
      visit: async (line) => {
        const recordBytes = Buffer.from(`${line}\n`)
        const recordStart = currentOffset
        currentOffset += recordBytes.length
        if (currentOffset <= startOffset) {
          return
        }
        const selectedBytes = recordBytes.subarray(Math.max(0, startOffset - recordStart))
        await new Promise((...callbacks) => {
          const [resolve, reject] = callbacks
          output.write(selectedBytes, (error) => {
            if (error) {
              reject(error)
              return
            }
            resolve()
          })
        })
      },
    })
    output.end()
    await finished(output)
  } catch (error) {
    output.destroy()
    throw error
  }
  return bytesToKeep
}

export async function copyCumulativeTailTree({
  sourceDirectory,
  destinationDirectory,
  relative,
  runtimeSessionId,
  onFileCopied,
} = {}) {
  const source = path.join(sourceDirectory, relative)
  const destination = path.join(destinationDirectory, relative)
  await mkdir(destination, {
    recursive: true,
    mode: 0o700,
  })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const childRelative = path.join(relative, entry.name)
    const sourcePath = path.join(sourceDirectory, childRelative)
    const destinationPath = path.join(destinationDirectory, childRelative)
    const sourceStats = await lstat(sourcePath)
    if (sourceStats.isSymbolicLink()) {
      throw new Error(`Refusing to archive a symbolic link: ${sourcePath}`)
    }
    if (sourceStats.isDirectory()) {
      await copyCumulativeTailTree({
        sourceDirectory,
        destinationDirectory,
        relative: childRelative,
        runtimeSessionId,
        onFileCopied,
      })
    } else if (sourceStats.isFile()) {
      if (path.basename(sourcePath) === "terminal.log") {
        continue
      }
      const size = await copySessionFilteredTailFile({
        source: sourcePath,
        destination: destinationPath,
        runtimeSessionId,
      })
      await onFileCopied?.({
        relativePath: childRelative.split(path.sep).join("/"),
        size,
      })
    } else {
      throw new Error(`Refusing to archive a non-regular session entry: ${sourcePath}`)
    }
  }
}

export async function getDevelopmentDataTreeSize(directory) {
  return getTreeSize({
    directory,
    includeEntry: ({ relativePath }) => relativePath !== "production",
    entryContext: "DEV data",
  })
}

export async function copyDevelopmentDataTree({ sourceDirectory, destinationDirectory, onFileCopied } = {}) {
  await copyRegularTree({
    sourceDirectory,
    destinationDirectory,
    includeEntry: ({ relativePath }) => relativePath !== "production",
    entryContext: "DEV data",
    onFileCopied,
  })
}
