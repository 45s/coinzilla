import { PACKAGE_DIRECTORY, SOURCE_DIRECTORIES, EXCLUDED_ARCHIVE_PATHS, reportProgress, randomUUID, mkdir, readFile, writeFile, path, os, resolveOperationalStateDirectory, assertHarvesterProcessStopped, assertRealDirectory, copyRegularTree, createArchiveFileEntries, getTreeSize, listRegularFiles, verifyArchiveFiles, publishHarvesterArchive, readRecoveryFactsCheckpoint, assertPathsDoNotOverlap, runArchiveGit, createHarvesterArchiveDirectoryName, formatBytes, validateArchiveRemote } from "./shared.js"
import { resolveArchiveDataDirectory, copySelectedLogs, getDevelopmentDataTreeSize, copyDevelopmentDataTree } from "./evidence.js"

export async function readLatestRecoveryCheckpoint(recoveryFactsDirectory) {
  const { dataCommitHash, latestFact } = await readRecoveryFactsCheckpoint({
    recoveryFactsDirectory,
  })
  return {
    dataCommitHash,
    runtimeSessionId: latestFact.runtimeSessionId,
    sequence: String(latestFact.sequence),
  }
}

export async function createArchiveManifest({ directory, createdAt, logRuntimeSessionId, onFileHashed } = {}) {
  const entries = await createArchiveFileEntries({
    directory,
    onFileHashed,
  })
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(directory, "recovery-facts"))
  const dataCommitHash = (await readFile(path.join(directory, "data_commit_hash"), "utf8")).trim()
  return {
    formatVersion: 1,
    application: "harvester",
    commandTradingMode: "testnet",
    snapshotType: "selected-log-evidence",
    createdAt,
    includedDirectories: [...SOURCE_DIRECTORIES],
    excludedPaths: [...EXCLUDED_ARCHIVE_PATHS],
    logSelection: {
      cumulative: "final-5-percent-of-selected-TESTNET-session-structured-records",
      sessions: "newest-completed-TESTNET-session-only; gzip-compressed",
    },
    dataCommitHash,
    logRuntimeSessionId,
    recoveryRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    recoveryFactSequence: recoveryCheckpoint.sequence,
    files: entries,
  }
}

export async function publishArchive(options = {}) {
  return publishHarvesterArchive({
    ...options,
    commitMessage: `chore(archive): add Harvester session ${options.archiveName}`,
  })
}

export function resolveArchiveSourcePaths({ packageDirectory, env } = {}) {
  const dataDirectory = resolveArchiveDataDirectory({
    packageDirectory,
    env,
  })
  const recoveryFactsDirectory = resolveOperationalStateDirectory({ env })
  if (path.basename(recoveryFactsDirectory) !== "recovery-facts") {
    throw new Error("Operational State Store archive path must end in recovery-facts.")
  }
  const logsDirectory = path.join(packageDirectory, "logs")
  const archiveOutputDirectory = path.join(packageDirectory, "archive-output")
  for (const protectedDirectory of [logsDirectory, recoveryFactsDirectory, archiveOutputDirectory]) {
    assertPathsDoNotOverlap({
      firstPath: dataDirectory,
      secondPath: protectedDirectory,
    })
  }
  for (const protectedDirectory of [logsDirectory, dataDirectory, archiveOutputDirectory]) {
    assertPathsDoNotOverlap({
      firstPath: recoveryFactsDirectory,
      secondPath: protectedDirectory,
    })
  }
  return SOURCE_DIRECTORIES.map((directoryName) => {
    let sourceDirectory = path.join(packageDirectory, directoryName)
    if (directoryName === "data") {
      sourceDirectory = dataDirectory
    } else if (directoryName === "recovery-facts") {
      sourceDirectory = recoveryFactsDirectory
    }
    return {
      directoryName,
      sourceDirectory,
    }
  })
}

export async function copyArchiveEvidence({ sourcePaths, packageDirectory, localArchive, onProgress } = {}) {
  const sourceSizes = await Promise.all(sourcePaths
    .filter((source) => source.directoryName !== "logs")
    .map(async (source) => {
      const size = source.directoryName === "data"
        ? await getDevelopmentDataTreeSize(source.sourceDirectory)
        : await getTreeSize({ directory: source.sourceDirectory })
      return {
        ...source,
        ...size,
      }
    }))
  let retainedFiles = 0
  let copiedBytes = 0
  const onFileCopied = ({ size }) => {
    retainedFiles += 1
    copiedBytes += size
    reportProgress(onProgress, `  retained/copied ${retainedFiles} files — ${formatBytes(copiedBytes)}`)
  }
  reportProgress(onProgress, "Archive: selecting the newest completed TESTNET session and TESTNET-safe cumulative logs...")
  const logSessionIdentity = await copySelectedLogs({
    sourceDirectory: path.join(packageDirectory, "logs"),
    destinationDirectory: path.join(localArchive, "logs"),
    onFileCopied,
  })
  for (const source of sourceSizes) {
    reportProgress(onProgress, `Copying complete ${source.directoryName}/ (${source.files.length} files, ${formatBytes(source.totalBytes)})...`)
    if (source.directoryName === "data") {
      await copyDevelopmentDataTree({
        sourceDirectory: source.sourceDirectory,
        destinationDirectory: path.join(localArchive, source.directoryName),
        onFileCopied,
      })
    } else {
      await copyRegularTree({
        sourceDirectory: source.sourceDirectory,
        destinationDirectory: path.join(localArchive, source.directoryName),
        onFileCopied,
      })
    }
  }
  reportProgress(onProgress, `Evidence copy complete: ${retainedFiles} files, ${formatBytes(copiedBytes)} retained/copied.`)
  return logSessionIdentity
}

export function assertArchiveSessionIdentityMatches({ logSessionIdentity, recoveryCheckpoint } = {}) {
  if (logSessionIdentity.runtimeSessionId !== recoveryCheckpoint.runtimeSessionId) {
    throw new Error("Selected TESTNET log session and recovery-facts runtime identities do not match; refusing to publish mixed-session evidence.")
  }
}

export async function writeAndVerifyLocalArchive({ localArchive, createdAt, logSessionIdentity, onProgress } = {}) {
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(localArchive, "recovery-facts"))
  assertArchiveSessionIdentityMatches({
    logSessionIdentity,
    recoveryCheckpoint,
  })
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
    throw new Error("The logs and data directories contain no regular files to archive.")
  }
  reportProgress(onProgress, `Hashing ${copiedFiles.length + 1} archive files for manifest...`)
  const manifest = await createArchiveManifest({
    directory: localArchive,
    createdAt,
    logRuntimeSessionId: logSessionIdentity.runtimeSessionId,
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
  reportProgress(onProgress, "Verifying local archive checksums...")
  await verifyArchiveFiles({
    directory: localArchive,
    manifest,
  })
  reportProgress(onProgress, "Local archive verified.")
}

export function resolveArchiveRemote({ env, args } = {}) {
  if (env.TRADING_MODE !== "testnet") {
    throw new Error("Archive publication requires TRADING_MODE=testnet. LIVE and unspecified modes are rejected.")
  }
  if (args.length !== 0) {
    throw new TypeError("Usage: archive:push")
  }
  const remote = validateArchiveRemote(env.HARVESTER_ARCHIVE_REMOTE)
  const canonicalRemote = remote
    .replace(/\.git$/, "")
    .replace(/\/$/, "")
  if (canonicalRemote !== "https://github.com/45s/coinzilla-archive") {
    throw new Error("HARVESTER_ARCHIVE_REMOTE must target the private https://github.com/45s/coinzilla-archive repository.")
  }
  return remote
}

export async function publishPreparedArchive({
  sourcePaths,
  packageDirectory,
  localArchive,
  archiveName,
  createdAt,
  remote,
  runGit,
  publishArchiveFn,
  onProgress,
}) {
  try {
    await mkdir(localArchive, {
      recursive: false,
      mode: 0o700,
    })
    const logSessionIdentity = await copyArchiveEvidence({
      sourcePaths,
      packageDirectory,
      localArchive,
      onProgress,
    })
    await writeAndVerifyLocalArchive({
      localArchive,
      createdAt,
      logSessionIdentity,
      onProgress,
    })
    const published = await publishArchiveFn({
      directory: localArchive,
      archiveName,
      remote,
      runGit,
      onProgress,
    })
    reportProgress(onProgress, "Remote archive verified successfully.")
    return {
      archiveName,
      localArchive,
      remote,
      remoteCommit: published.commit,
      fileCount: published.fileCount,
      createdAt,
    }
  } catch (error) {
    throw new Error(
      `Archive ${archiveName} was not published. The source folders were left unchanged; any local archive files were retained at ${localArchive}. ${error.message}`,
      { cause: error },
    )
  }
}

export async function runHarvesterArchivePush({
  args = process.argv.slice(2),
  env = process.env,
  runGit = runArchiveGit,
  packageDirectory = PACKAGE_DIRECTORY,
  now = () => new Date(),
  createArchiveId = randomUUID,
  publishArchiveFn = publishArchive,
  onProgress = (message) => process.stdout.write(`${message}\n`),
  lockDirectory = path.join(os.homedir(), ".coinzilla", "harvester", "process-locks"),
} = {}) {
  const remote = resolveArchiveRemote({
    env,
    args,
  })
  await assertHarvesterProcessStopped({ lockDirectory })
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
  })
  const outputDirectory = path.join(packageDirectory, "archive-output")
  await mkdir(outputDirectory, {
    recursive: true,
    mode: 0o700,
  })
  await assertRealDirectory(outputDirectory)
  const localArchive = path.join(outputDirectory, archiveName)
  return publishPreparedArchive({
    sourcePaths,
    packageDirectory,
    localArchive,
    archiveName,
    createdAt,
    remote,
    runGit,
    publishArchiveFn,
    onProgress,
  })
}
