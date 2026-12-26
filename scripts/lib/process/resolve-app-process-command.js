/**
 * Resolve the executable used by the root workspace launcher.
 *
 * @param {object} options
 * @param {NodeJS.Platform} options.platform
 * @param {string[]} options.packageManagerArguments
 * @returns {{ command: string, args: string[], shell: boolean }}
 */
export function resolveAppProcessCommand({
  platform,
  packageManagerArguments,
} = {}) {
  const command = platform === "win32" ? "pnpm.cmd" : "pnpm"
  return {
    command,
    args: packageManagerArguments,
    shell: platform === "win32",
  }
}
