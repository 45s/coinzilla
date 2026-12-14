import { captureBuildMetadata } from "@coinzilla/utils"

/**
 * Format consistent source/build identity for Harvester archive commands.
 *
 * @param {{application: string, version: string, packageDirectory: string, env?: NodeJS.ProcessEnv, captureBuildMetadataImpl?: typeof captureBuildMetadata}} options
 * @returns {string}
 */
export function createHarvesterArchiveCliIdentity({
  application,
  version,
  packageDirectory,
  env = process.env,
  captureBuildMetadataImpl = captureBuildMetadata,
} = {}) {
  const metadata = captureBuildMetadataImpl({
    application,
    version,
    cwd: packageDirectory,
    env,
  })
  const { source } = metadata
  return [
    `${metadata.application} ${metadata.version}`,
    `commit ${source.commit ?? "unknown"}`,
    `worktree ${source.workingTree ?? "unknown"}`,
    `node ${process.version}`,
  ].join(" | ")
}
