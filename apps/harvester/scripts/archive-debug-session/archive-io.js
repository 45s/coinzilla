import { path, resolveOperationalStateDirectory, verifyArchiveFiles, publishHarvesterArchive, assertPathsDoNotOverlap } from "./shared.js"
import { copyStableFile } from "./file-copy.js"
import { assertReadableGzipFile } from "./manifest.js"

export async function verifyArchive({ directory, manifest } = {}) {
  await verifyArchiveFiles({
    directory,
    manifest,
    verifyFile: async ({ filename, entry }) => {
      if (/\.gz$/i.test(entry.path)) {
        await assertReadableGzipFile({ filename })
      }
    },
  })
}

export async function publishArchive(options = {}) {
  return publishHarvesterArchive({
    ...options,
    copyRegularFile: ({ sourcePath, destinationPath }) => copyStableFile({
      sourcePath,
      destinationPath,
    }),
    commitMessage: `chore(archive): add Harvester debug session ${options.archiveName}`,
  })
}

export function resolveArchiveSourcePaths({ packageDirectory, env } = {}) {
  const recoveryFactsDirectory = resolveOperationalStateDirectory({ env })
  if (path.basename(recoveryFactsDirectory) !== "recovery-facts") {
    throw new Error("Operational State Store archive path must end in recovery-facts.")
  }
  const logsDirectory = path.join(packageDirectory, "logs")
  const archiveOutputDirectory = path.join(packageDirectory, "archive-output")
  for (const protectedDirectory of [logsDirectory, archiveOutputDirectory]) {
    assertPathsDoNotOverlap({
      firstPath: recoveryFactsDirectory,
      secondPath: protectedDirectory,
    })
  }
  return [
    {
      directoryName: "logs",
      sourceDirectory: logsDirectory,
    },
    {
      directoryName: "recovery-facts",
      sourceDirectory: recoveryFactsDirectory,
    },
  ]
}
