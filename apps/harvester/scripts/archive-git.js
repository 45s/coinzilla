import { spawn as spawnProcess } from "node:child_process"
import process from "node:process"

const MAX_STREAMED_GIT_DIAGNOSTIC_LENGTH = 16_384

/**
 * Run a Git command for archive workflows, streaming clone/push progress.
 *
 * @param {string[]} args
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {typeof spawnProcess} [options.spawnImpl]
 * @param {(chunk: string) => void} [options.writeProgress]
 * @returns {Promise<string>}
 */
export function runArchiveGit(...parameters) {
  const [args, options = {}] = parameters
  const {
    cwd,
    spawnImpl = spawnProcess,
    writeProgress = (chunk) => process.stderr.write(chunk),
  } = options
  return new Promise((...promiseParameters) => {
    const [resolve, reject] = promiseParameters
    const child = spawnImpl("git", args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    const streamProgress = args[0] === "clone" || args[0] === "push"

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => {
      if (streamProgress) {
        stderr = `${stderr}${chunk}`.slice(-MAX_STREAMED_GIT_DIAGNOSTIC_LENGTH)
        writeProgress(chunk)
      } else {
        stderr += chunk
      }
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) {
        resolve(stdout.trim())
        return
      }
      reject(new Error(
        `git ${args[0]} failed with exit code ${code}: ${stderr.trim()}`,
      ))
    })
  })
}
