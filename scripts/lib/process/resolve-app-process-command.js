/**
 * Resolve the executable used by the root workspace launcher.
 *
 * @param {object} options
 * @param {NodeJS.Platform} options.platform
 * @param {string} [options.nodeExecutable]
 * @param {string} [options.packageManagerScript]
 * @param {string[]} options.packageManagerArguments
 * @returns {{ command: string, args: string[], shell: false }}
 */
export function resolveAppProcessCommand({
  platform,
  nodeExecutable,
  packageManagerScript,
  packageManagerArguments,
} = {}) {
  if (platform === "win32") {
    if (typeof packageManagerScript !== "string" || packageManagerScript.trim() === "") {
      throw new TypeError("The Windows app launcher requires npm_execpath from the invoking pnpm script; run the command through pnpm instead of invoking scripts/run-apps.js directly.")
    }

    if (/\\.exe$/i.test(packageManagerScript)) {
      return {
        command: packageManagerScript,
        args: packageManagerArguments,
        shell: false,
      }
    }

    if (/\\.(?:cjs|mjs|js)$/i.test(packageManagerScript)) {
      if (typeof nodeExecutable !== "string" || nodeExecutable.trim() === "") {
        throw new TypeError("nodeExecutable must be provided when invoking the pnpm JavaScript CLI on Windows.")
      }
      return {
        command: nodeExecutable,
        args: [packageManagerScript, ...packageManagerArguments],
        shell: false,
      }
    }

    throw new TypeError("The Windows app launcher requires npm_execpath to identify a directly executable pnpm.exe or JavaScript CLI; .cmd and .bat wrappers are not supported.")
  }

  return {
    command: "pnpm",
    args: packageManagerArguments,
    shell: false,
  }
}
