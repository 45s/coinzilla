import { lstat, readFile, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  isHarvesterProcessAlive,
  reclaimStaleHarvesterProcessLockIfUnchanged,
} from "../src/infrastructure/process-lock/acquire-harvester-process-lock.js"

const DEFAULT_LOCK_DIRECTORY = path.join(os.homedir(), ".coinzilla", "harvester", "process-locks")
const HELP = [
  "Usage: pnpm --filter @coinzilla/harvester process-locks [--remove-stale]",
  "  (default)       Inspect lock owners without changing files.",
  "  --remove-stale  Remove only same-host locks whose PID is absent or was reused.",
  "  --help          Show this help.",
  "Ambiguous, foreign-host, unreadable, and live owners are never removed.",
].join("\\n")

function parseArguments(args) {
  const parsed = { removeStale: false, help: false }
  for (const argument of args) {
    if (argument === "--remove-stale" && !parsed.removeStale) parsed.removeStale = true
    else if (argument === "--help" && !parsed.help) parsed.help = true
    else throw new Error(`Unknown or repeated argument: ${argument}`)
  }
  return parsed
}

function validateOwner(owner) {
  return Number.isSafeInteger(owner?.pid) && owner.pid > 0
    && typeof owner.hostname === "string" && owner.hostname.trim() !== ""
    && typeof owner.startedAt === "string" && Number.isFinite(Date.parse(owner.startedAt))
    && typeof owner.token === "string" && owner.token.trim() !== ""
}

export async function runHarvesterProcessLockCommand({
  args = process.argv.slice(2),
  lockDirectory = DEFAULT_LOCK_DIRECTORY,
  hostname = os.hostname(),
  isProcessAlive = isHarvesterProcessAlive,
  reclaimStaleLock = reclaimStaleHarvesterProcessLockIfUnchanged,
  writeOutput = (value) => process.stdout.write(`${value}\\n`),
  writeError = (value) => process.stderr.write(`${value}\\n`),
} = {}) {
  let options
  try { options = parseArguments(args) } catch (error) { writeError(error.message); return 1 }
  if (options.help) { writeOutput(HELP); return 0 }
  let stats
  try { stats = await lstat(lockDirectory) } catch (error) {
    if (error?.code === "ENOENT") { writeOutput(JSON.stringify({ directory: lockDirectory, locks: [] }, null, 2)); return 0 }
    writeError(`Cannot inspect lock directory: ${error.message}`); return 1
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) { writeError("Process-lock path is not a regular directory; refusing."); return 1 }
  const locks = []
  for (const filename of (await readdir(lockDirectory)).filter((name) => name.endsWith(".lock")).sort()) {
    const lockPath = path.join(lockDirectory, filename)
    let owner
    try {
      const fileStats = await lstat(lockPath)
      if (fileStats.isSymbolicLink() || !fileStats.isFile()) throw new Error("not a regular lock file")
      owner = JSON.parse(await readFile(lockPath, "utf8"))
      if (!validateOwner(owner)) throw new Error("invalid owner metadata")
    } catch (error) {
      locks.push({ file: filename, status: "BLOCKED", reason: error.message })
      continue
    }
    if (owner.hostname.toLowerCase() !== hostname.toLowerCase()) {
      locks.push({ file: filename, pid: owner.pid, host: owner.hostname, status: "BLOCKED", reason: "foreign host" })
      continue
    }
    const alive = isProcessAlive(owner.pid, owner.startedAt)
    if (alive) {
      locks.push({ file: filename, pid: owner.pid, host: owner.hostname, startedAt: owner.startedAt, status: "ACTIVE_OR_UNKNOWN" })
      continue
    }
    if (!options.removeStale) {
      locks.push({ file: filename, pid: owner.pid, host: owner.hostname, startedAt: owner.startedAt, status: "STALE_CANDIDATE", action: "rerun with --remove-stale" })
      continue
    }
    try {
      const removed = await reclaimStaleLock({ lockPath, hostname, existingOwner: owner, attempt: 0, checkProcessAlive: isProcessAlive })
      locks.push({ file: filename, pid: owner.pid, host: owner.hostname, status: removed ? "REMOVED" : "RETAINED", reason: removed ? undefined : "owner changed or could not be proven stale" })
    } catch (error) {
      locks.push({ file: filename, pid: owner.pid, host: owner.hostname, status: "RETAINED", reason: error.message })
    }
  }
  writeOutput(JSON.stringify({ directory: lockDirectory, mode: options.removeStale ? "remove-stale" : "inspect", locks }, null, 2))
  return locks.some((lock) => ["BLOCKED", "ACTIVE_OR_UNKNOWN", "RETAINED"].includes(lock.status)) ? 2 : 0
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await runHarvesterProcessLockCommand()
}
