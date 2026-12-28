import { PACKAGE_DIRECTORY, reportProgress, randomUUID, mkdir, writeFile, path, os, isHarvesterProcessAlive, assertRealDirectory, copyRegularTree, getTreeSize, listRegularFiles, createHarvesterArchiveDirectoryName, formatBytes } from "./shared.js"
import { copyStableFile } from "./file-copy.js"
import { copySelectedLogs } from "./log-evidence.js"
import { readLatestRecoveryCheckpoint, createArchiveManifest } from "./manifest.js"
import { verifyArchive, resolveArchiveSourcePaths } from "./archive-io.js"
import { readActiveHarvesterProcessOwner } from "./process-lock.js"
import { writeRuntimeSnapshotMarker } from "./runtime-snapshot.js"

export async function copyArchiveEvidence({
  sourcePaths, packageDirectory, localArchive, activeProcessOwner,
  lockDirectory, isProcessAlive, onProgress, tradingMode,
} = {}) {
  const recoverySource = sourcePaths.find((source) => source.directoryName === "recovery-facts")
  const recoverySize = await getTreeSize({ directory: recoverySource.sourceDirectory })
  let retainedFiles = 0
  let copiedBytes = 0
  const onFileCopied = ({ size }) => {
    retainedFiles += 1
    copiedBytes += size
    reportProgress(onProgress, `  retained/copied ${retainedFiles} files — ${formatBytes(copiedBytes)}`)
  }

  reportProgress(onProgress, `Snapshotting committed recovery-facts/ (${recoverySize.files.length} files, ${formatBytes(recoverySize.totalBytes)})...`)
  await copyRegularTree({
    sourceDirectory: recoverySource.sourceDirectory,
    destinationDirectory: path.join(localArchive, "recovery-facts"),
    copyRegularFile: ({ sourcePath, destinationPath }) => copyStableFile({
      sourcePath,
      destinationPath,
    }),
    onFileCopied,
  })
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(localArchive, "recovery-facts"))

  reportProgress(onProgress, "Archive: matching Harvester process sessions to the archived committed recovery runtime; cumulative logs are excluded...")
  const logSelection = await copySelectedLogs({
    sourceDirectory: path.join(packageDirectory, "logs"),
    destinationDirectory: path.join(localArchive, "logs"),
    recoveryCheckpoint,
    activeProcessOwner,
    isProcessAlive,
    onFileCopied,
    tradingMode,
  })
  if (!logSelection.matchingTradingLogsAvailable) {
    reportProgress(
      onProgress,
      `WARNING: matchingTradingLogsAvailable=false for recovery runtime ${logSelection.unmatchedRuntimeSessionId}; unrelated sessions are retained only as independent evidence.`,
    )
  }
  if (logSelection.sessions.some((session) => session.completionStatus === "stopped-unconfirmed")) {
    reportProgress(
      onProgress,
      "WARNING: matching runtime logs are preserved, but process exit reason and logger flush are unconfirmed; the archive marks this as stopped-unconfirmed evidence.",
    )
  }
  await writeRuntimeSnapshotMarker({
    localArchive,
    logSelection,
    activeProcessOwner,
    recoveryCheckpoint,
    lockDirectory,
    isProcessAlive,
  })
  reportProgress(onProgress, `Evidence snapshot complete: ${retainedFiles} files, ${formatBytes(copiedBytes)} retained/copied.`)
  return logSelection
}

export async function writeAndVerifyLocalArchive({
  localArchive,
  createdAt,
  logSelection,
  onProgress,
} = {}) {
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(localArchive, "recovery-facts"))
  await writeFile(
    path.join(localArchive, "data_commit_hash"),
    `${recoveryCheckpoint.dataCommitHash}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  )
  const copiedFiles = await listRegularFiles({ directory: localArchive })
  if (copiedFiles.length === 0) {
    throw new Error("The recovery-facts directory contains no regular files to archive.")
  }
  reportProgress(onProgress, `Hashing ${copiedFiles.length + 1} archive files for manifest...`)
  const manifest = await createArchiveManifest({
    directory: localArchive,
    createdAt,
    logSelection,
    artifactProvenance: logSelection.artifactProvenance,
    onFileHashed: ({
      completedFiles,
      totalFiles: hashTotal,
      completedBytes: hashBytes,
      totalBytes: hashTotalBytes,
    }) => {
      reportProgress(onProgress, `  hashed ${completedFiles}/${hashTotal} files — ${formatBytes(hashBytes)} / ${formatBytes(hashTotalBytes)}`)
    },
  })
  await writeFile(
    path.join(localArchive, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  )
  await verifyArchive({
    directory: localArchive,
    manifest,
  })
  reportProgress(onProgress, "Local archive file inventory and checksums recorded.")
}

export function assertCollectionArguments({ args } = {}) {
  if (args.length !== 0) {
    throw new TypeError("Usage: archive:debug")
  }
}

export async function collectPreparedArchive({
  sourcePaths,
  packageDirectory,
  localArchive,
  archiveName,
  createdAt,
  onProgress,
  onArchiveCreatedFn,
  activeProcessOwner,
  lockDirectory,
  isProcessAlive,
  tradingMode,
}) {
  try {
    await mkdir(localArchive, {
      recursive: false,
      mode: 0o700,
    })
    const logSelection = await copyArchiveEvidence({
      sourcePaths,
      packageDirectory,
      localArchive,
      activeProcessOwner,
      lockDirectory,
      isProcessAlive,
      onProgress,
      tradingMode,
    })
    await writeAndVerifyLocalArchive({
      localArchive,
      createdAt,
      logSelection,
      onProgress,
    })
    await onArchiveCreatedFn?.({
      directory: localArchive,
      archiveName,
    })
    reportProgress(onProgress, "Local debug archive collected.")
    return {
      archiveName,
      localArchive,
      createdAt,
      matchingTradingLogsAvailable: logSelection.matchingTradingLogsAvailable,
      unmatchedRuntimeSessionId: logSelection.unmatchedRuntimeSessionId,
      logRuntimeSessionId: logSelection.logRuntimeSessionId,
      runtimeIdentityStatus: logSelection.status,
    }
  } catch (error) {
    throw new Error(
      `Debug archive ${archiveName} was not completed. The source folders were left unchanged; any partial local archive remains at ${localArchive}. ${error.message}`,
      { cause: error },
    )
  }
}

export async function runHarvesterDebugArchive({
  args = process.argv.slice(2),
  env = process.env,
  packageDirectory = PACKAGE_DIRECTORY,
  now = () => new Date(),
  createArchiveId = randomUUID,
  onArchiveCreatedFn,
  onProgress = (message) => process.stdout.write(`${message}\n`),
  lockDirectory = path.join(os.homedir(), ".coinzilla", "harvester", "process-locks"),
  isProcessAlive = isHarvesterProcessAlive,
} = {}) {
  assertCollectionArguments({ args })
  const activeProcessOwner = await readActiveHarvesterProcessOwner({
    lockDirectory,
    isProcessAlive,
  })
  const sourcePaths = resolveArchiveSourcePaths({
    packageDirectory,
    env,
  })
  for (const source of sourcePaths) {
    await assertRealDirectory(source.sourceDirectory)
  }
  const createdAt = now().toISOString()
  const archiveName = createHarvesterArchiveDirectoryName({
    createdAt,
    archiveId: createArchiveId(),
    suffix: "_debug",
  })
  const outputDirectory = path.join(packageDirectory, "archive-output")
  await mkdir(outputDirectory, {
    recursive: true,
    mode: 0o700,
  })
  await assertRealDirectory(outputDirectory)
  const localArchive = path.join(outputDirectory, archiveName)
  return collectPreparedArchive({
    sourcePaths,
    packageDirectory,
    localArchive,
    archiveName,
    createdAt,
    onProgress,
    onArchiveCreatedFn,
    activeProcessOwner,
    lockDirectory,
    isProcessAlive,
    tradingMode: env.TRADING_MODE,
  })
}
