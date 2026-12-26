import { lstat, readFile, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  isHarvesterProcessAlive,
  reclaimStaleHarvesterProcessLockIfUnchanged,
} from "../src/infrastructure/process-lock/acquire-harvester-process-lock.js"

const DEFAULT_LOCK_DIRECTORY = path.join(
  os.homedir(),
  ".coinzilla",
  "harvester",
  "process-locks",
)
const HELP = [
  "Usage: pnpm --filter @coinzilla/harvester process-locks [--remove-stale]",
  "  (default)       Inspect lock owners without changing files.",
  "  --remove-stale  Remove only same-host locks whose PID is absent or was reused.",
  "  --help          Show this help.",
  "Ambiguous, foreign-host, unreadable, and live owners are never removed.",
].join("\n")

function parseArguments(args) {
  const parsed = {
    removeStale: false,
    help: false,
  }
  for (const argument of args) {
    if (argument === "--remove-stale" && !parsed.removeStale) {
      parsed.removeStale = true
    } else if (argument === "--help" && !parsed.help) {
      parsed.help = true
    } else {
      throw new Error(`Unknown or repeated argument: ${argument}`)
    }
  }
  return parsed
}

function validateOwner(owner) {
  return Number.isSafeInteger(owner?.pid)
    && owner.pid > 0
    && typeof owner.hostname === "string"
    && owner.hostname.trim() !== ""
    && typeof owner.startedAt === "string"
    && Number.isFinite(Date.parse(owner.startedAt))
    && typeof owner.token === "string"
    && owner.token.trim() !== ""
}

async function readLockOwner(lockPath) {
  const fileStats = await lstat(lockPath)
  if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
    throw new Error("not a regular lock file")
  }
  const owner = JSON.parse(await readFile(lockPath, "utf8"))
  if (!validateOwner(owner)) {
    throw new Error("invalid owner metadata")
  }
  return owner
}

function createBlockedRecord({ filename, owner, reason }) {
  return {
    file: filename,
    pid: owner?.pid,
    host: owner?.hostname,
    status: "BLOCKED",
    reason,
  }
}

async function inspectLockOwner({ filename, lockPath, hostname }) {
  let owner
  try {
    owner = await readLockOwner(lockPath)
  } catch (error) {
    return {
      owner: null,
      blocked: createBlockedRecord({\n        filename,\n        owner: undefined,\n        reason: error.message,\n      }),
    }
  }
  if (owner.hostname.toLowerCase() !== hostname.toLowerCase()) {
    return {
      owner: null,
      blocked: createBlockedRecord({\n        filename,\n        owner,\n        reason: "foreign host",\n      }),
    }
  }
  return {
    owner,
    blocked: null,
  }
}

function createActiveLockRecord({ filename, owner }) {
  return {
    file: filename,
    pid: owner.pid,
    host: owner.hostname,
    startedAt: owner.startedAt,
    status: "ACTIVE_OR_UNKNOWN",
  }
}

function createStaleCandidateRecord({ filename, owner }) {
  return {
    file: filename,
    pid: owner.pid,
    host: owner.hostname,
    startedAt: owner.startedAt,
    status: "STALE_CANDIDATE",
    action: "rerun with --remove-stale",
  }
}

async function removeStaleLock({
  filename,
  lockPath,
  hostname,
  owner,
  isProcessAlive,
  reclaimStaleLock,
}) {
  try {
    const removed = await reclaimStaleLock({
      lockPath,
      hostname,
      existingOwner: owner,
      attempt: 0,
      checkProcessAlive: isProcessAlive,
    })
    return {
      file: filename,
      pid: owner.pid,
      host: owner.hostname,
      status: removed ? "REMOVED" : "RETAINED",
      reason: removed\n        ? undefined\n        : "owner changed or could not be proven stale",
    }
  } catch (error) {
    return {
      file: filename,
      pid: owner.pid,
      host: owner.hostname,
      status: "RETAINED",
      reason: error.message,
    }
  }
}

async function inspectLock({
  filename,
  lockDirectory,
  hostname,
  removeStale,
  isProcessAlive,
  reclaimStaleLock,
}) {
  const lockPath = path.join(lockDirectory, filename)
  const inspected = await inspectLockOwner({
    filename,
    lockPath,
    hostname,
  })
  if (inspected.blocked) {
    return inspected.blocked
  }

  const { owner } = inspected
  const alive = isProcessAlive({
    pid: owner.pid,
    expectedStartedAt: Object.hasOwn(owner, "processStartedAt")
      ? owner.processStartedAt
      : owner.startedAt,
    allowClockSkew: !Object.hasOwn(owner, "processStartedAt"),
  })
  if (alive) {
    return createActiveLockRecord({
      filename,
      owner,
    })
  }
  if (!removeStale) {
    return createStaleCandidateRecord({
      filename,
      owner,
    })
  }
  return removeStaleLock({
    filename,
    lockPath,
    hostname,
    owner,
    isProcessAlive,
    reclaimStaleLock,
  })
}

async function readLockDirectory({ lockDirectory, writeOutput, writeError }) {
  let stats
  try {
    stats = await lstat(lockDirectory)
  } catch (error) {
    if (error?.code === "ENOENT") {
      writeOutput(JSON.stringify({
        directory: lockDirectory,
        locks: [],
      }, null, 2))
      return null
    }
    writeError(`Cannot inspect lock directory: ${error.message}`)
    return false
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    writeError("Process-lock path is not a regular directory; refusing.")
    return false
  }
  return (await readdir(lockDirectory))
    .filter((name) => name.endsWith(".lock"))
    .sort()
}

async function writeLockResults({ locks, lockDirectory, removeStale, writeOutput }) {\n  writeOutput(JSON.stringify({\n    directory: lockDirectory,\n    mode: removeStale ? "remove-stale" : "inspect",\n    locks,\n  }, null, 2))\n  return locks.some((lock) => [\n    "BLOCKED",\n    "ACTIVE_OR_UNKNOWN",\n    "RETAINED",\n  ].includes(lock.status)) ? 2 : 0\n}\n\nexport async function runHarvesterProcessLockCommand({
  args = process.argv.slice(2),
  lockDirectory = DEFAULT_LOCK_DIRECTORY,
  hostname = os.hostname(),
  writeOutput = (value) => process.stdout.write(`${value}\n`),
  writeError = (value) => process.stderr.write(`${value}\n`),
  isProcessAlive = isHarvesterProcessAlive,
  reclaimStaleLock = reclaimStaleHarvesterProcessLockIfUnchanged,
} = {}) {
  let options
  try {
    options = parseArguments(args)
  } catch (error) {
    writeError(error.message)
    return 1
  }
  if (options.help) {
    writeOutput(HELP)
    return 0
  }

  const filenames = await readLockDirectory({ lockDirectory, writeOutput, writeError })
  if (filenames === null) {
    return 0
  }
  if (filenames === false) {
    return 1
  }

  const locks = []
  for (const filename of filenames) {
    locks.push(await inspectLock({
      filename,
      lockDirectory,
      hostname,
      removeStale: options.removeStale,
      isProcessAlive,
      reclaimStaleLock,
    }))
  }
  writeOutput(JSON.stringify({
    directory: lockDirectory,
    mode: options.removeStale ? "remove-stale" : "inspect",
    locks,
  }, null, 2))
  return locks.some((lock) => [
    "BLOCKED",
    "ACTIVE_OR_UNKNOWN",
    "RETAINED",
  ].includes(lock.status)) ? 2 : 0
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.exitCode = await runHarvesterProcessLockCommand()
}
