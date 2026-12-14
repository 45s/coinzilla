import path from "node:path"

import { resolveCliIdentity } from "../../../scripts/cli-identity.js"

/**
 * Preserve the archive command's established banner while using the repository-wide
 * exact-checkout identity resolver for package version, commit, worktree, and Node.
 *
 * @param {{application: string, packageDirectory: string, resolveCliIdentityImpl?: typeof resolveCliIdentity}} options
 * @returns {string}
 */
export function createHarvesterArchiveCliIdentity({
  application,
  packageDirectory,
  resolveCliIdentityImpl = resolveCliIdentity,
} = {}) {
  const identity = resolveCliIdentityImpl({
    packageRoot: packageDirectory,
    repositoryRoot: path.resolve(packageDirectory, "../.."),
    scriptName: application,
  })
  return [
    `${application} ${identity.packageVersion}`,
    `commit ${identity.commitSha ?? "unknown"}`,
    `worktree ${identity.worktree}`,
    `node ${identity.nodeVersion}`,
  ].join(" | ")
}
