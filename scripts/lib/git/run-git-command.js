import { execFileSync } from "node:child_process";

/**
 * @typedef {object} GitCommandResult
 * @property {number} status
 * @property {string} stdout
 * @property {string} stderr
 * @property {Error|null} error
 */

/**
 * Run Git without a shell and retain its complete output and failure diagnostics.
 *
 * @param {object} options
 * @param {string} options.cwd
 * @param {string[]} options.args
 * @param {typeof execFileSync} [options.execFileSyncImpl]
 * @param {import("node:child_process").StdioOptions} [options.stdio]
 * @param {number} [options.maxBuffer]
 * @param {boolean} [options.windowsHide]
 * @returns {GitCommandResult}
 */
export function runGitCommand({
  cwd,
  args,
  execFileSyncImpl = execFileSync,
  stdio = ["ignore", "pipe", "pipe"],
  maxBuffer,
  windowsHide = false,
}) {
  try {
    const stdout = execFileSyncImpl("git", args, {
      cwd,
      encoding: "utf8",
      stdio,
      ...(maxBuffer === undefined ? {} : { maxBuffer }),
      ...(windowsHide ? { windowsHide: true } : {}),
    });

    return {
      status: 0,
      stdout,
      stderr: "",
      error: null,
    };
  } catch (error) {
    return {
      status: error.status ?? 1,
      stdout: error.stdout?.toString() ?? "",
      stderr: error.stderr?.toString() ?? error.message,
      error,
    };
  }
}
