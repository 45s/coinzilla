import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { open, mkdir, readFile, unlink } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { toResult } from "@coinzilla/utils"

/**
 * Read the operating-system creation time for a process ID.
 *
 * @param {number} pid - Positive operating-system process ID.
 * @returns {string|null} ISO timestamp, or null when the host cannot establish identity.
 */
export function readHarvesterProcessStartedAt(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    return null
  }
  try {
    if (process.platform === "win32") {
      const output = execFileSync("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$process = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction Stop; if ($null -ne $process) { $process.CreationDate.ToUniversalTime().ToString('o') }`,
      ], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 3000,
      }).trim()
      const timestamp = Date.parse(output)
      return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null
    }
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
      const closingParenthesis = stat.lastIndexOf(")")
      const fields = stat.slice(closingParenthesis + 2).trim().split(/\s+/)
      const startTicks = Number(fields[19])
      const bootTime = Number(readFileSync("/proc/stat", "utf8").match(/^btime (\d+)$/m)?.[1])
      const ticksPerSecond = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim())
      if (![startTicks, bootTime, ticksPerSecond].every(Number.isFinite) || ticksPerSecond <= 0) {
        return null
      }
      return new Date((bootTime + startTicks / ticksPerSecond) * 1000).toISOString()
    }
  } catch {
    return null
  }
  return null
}

/**
 * Determine whether a PID can still represent the recorded lock owner.
 *
 * @param {object} options
 * @param {number} options.pid - Process ID recorded in the lock.
 * @param {string} options.expectedStartedAt - Persisted process start time, or legacy lock acquisition time.
 * @param {boolean} [options.allowClockSkew] - Use the conservative legacy timestamp allowance when no process identity was persisted.
 * @param {(pid: number) => string|null} [options.getProcessStartedAt] - Read-only OS process identity lookup.
 * @param {(pid: number) => unknown} [options.checkProcessExists] - PID existence probe; EPERM falls back to identity lookup.
 * @returns {boolean} False only when the process is absent or its PID belongs to a later process.
 */
export function isHarvesterProcessAlive({
  pid,
  expectedStartedAt,
  allowClockSkew = false,
  getProcessStartedAt = readHarvesterProcessStartedAt,
  checkProcessExists = (processId) => process.kill(processId, 0),
}) {
  try {
    checkProcessExists(pid)
  } catch (error) {
    if (error?.code === "ESRCH") {
      return false
    }
    if (error?.code !== "EPERM") {
      return true
    }
    // EPERM blocks signal access, but read-only OS process metadata may still prove PID reuse.
  }
  if (typeof expectedStartedAt !== "string" || !Number.isFinite(Date.parse(expectedStartedAt))) {
    return true
  }
  const processStartedAt = getProcessStartedAt(pid)
  if (typeof processStartedAt !== "string" || !Number.isFinite(Date.parse(processStartedAt))) {
    return true
  }
  const actualStartTime = Date.parse(processStartedAt)
  const expectedStartTime = Date.parse(expectedStartedAt)
  if (allowClockSkew) {
    // Legacy lock records only contain wall-clock acquisition time. Allow OS tick rounding,
    // but retain any process that started within one second of that timestamp.
    return actualStartTime <= expectedStartTime + 1000
  }
  // New lock records persist the OS process creation timestamp and compare it exactly.
  return actualStartTime === expectedStartTime
}

function validateLockDirectory({ directory }) {
  if (typeof directory !== "string" || !directory.trim()) {
    throw new TypeError("Harvester process lock requires a non-empty directory")
  }
}

function validateLockFileName({ lockFileName }) {
  if (
    typeof lockFileName !== "string" ||
    !lockFileName.trim() ||
    lockFileName === "." ||
    lockFileName === ".." ||
    path.basename(lockFileName) !== lockFileName
  ) {
    throw new TypeError("Harvester process lock file name must be a non-empty file name")
  }
}

function validateProcessIdentity({ pid, hostname, startedAt, token, checkProcessAlive }) {
  if (!Number.isSafeInteger(pid) || pid < 1) {
    throw new TypeError("Harvester process lock pid must be a positive safe integer")
  }
  if (typeof hostname !== "string" || !hostname.trim()) {
    throw new TypeError("Harvester process lock hostname must be a non-empty string")
  }
  if (typeof startedAt !== "string" || !startedAt.trim()) {
    throw new TypeError("Harvester process lock startedAt must be a non-empty string")
  }
  if (typeof token !== "string" || !token.trim()) {
    throw new TypeError("Harvester process lock token must be a non-empty string")
  }
  if (typeof checkProcessAlive !== "function") {
    throw new TypeError("Harvester process lock isProcessAlive must be a function")
  }
}

function validateProcessLockInput(input) {
  validateLockDirectory(input)
  validateLockFileName(input)
  validateProcessIdentity(input)
}

async function readExistingOwner({ lockPath }) {
  try {
    return JSON.parse(await readFile(lockPath, "utf8"))
  } catch (error) {
    return {
      unreadable: true,
      errorCode: error?.code ?? "LOCK_FILE_READ_FAILED",
    }
  }
}

function hasValidLockOwnerToken(owner) {
  return typeof owner?.token === "string" && owner.token.trim() !== ""
}

function hasMatchingLockOwnerIdentity({ currentOwner, existingOwner }) {
  return currentOwner?.pid === existingOwner.pid
    && currentOwner?.hostname?.toLowerCase() === existingOwner.hostname.toLowerCase()
    && currentOwner?.startedAt === existingOwner.startedAt
    && currentOwner?.processStartedAt === existingOwner.processStartedAt
}

function isSameLockOwner({ currentOwner, existingOwner }) {
  return hasValidLockOwnerToken(existingOwner)
    && typeof existingOwner?.hostname === "string"
    && currentOwner?.token === existingOwner.token
    && hasMatchingLockOwnerIdentity({
      currentOwner,
      existingOwner,
    })
}

function createLockRelease({ lockPath, token }) {
  let released = false
  return async function release() {
    if (released) {return toResult({ released: false,
alreadyReleased: true })}
    try {
      const existingOwner = JSON.parse(await readFile(lockPath, "utf8"))
      if (existingOwner?.token !== token) {
        const error = new Error("Harvester process lock ownership changed; refusing to remove another process lock")
        error.code = "HARVESTER_PROCESS_LOCK_OWNERSHIP_MISMATCH"
        error.details = { lockPath }
        return toResult({ error })
      }
      await unlink(lockPath)
      released = true
      return toResult({ released: true })
    } catch (error) {
      if (error?.code === "ENOENT") {
        released = true
        return toResult({ released: false,
alreadyReleased: true })
      }
      return toResult({ error })
    }
  }
}

function hasValidStaleLockIdentity({ existingOwner, hostname }) {
  return typeof existingOwner?.hostname === "string"
    && typeof hostname === "string"
    && existingOwner.hostname.toLowerCase() === hostname.toLowerCase()
    && Number.isSafeInteger(existingOwner?.pid)
    && existingOwner.pid > 0
    && hasValidLockOwnerToken(existingOwner)
}

function getExpectedProcessStartTime(existingOwner) {
  const hasProcessStartIdentity = Object.hasOwn(existingOwner ?? {}, "processStartedAt")
  const expectedStartedAt = hasProcessStartIdentity
    ? existingOwner.processStartedAt
    : existingOwner?.startedAt
  return {
    expectedStartedAt,
    allowClockSkew: !hasProcessStartIdentity,
  }
}

function isStaleLockOwner({ existingOwner, hostname, checkProcessAlive }) {
  if (!hasValidStaleLockIdentity({\n    existingOwner,\n    hostname,\n  })) {
    return false
  }
  const processStart = getExpectedProcessStartTime(existingOwner)
  const validStartTime = typeof processStart.expectedStartedAt === "string"
    && Number.isFinite(Date.parse(processStart.expectedStartedAt))
  return validStartTime && checkProcessAlive({
    pid: existingOwner.pid,
    ...processStart,
  }) === false
}

async function readCurrentLockOwner({ lockPath }) {
  const ownerContents = await readFile(lockPath, "utf8").catch(() => null)
  if (ownerContents === null) {
    return null
  }
  try {
    return JSON.parse(ownerContents)
  } catch {
    return null
  }
}

export async function reclaimStaleHarvesterProcessLockIfUnchanged({
  lockPath,
  hostname,
  existingOwner,
  attempt = 0,
  checkProcessAlive = isHarvesterProcessAlive,
}) {
  if (attempt !== 0 || !isStaleLockOwner({
    existingOwner,
    hostname,
    checkProcessAlive,
  })) {
    return false
  }

  // Re-read immediately before unlinking so a replaced lock is not removed.
  const currentOwner = await readCurrentLockOwner({ lockPath })
  if (!isSameLockOwner({
    currentOwner,
    existingOwner,
  })) {
    return false
  }
  await unlink(lockPath)
  return true
}

async function acquireLockFile({ lockPath, owner, hostname, checkProcessAlive }) {
  let handle
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      handle = await open(lockPath, "wx", 0o600)
      await handle.writeFile(`${JSON.stringify(owner)}\n`, "utf8")
      await handle.sync()
      await handle.close()
      handle = undefined
      break
    } catch (error) {
      await handle?.close().catch(() => undefined)
      handle = undefined
      if (error?.code !== "EEXIST") {
        await unlink(lockPath).catch(() => undefined)
        throw error
      }

      const existingOwner = await readExistingOwner({ lockPath })
      const reclaimed = await reclaimStaleHarvesterProcessLockIfUnchanged({
        lockPath,
        hostname,
        existingOwner,
        attempt,
        checkProcessAlive,
      })
      if (reclaimed) {
        continue
      }

      const conflict = new Error("Another Harvester trading process already owns the process lock")
      conflict.code = "HARVESTER_PROCESS_LOCK_EXISTS"
      conflict.details = { lockPath,
existingOwner }
      return toResult({ error: conflict })
    }
  }
  return toResult({
    lockPath,
    owner,
    release: createLockRelease({ lockPath,
token: owner.token }),
  })
}

/**
 * Acquire an exclusive same-host Harvester trading-process lock.
 * A lock is reclaimed only when it belongs to this host and its recorded PID
 * is demonstrably absent. Unknown, remote-host, and permission-denied owners fail closed.
 * @param {{ directory: string, lockFileName?: string, pid?: number, hostname?: string, startedAt?: string, token?: string, isProcessAlive?: (identity: { pid: number, expectedStartedAt: string, allowClockSkew: boolean }) => boolean }} input
 */
export async function acquireHarvesterProcessLock({
  directory,
  lockFileName = ".harvester-trading.lock",
  pid = process.pid,
  hostname = os.hostname(),
  startedAt = new Date().toISOString(),
  token = randomUUID(),
  isProcessAlive: checkProcessAlive = isHarvesterProcessAlive,
} = {}) {
  try {
    validateProcessLockInput({
      directory,
      lockFileName,
      pid,
      hostname,
      startedAt,
      token,
      checkProcessAlive,
    })
    const resolvedDirectory = path.resolve(directory)
    const lockPath = path.join(resolvedDirectory, lockFileName)
    const owner = Object.freeze({
      pid,
      hostname,
      startedAt,
      processStartedAt: readHarvesterProcessStartedAt(pid),
      token,
    })
    await mkdir(resolvedDirectory, { recursive: true })
    return await acquireLockFile({ lockPath,
owner,
hostname,
checkProcessAlive })
  } catch (error) {
    return toResult({ error })
  }
}
