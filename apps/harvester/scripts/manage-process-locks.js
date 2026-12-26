import { lstat, readFile, readdir } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isDirectExecution, printCliIdentity } from "../../../scripts/cli-identity.js"
import {
  isHarvesterProcessAlive,
  reclaimStaleHarvesterProcessLockIfUnchanged,
} from "../src/infrastructure/process-lock/acquire-harvester-process-lock.js"

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = path.resolve(SCRIPT_DIRECTORY, "..")
const REPOSITORY_ROOT = path.resolve(PACKAGE_ROOT, "../..")
const CLI_SCRIPT_NAME = "harvester:process-locks"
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
  "  --version       Print source identity without inspecting locks.",
  "Ambiguous, foreign-host, unreadable, and live owners are never removed.",
].join("\n")

function parseArguments(args) {
  const parsed = {
    removeStale: false,
    help: false,
    version: false,
  }
  for (const argument of args) {
    if (argument === "--version" && args.length === 1) {
      parsed.version = true
    } else if (argument === "--remove-stale" && !parsed.removeStale) {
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
      blocked: createBlockedRecord({
        filename,
        owner: undefined,
        reason: error.message,
      }),
    }
  }
  if (owner.hostname.toLowerCase() !== hostname.toLowerCase()) {
    return {
      owner: null,
      blocked: createBlockedRecord({
        filename,
        owner,
        reason: "foreign host",
      }),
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
      reason: removed
        ? undefined
        : "owner changed or could not be proven stale",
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

async function readLockDirectory({
  lockDirectory,
  writeOutput,
  writeError,
}) {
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

async function writeLockResults({ locks, lockDirectory, removeStale, writeOutput }) {
  writeOutput(JSON.stringify({
    directory: lockDirectory,
    mode: removeStale ? "remove-stale" : "inspect",
    locks,
  }, null, 2))
  return locks.some((lock) => [
    "BLOCKED",
    "ACTIVE_OR_UNKNOWN",
    "RETAINED",
  ].includes(lock.status)) ? 2 : 0
}

export async function runHarvesterProcessLockCommand({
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
  if (options.version) {
    return 0
  }
  if (options.help) {
    writeOutput(HELP)
    return 0
  }

  const filenames = await readLockDirectory({
    lockDirectory,
    writeOutput,
    writeError,
  })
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
  return writeLockResults({
    locks,
    lockDirectory,
    removeStale: options.removeStale,
    writeOutput,
  })
}

export async function runHarvesterProcessLockCli({
  args = process.argv.slice(2),
  printIdentity = printCliIdentity,
  identityStdout = process.stdout,
  ...commandOptions
} = {}) {
  const writeError = commandOptions.writeError ?? ((value) => process.stderr.write(`${value}\\n`))
  try {
    printIdentity({
      packageRoot: PACKAGE_ROOT,
      repositoryRoot: REPOSITORY_ROOT,
      scriptName: CLI_SCRIPT_NAME,
      stdout: identityStdout,
    })
    return await runHarvesterProcessLockCommand({
      args,
      ...commandOptions,
      writeError,
    })
  } catch (error) {
    writeError(error.message)
    return 1
  }
}

if (isDirectExecution({ moduleUrl: import.meta.url })) {
  process.exitCode = await runHarvesterProcessLockCli()
}
