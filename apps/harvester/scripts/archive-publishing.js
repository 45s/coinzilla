import { mkdir, lstat, mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { copyRegularTree, listRegularFiles } from "./archive-files.js"
import { runArchiveGit } from "./archive-git.js"

function reportProgress({ onProgress, message }) {
  onProgress?.(message)
}

async function createRemoteArchiveDirectory({ checkout, archiveName } = {}) {
  const remoteDirectory = path.join(checkout, "archives", archiveName)
  try {
    await mkdir(remoteDirectory, {
      recursive: false,
      mode: 0o700,
    })
    return {
      directory: remoteDirectory,
      alreadyExists: false,
    }
  } catch (error) {
    if (error.code !== "EEXIST") {
      throw error
    }
    const existingStats = await lstat(remoteDirectory)
    if (existingStats.isSymbolicLink() || !existingStats.isDirectory()) {
      throw new Error(`Remote archive destination is not a regular directory: archives/${archiveName}`, {
        cause: error,
      })
    }
    return {
      directory: remoteDirectory,
      alreadyExists: true,
    }
  }
}

async function verifyRemoteArchiveFiles({ directory, archiveName, localFiles, checkout, runGit } = {}) {
  for (const relativePath of localFiles) {
    const localBlob = await runGit(["hash-object", path.join(directory, relativePath)])
    const remotePath = `HEAD:archives/${archiveName}/${relativePath.split(path.sep).join("/")}`
    const remoteBlob = await runGit(["rev-parse", remotePath], { cwd: checkout })
    if (localBlob !== remoteBlob) {
      throw new Error(`Remote archive content verification failed: ${relativePath}`)
    }
  }
}

async function verifyExistingArchive({
  directory,
  archiveName,
  remote,
  runGit,
  checkout,
  onProgress,
} = {}) {
  const localFiles = await listRegularFiles({ directory })
  const remoteFilesOutput = await runGit(
    ["ls-tree", "-r", "--name-only", "HEAD", "--", `archives/${archiveName}`],
    { cwd: checkout },
  )
  const remotePrefix = `archives/${archiveName}/`
  const remoteFiles = remoteFilesOutput
    ? remoteFilesOutput.split("\n").map((filename) => filename.slice(remotePrefix.length)).sort()
    : []
  if (JSON.stringify(localFiles) !== JSON.stringify(remoteFiles)) {
    throw new Error("Remote archive already exists with a different file inventory; refusing to overwrite.")
  }
  await verifyRemoteArchiveFiles({
    directory,
    archiveName,
    localFiles,
    checkout,
    runGit,
  })
  const existingCommit = await runGit(["rev-parse", "HEAD"], { cwd: checkout })
  const remoteHead = await runGit(["ls-remote", "--heads", remote, "refs/heads/main"])
  if (remoteHead.split(/\s+/)[0] !== existingCommit) {
    throw new Error("The archive exists in the cloned remote history, but remote main advanced during verification.")
  }
  reportProgress({
    onProgress,
    message: "Publishing: existing archive verified; no upload needed.",
  })
  return {
    commit: existingCommit,
    fileCount: localFiles.length,
    alreadyPublished: true,
  }
}

async function publishNewArchive({
  directory,
  archiveName,
  runGit,
  checkout,
  remoteArchiveDirectory,
  commitMessage,
  remote,
  copyRegularFile,
  onProgress,
} = {}) {
  await copyRegularTree({
    sourceDirectory: directory,
    destinationDirectory: remoteArchiveDirectory,
    copyRegularFile,
  })
  reportProgress({
    onProgress,
    message: "Publishing: copied archive into checkout; staging files...",
  })
  await runGit(["add", "--", `archives/${archiveName}`], { cwd: checkout })
  await runGit([
    "-c", "user.name=Coinzilla Harvester",
    "-c", "user.email=harvester-archive@users.noreply.github.com",
    "commit", "-m", commitMessage,
  ], { cwd: checkout })
  const localCommit = await runGit(["rev-parse", "HEAD"], { cwd: checkout })
  reportProgress({
    onProgress,
    message: "Publishing: pushing to GitHub (Git transfer progress follows)...",
  })
  await runGit(["push", "--progress", "origin", "main"], { cwd: checkout })
  reportProgress({
    onProgress,
    message: "Publishing: push finished; verifying remote commit and file contents...",
  })
  const remoteHead = await runGit(["ls-remote", "--heads", remote, "refs/heads/main"])
  if (remoteHead.split(/\s+/)[0] !== localCommit) {
    throw new Error("The archive push completed but remote main does not point to the published commit.")
  }
  const localFiles = await listRegularFiles({ directory })
  await verifyRemoteArchiveFiles({
    directory,
    archiveName,
    localFiles,
    checkout,
    runGit,
  })
  return {
    commit: localCommit,
    fileCount: localFiles.length,
    alreadyPublished: false,
  }
}

/**
 * Publish an immutable archive directory to the private archive repository.
 * Existing paths are accepted only when both the inventory and every blob match.
 */
async function prepareArchiveCheckout({ remote, checkout, runGit, onProgress }) {
  reportProgress({
    onProgress,
    message: "Publishing: cloning the private archive repository...",
  })
  await runGit(["clone", "--progress", "--branch", "main", "--single-branch", remote, checkout])
  reportProgress({
    onProgress,
    message: "Publishing: repository cloned; preparing archive files...",
  })
  await mkdir(path.join(checkout, "archives"), {
    recursive: true,
    mode: 0o700,
  })
}

/**
 * Publish an immutable archive directory to the private archive repository.
 * Existing paths are accepted only when both the inventory and every blob match.
 */
export async function publishHarvesterArchive({
  directory,
  archiveName,
  remote,
  commitMessage,
  copyRegularFile,
  runGit = runArchiveGit,
  createTemporaryDirectory = (prefix) => mkdtemp(path.join(os.tmpdir(), prefix)),
  removeTemporaryDirectory = (filename) => rm(filename, {
    recursive: true,
    force: true,
  }),
  onProgress,
} = {}) {
  if (typeof commitMessage !== "string" || commitMessage.trim() === "") {
    throw new TypeError("Archive publication requires a non-empty commit message.")
  }
  const temporaryRoot = await createTemporaryDirectory(".archive-push-")
  const checkout = path.join(temporaryRoot, "checkout")
  try {
    await prepareArchiveCheckout({
      remote,
      checkout,
      runGit,
      onProgress,
    })
    const remoteDirectory = await createRemoteArchiveDirectory({
      checkout,
      archiveName,
    })
    if (remoteDirectory.alreadyExists) {
      return await verifyExistingArchive({
        directory,
        archiveName,
        remote,
        runGit,
        checkout,
        onProgress,
      })
    }
    return await publishNewArchive({
      directory,
      archiveName,
      remote,
      runGit,
      checkout,
      remoteArchiveDirectory: remoteDirectory.directory,
      commitMessage,
      copyRegularFile,
      onProgress,
    })
  } finally {
    await removeTemporaryDirectory(temporaryRoot)
  }
}
