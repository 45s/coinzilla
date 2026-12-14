import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { copyFile, lstat, mkdir, readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"

/**
 * Require an actual directory rather than a symlink or another filesystem object.
 *
 * @param {string} directory
 * @returns {Promise<void>}
 */
export async function assertRealDirectory(directory) {
  const directoryStats = await lstat(directory)
  if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
    throw new Error(`Expected a real directory, not a symbolic link: ${directory}`)
  }
}

/**
 * List regular files recursively, rejecting symlinks and special filesystem entries.
 *
 * @param {{directory: string, relative?: string, includeEntry?: (input: {entry: import('node:fs').Dirent, relativePath: string}) => boolean, entryContext?: "DEV data"}} options
 * @returns {Promise<string[]>} Sorted, portable relative paths.
 */
export async function listRegularFiles({
  directory,
  relative = "",
  includeEntry = () => true,
  entryContext,
} = {}) {
  const current = relative ? path.join(directory, relative) : directory
  const entries = await readdir(current, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const childRelative = relative ? path.join(relative, entry.name) : entry.name
    if (!includeEntry({
      entry,
      relativePath: childRelative,
    })) {
      continue
    }
    const filename = path.join(directory, childRelative)
    const fileStats = await lstat(filename)
    if (fileStats.isSymbolicLink()) {
      const message = entryContext === "DEV data"
        ? `Refusing to inspect a symbolic link in DEV data: ${filename}`
        : `Archive contains a symbolic link: ${filename}`
      throw new Error(message)
    }
    if (fileStats.isDirectory()) {
      files.push(...await listRegularFiles({
        directory,
        relative: childRelative,
        includeEntry,
        entryContext,
      }))
    } else if (fileStats.isFile()) {
      files.push(childRelative.split(path.sep).join("/"))
    } else {
      const message = entryContext === "DEV data"
        ? `DEV data contains a non-regular file: ${filename}`
        : `Archive contains a non-regular file: ${filename}`
      throw new Error(message)
    }
  }
  return files.sort()
}

/**
 * Inventory a regular archive tree and calculate its total byte size.
 *
 * @param {{directory: string, includeEntry?: (input: {entry: import('node:fs').Dirent, relativePath: string}) => boolean, entryContext?: "DEV data"}} options
 * @returns {Promise<{files: string[], totalBytes: number}>}
 */
export async function getTreeSize({ directory, includeEntry, entryContext } = {}) {
  const files = await listRegularFiles({
    directory,
    includeEntry,
    entryContext,
  })
  let totalBytes = 0
  for (const relativePath of files) {
    totalBytes += (await stat(path.join(directory, relativePath))).size
  }
  return {
    files,
    totalBytes,
  }
}

/**
 * Calculate a SHA-256 digest by streaming a file rather than buffering it whole.
 *
 * @param {string} filename
 * @returns {Promise<string>}
 */
export async function sha256File(filename) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk)
  }
  return hash.digest("hex")
}


function createArchiveTreeEntryError({ sourcePath, entryContext, kind } = {}) {
  if (kind === "symbolic-link") {
    const message = entryContext === "DEV data"
      ? `Refusing to archive a symbolic link in DEV data: ${sourcePath}`
      : `Refusing to archive a symbolic link: ${sourcePath}`
    return new Error(message)
  }
  const message = entryContext === "DEV data"
    ? `Refusing to archive a non-regular DEV data entry: ${sourcePath}`
    : `Refusing to archive a non-regular session entry: ${sourcePath}`
  return new Error(message)
}

async function copyRegularTreeDirectory({
  sourceDirectory,
  destinationDirectory,
  relativePath,
  copyRegularFile,
  includeEntry,
  entryContext,
  onFileCopied,
} = {}) {
  await mkdir(path.join(destinationDirectory, relativePath), {
    recursive: false,
    mode: 0o700,
  })
  await copyRegularTree({
    sourceDirectory,
    destinationDirectory,
    relative: relativePath,
    copyRegularFile,
    includeEntry,
    entryContext,
    onFileCopied,
  })
}

async function copyRegularTreeEntry({
  entry,
  sourceDirectory,
  destinationDirectory,
  relative,
  copyRegularFile,
  includeEntry,
  entryContext,
  onFileCopied,
} = {}) {
  const relativePath = path.join(relative, entry.name)
  if (!includeEntry({
    entry,
    relativePath,
  })) {
    return
  }
  const sourcePath = path.join(sourceDirectory, relativePath)
  const destinationPath = path.join(destinationDirectory, relativePath)
  const sourceStats = await lstat(sourcePath)
  if (sourceStats.isSymbolicLink()) {
    throw createArchiveTreeEntryError({
      sourcePath,
      entryContext,
      kind: "symbolic-link",
    })
  }
  if (sourceStats.isDirectory()) {
    await copyRegularTreeDirectory({
      sourceDirectory,
      destinationDirectory,
      relativePath,
      copyRegularFile,
      includeEntry,
      entryContext,
      onFileCopied,
    })
    return
  }
  if (sourceStats.isFile()) {
    const copiedSize = await copyRegularFile({
      sourcePath,
      destinationPath,
      sourceStats,
    })
    await onFileCopied?.({
      relativePath: relativePath.split(path.sep).join("/"),
      size: copiedSize ?? sourceStats.size,
    })
    return
  }
  throw createArchiveTreeEntryError({
    sourcePath,
    entryContext,
    kind: "special-entry",
  })
}

/**
 * Copy a regular directory tree without following links or accepting special files.
 * A caller may inject a stronger file-copy operation (for example, a stable snapshot).
 *
 * @param {{sourceDirectory: string, destinationDirectory: string, relative?: string, copyRegularFile?: (input: {sourcePath: string, destinationPath: string, sourceStats: import("node:fs").Stats}) => Promise<number|void>, includeEntry?: (input: {entry: import("node:fs").Dirent, relativePath: string}) => boolean, entryContext?: "DEV data", onFileCopied?: (input: {relativePath: string, size: number}) => void}} options
 * @returns {Promise<void>}
 */
export async function copyRegularTree({
  sourceDirectory,
  destinationDirectory,
  relative = "",
  copyRegularFile = async ({ sourcePath, destinationPath, sourceStats }) => {
    await copyFile(sourcePath, destinationPath)
    return sourceStats.size
  },
  includeEntry = () => true,
  entryContext,
  onFileCopied,
} = {}) {
  const source = relative ? path.join(sourceDirectory, relative) : sourceDirectory
  const destination = relative ? path.join(destinationDirectory, relative) : destinationDirectory
  await mkdir(destination, {
    recursive: true,
    mode: 0o700,
  })
  const entries = await readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    await copyRegularTreeEntry({
      entry,
      sourceDirectory,
      destinationDirectory,
      relative,
      copyRegularFile,
      includeEntry,
      entryContext,
      onFileCopied,
    })
  }
}
/**
 * Read JSON only from a regular file. Symbolic links and non-regular entries
 * return null; missing files reject with ENOENT, and malformed JSON rejects
 * with the JSON parser error.
 *
 * @param {string} filename
 * @returns {Promise<unknown|null>}
 */
export async function readRegularJsonFile(filename) {
  const fileStats = await lstat(filename)
  if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
    return null
  }
  return JSON.parse(await readFile(filename, "utf8"))
}

/**
 * Hash every regular file in an archive and report monotonic progress.
 *
 * @param {{directory: string, artifactProvenance?: Array<{archivePath: string, sourcePath: string}>, onFileHashed?: (progress: object) => void}} options
 * @returns {Promise<Array<{path: string, size: number, sha256: string, sourcePath?: string}>>}
 */
export async function createArchiveFileEntries({
  directory,
  artifactProvenance = [],
  onFileHashed,
} = {}) {
  const { files, totalBytes } = await getTreeSize({ directory })
  const provenanceByArchivePath = new Map(
    artifactProvenance.map((artifact) => [artifact.archivePath, artifact]),
  )
  const entries = []
  let completedBytes = 0
  for (const relativePath of files) {
    const filename = path.join(directory, relativePath)
    const fileStats = await stat(filename)
    const provenance = provenanceByArchivePath.get(relativePath)
    entries.push({
      path: relativePath,
      size: fileStats.size,
      sha256: await sha256File(filename),
      ...(provenance ? { sourcePath: provenance.sourcePath } : {}),
    })
    completedBytes += fileStats.size
    await onFileHashed?.({
      relativePath,
      completedFiles: entries.length,
      totalFiles: files.length,
      completedBytes,
      totalBytes,
    })
  }
  return entries
}

/**
 * Verify the manifest inventory, file sizes and hashes. Optional per-file
 * validation lets callers enforce formats such as readable gzip streams.
 *
 * @param {{directory: string, manifest: {files: Array<{path: string, size: number, sha256: string}>}, verifyFile?: (input: {filename: string, entry: object}) => Promise<void>}} options
 * @returns {Promise<void>}
 */
export async function verifyArchiveFiles({
  directory,
  manifest,
  verifyFile,
} = {}) {
  const expectedPaths = manifest.files.map((entry) => entry.path).sort()
  const actualPaths = (await listRegularFiles({ directory }))
    .filter((filename) => filename !== "manifest.json")
  if (JSON.stringify(expectedPaths) !== JSON.stringify(actualPaths)) {
    throw new Error("Archive file inventory does not match its manifest.")
  }
  for (const entry of manifest.files) {
    const filename = path.join(directory, entry.path)
    const fileStats = await stat(filename)
    if (fileStats.size !== entry.size || await sha256File(filename) !== entry.sha256) {
      throw new Error(`Archive checksum or size verification failed: ${entry.path}`)
    }
    await verifyFile?.({
      filename,
      entry,
    })
  }
}
