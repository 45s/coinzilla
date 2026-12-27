import { lstat, readFile, readdir, path, os, isHarvesterProcessAlive } from "./shared.js"

export async function readHarvesterProcessLockEntries({ lockDirectory } = {}) {
  try {
    return await readdir(lockDirectory, { withFileTypes: true })
  } catch (error) {
    if (error?.code === "ENOENT") {
      return []
    }
    throw error
  }
}

export async function readHarvesterProcessLockOwner({ filename, hostname } = {}) {
  const stats = await lstat(filename)
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Cannot snapshot Harvester: invalid lock file ${filename}.`)
  }
  let owner
  try {
    owner = JSON.parse(await readFile(filename, "utf8"))
  } catch (error) {
    throw new Error(`Cannot snapshot Harvester: unreadable lock metadata ${filename}.`, { cause: error })
  }
  const validOwner = Number.isSafeInteger(owner?.pid)
    && owner.pid > 0
    && typeof owner.hostname === "string"
    && typeof owner.startedAt === "string"
    && typeof owner.token === "string"
    && owner.token.trim().length > 0
  if (!validOwner) {
    throw new Error(`Cannot snapshot Harvester: invalid lock metadata ${filename}.`)
  }
  if (owner.hostname.toLowerCase() !== hostname.toLowerCase()) {
    throw new Error(`Cannot snapshot Harvester: lock belongs to another host (${owner.hostname}).`)
  }
  return owner
}

export function resolveHarvesterProcessLockNamespace(lockName) {
  const applicationLock = /^\.harvester-trading-([a-f0-9]{64})\.lock$/i.exec(lockName)
  if (applicationLock) {
    return {
      namespace: "application",
      fingerprint: applicationLock[1].toLowerCase(),
    }
  }
  const hostLock = /^\.([a-z0-9-]+)-harvester-trading-([a-f0-9]{64})\.lock$/i.exec(lockName)
  if (hostLock) {
    return {
      namespace: "host",
      broker: hostLock[1].toLowerCase(),
      fingerprint: hostLock[2].toLowerCase(),
    }
  }
  return null
}

export function createProcessIdentityProbe(isProcessAlive) {
  if (isProcessAlive === isHarvesterProcessAlive) {
    return isProcessAlive
  }
  return ({ pid }) => isProcessAlive(pid)
}

export function isProcessIdAlive({ processId, isProcessAlive }) {
  if (isProcessAlive === isHarvesterProcessAlive) {
    return isProcessAlive({
      pid: processId,
      expectedStartedAt: null,
    })
  }
  return isProcessAlive(processId)
}

export async function readActiveProcessLockEntry({ entry, lockDirectory, hostname, isProcessAlive } = {}) {
  const filename = path.join(lockDirectory, entry.name)
  const owner = await readHarvesterProcessLockOwner({
    filename,
    hostname,
  })
  const hasProcessStartIdentity = Object.hasOwn(owner, "processStartedAt")
  const processIdentity = {
    pid: owner.pid,
    expectedStartedAt: hasProcessStartIdentity
      ? owner.processStartedAt
      : owner.startedAt,
    allowClockSkew: !hasProcessStartIdentity,
  }
  const processIdentityProbe = createProcessIdentityProbe(isProcessAlive)
  if (!processIdentityProbe(processIdentity)) {
    return null
  }
  const lockNamespace = resolveHarvesterProcessLockNamespace(entry.name)
  if (!lockNamespace) {
    throw new Error(`Cannot snapshot Harvester: unsupported active process lock namespace ${entry.name}.`)
  }
  return {
    ...lockNamespace,
    lockName: entry.name,
    pid: owner.pid,
    hostname: owner.hostname,
    startedAt: owner.startedAt,
    token: owner.token,
  }
}

export function groupActiveProcessLockOwners(owners) {
  const groups = new Map()
  for (const owner of owners) {
    const key = `${owner.pid}:${owner.fingerprint ?? "unknown"}`
    const group = groups.get(key) ?? []
    group.push(owner)
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => {
    const [owner] = group
    const namespaces = new Set(group.map((entry) => entry.namespace))
    return {
      ...owner,
      completePair: namespaces.has("host")
        && namespaces.has("application")
        && group.length === 2,
    }
  })
}

export function createActiveProcessOwnerSummary(owners) {
  if (owners.length === 0) {
    return null
  }
  const groupedOwners = groupActiveProcessLockOwners(owners)
  let status = "unverified"
  if (groupedOwners.length > 1) {
    status = "conflict"
  } else if (groupedOwners[0].completePair) {
    status = "matched"
  }
  return {
    ...groupedOwners[0],
    status,
    owners: groupedOwners,
    lockOwners: owners,
  }
}

export async function readActiveHarvesterProcessOwner({ lockDirectory, hostname = os.hostname(), isProcessAlive = isHarvesterProcessAlive } = {}) {
  const entries = await readHarvesterProcessLockEntries({ lockDirectory })
  const owners = []
  const lockEntries = entries
    .filter((candidate) => candidate.name.endsWith(".lock"))
    .sort((...sortArguments) => {
      const [left, right] = sortArguments
      return left.name.localeCompare(right.name)
    })
  for (const entry of lockEntries) {
    const owner = await readActiveProcessLockEntry({
      entry,
      lockDirectory,
      hostname,
      isProcessAlive,
    })
    if (owner) {
      owners.push(owner)
    }
  }
  return createActiveProcessOwnerSummary(owners)
}
