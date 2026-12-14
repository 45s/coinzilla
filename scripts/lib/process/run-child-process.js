import { spawnSync } from "node:child_process";

/**
 * @typedef {object} ChildProcessResult
 * @property {number|null} status
 * @property {NodeJS.Signals|null} signal
 * @property {string} stdout
 * @property {string} stderr
 * @property {Error|null} error
 */

/**
 * Run a child process synchronously without shell interpolation and normalize
 * its result for script callers, including spawn failures and signal exits.
 *
 * @param {object} options
 * @param {string} options.command
 * @param {string[]} options.args
 * @param {import("node:child_process").SpawnSyncOptions} [options.options]
 * @param {typeof spawnSync} [options.spawnSyncImpl]
 * @returns {ChildProcessResult}
 */
export function runChildProcess({
  command,
  args,
  options = {},
  spawnSyncImpl = spawnSync,
}) {
  const result = spawnSyncImpl(command, args, options);
  return {
    status: result.status ?? null,
    signal: result.signal ?? null,
    stdout: result.stdout?.toString("utf8") ?? "",
    stderr: result.stderr?.toString("utf8") ?? "",
    error: result.error ?? null,
  };
}
