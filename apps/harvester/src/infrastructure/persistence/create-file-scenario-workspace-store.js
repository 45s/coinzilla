import * as nodeFileSystem from "node:fs/promises"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"

const DEFAULT_DIRECTORY = fileURLToPath(new URL("../../../data/scenario-runner", import.meta.url))
const FILE_NAME = "workspace.json"
const MAX_WORKSPACE_BYTES = 8 * 1024 * 1024
const operationQueues = new Map()
const supportsPosixModeBits = process.platform !== "win32"

function resolveDirectory({ directory,
   env }) {
  const configured = directory ?? env.HARVESTER_SCENARIO_WORKSPACE_DIRECTORY ?? DEFAULT_DIRECTORY
  if (typeof configured !== "string" || configured.trim() !== configured ||
      configured.length === 0 || configured.includes("\0") || !path.isAbsolute(configured)) {
    throw new TypeError("Scenario workspace directory must be a non-empty absolute path.")
  }
  const resolved = path.resolve(configured)
  if (path.parse(resolved).root === resolved) {
    throw new TypeError("Scenario workspace directory must not be a filesystem root.")
  }
  return resolved
}

function normalizeState(state) {
  if (!state || typeof state !== "object" || Array.isArray(state) ||
      !Array.isArray(state.profiles) || !Array.isArray(state.sessions) ||
      (state.graphs !== undefined && !Array.isArray(state.graphs))) {
    throw new TypeError("Scenario workspace state must contain graph, profile and session arrays.")
  }
  const graphs = state.graphs ?? []
  const serialized = JSON.stringify({
    version: 1,
    graphs,
    profiles: state.profiles,
    sessions: state.sessions,
  })
  if (Buffer.byteLength(serialized, "utf8") > MAX_WORKSPACE_BYTES) {
    throw new RangeError("Scenario workspace exceeds the maximum 8 MiB storage limit.")
  }
  return {
    version: 1,
    graphs: structuredClone(graphs),
    profiles: structuredClone(state.profiles),
    sessions: structuredClone(state.sessions),
  }
}

function createWorkspaceContext({ directory,
   fileSystem }) {
  return {
    directory,
    filename: path.join(directory, FILE_NAME),
    fileSystem,
  }
}

async function assertNoSymbolicLinkInPath({ context }) {
  const { root } = path.parse(context.directory)
  const segments = context.directory.slice(root.length).split(path.sep).filter(Boolean)
  let current = root
  for (const segment of segments) {
    current = path.join(current, segment)
    let stats
    try {
      stats = await context.fileSystem.lstat(current)
    } catch (error) {
      if (error?.code === "ENOENT") {
        break
      }
      throw error
    }
    if (stats.isSymbolicLink()) {
      throw new Error("Scenario workspace path must not contain a symbolic link.")
    }
    if (!stats.isDirectory()) {
      throw new Error("Scenario workspace path components must be directories.")
    }
  }
}

async function ensurePrivateDirectory({ context }) {
  await assertNoSymbolicLinkInPath({ context })
  await context.fileSystem.mkdir(context.directory, {
    recursive: true,
    mode: 0o700,
  })
  await assertNoSymbolicLinkInPath({ context })
  const stats = await context.fileSystem.lstat(context.directory)
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error("Scenario workspace directory must be a real directory, not a symbolic link.")
  }
  if (supportsPosixModeBits && (stats.mode & 0o077) !== 0) {
    await context.fileSystem.chmod(context.directory, 0o700)
  }
}

async function assertWorkspaceFile({ context }) {
  try {
    const stats = await context.fileSystem.lstat(context.filename)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error("Scenario workspace file must be a regular file, not a symbolic link.")
    }
    if (supportsPosixModeBits && (stats.mode & 0o077) !== 0) {
      await context.fileSystem.chmod(context.filename, 0o600)
    }
    return true
  } catch (error) {
    if (error?.code === "ENOENT") {
      return false
    }
    throw error
  }
}

async function syncDirectory({ context }) {
  if (!supportsPosixModeBits) {
    return
  }
  const handle = await context.fileSystem.open(context.directory, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function writeAtomic({ context,
   state }) {
  const temporaryFilename = path.join(context.directory, `.${FILE_NAME}.${randomUUID()}.tmp`)
  const serialized = JSON.stringify(normalizeState(state))
  let handle
  try {
    handle = await context.fileSystem.open(temporaryFilename, "wx", 0o600)
    await handle.writeFile(serialized, "utf8")
    await handle.sync()
    await handle.close()
    handle = null
    await context.fileSystem.rename(temporaryFilename, context.filename)
    if (supportsPosixModeBits) {
      await context.fileSystem.chmod(context.filename, 0o600)
    }
    await syncDirectory({ context })
  } catch (error) {
    await handle?.close().catch(() => {})
    await context.fileSystem.unlink(temporaryFilename).catch(() => {})
    throw new Error("Scenario workspace persistence write failed.", { cause: error })
  }
}

async function initializeWorkspace({ context }) {
  await ensurePrivateDirectory({ context })
  const exists = await assertWorkspaceFile({ context })
  if (!exists) {
    await writeAtomic({
      context,
      state: {
        graphs: [],
        profiles: [],
        sessions: [],
      },
    })
  }
}

function serializeWorkspaceOperation({ context,
   action }) {
  const previous = operationQueues.get(context.directory) ?? Promise.resolve()
  const next = previous.then(action, action)
  operationQueues.set(context.directory, next.then(() => undefined, () => undefined))
  return next
}

async function readWorkspace({ context }) {
  await initializeWorkspace({ context })
  const serialized = await context.fileSystem.readFile(context.filename, "utf8")
  if (Buffer.byteLength(serialized, "utf8") > MAX_WORKSPACE_BYTES) {
    throw new RangeError("Scenario workspace file exceeds the maximum 8 MiB storage limit.")
  }
  let parsed
  try {
    parsed = JSON.parse(serialized)
  } catch (cause) {
    throw new Error("Scenario workspace file contains invalid JSON; existing data was not replaced.", { cause })
  }
  if (parsed?.version !== 1) {
    throw new Error("Scenario workspace file has an unsupported format version.")
  }
  return normalizeState(parsed)
}

/**
 * Create durable, private storage for DSR graph definitions, profiles and sessions.
 *
 * @param {object} [options]
 * @param {string} [options.directory] - Absolute storage directory; defaults to Harvester data/scenario-runner.
 * @param {object} [options.env=process.env] - Environment used for the optional directory override.
 * @param {object} [options.fileSystem] - Injectable Node fs/promises-compatible adapter.
 * @returns {Readonly<object>} Asynchronous workspace read/write port.
 */
export function createFileScenarioWorkspaceStore({
  directory,
  env = process.env,
  fileSystem = nodeFileSystem,
} = {}) {
  for (const method of ["mkdir", "lstat", "chmod", "open", "readFile", "rename", "unlink"]) {
    if (typeof fileSystem?.[method] !== "function") {
      throw new TypeError(`Scenario workspace filesystem requires ${method}().`)
    }
  }
  const context = createWorkspaceContext({
    directory: resolveDirectory({ directory,
       env }),
    fileSystem,
  })

  async function read() {
    return serializeWorkspaceOperation({
      context,
      action: () => readWorkspace({ context }),
    })
  }

  async function write(state) {
    const normalized = normalizeState(state)
    return serializeWorkspaceOperation({
      context,
      action: async () => {
        await initializeWorkspace({ context })
        await readWorkspace({ context })
        await writeAtomic({
          context,
          state: normalized,
        })
      },
    })
  }

  return Object.freeze({
    directory: context.directory,
    read,
    write,
  })
}
