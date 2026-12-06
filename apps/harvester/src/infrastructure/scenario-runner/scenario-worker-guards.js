import { createRequire, syncBuiltinESMExports } from "node:module"
import { SystemCustomError } from "@coinzilla/utils"
import { HsrBrokerOperationBlockedError } from "./create-hsr-broker-boundary.js"
import { isAbsolute, relative, resolve as resolvePath, sep } from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const Module = require("node:module")
const filesystem = require("node:fs")
const filesystemPromises = require("node:fs/promises")
const originalRealpath = filesystem.realpath
const originalRealpathNative = filesystem.realpath.native
const originalRealpathSync = filesystem.realpathSync
const originalRealpathSyncNative = filesystem.realpathSync.native
const SCENARIO_REPOSITORY_ROOT = originalRealpathSync(
  resolvePath(fileURLToPath(new URL("../../../../../", import.meta.url))),
)
const SENSITIVE_PATH_SEGMENTS = new Set([
  ".aws", ".config", ".docker", ".env", ".ssh", "account-data", "account-state",
  "accounts-data", "credentials", "database-data", "journal-data",
  "recovery-facts", "secrets", "sync-history", "trading-history-data", "user-data",
  "wallet-data", "wallet-state",
])
const forbiddenModules = new Set([
  "child_process",
  "cluster",
  "worker_threads",
  "sqlite",
  "inspector",
  "inspector/promises",
  "trace_events",
  "vm",
  "module",
  "http",
  "https",
  "http2",
  "net",
  "tls",
  "dgram",
  "dns",
  "dns/promises",
  "undici",
  "ws",
  "websocket",
  "node-fetch",
  "@coinzilla/brokers",
  "@coinzilla/db",
  "@coinzilla/journal",
])
const GUARDED_LOAD = Symbol.for("coinzilla.scenario-worker.guarded-load")

class HsrIsolationOperationBlockedError extends SystemCustomError {
  constructor({ operation, kind } = {}) {
    const operationValue = String(operation)
    super(`NOT_ALLOWED_IN_HSR: Harvester Scenario Runner blocked ${kind}: ${operationValue}.`, {
      code: "NOT_ALLOWED_IN_HSR",
      context: {
        operation: operationValue,
        kind,
        boundary: "hsr-isolation",
      },
    })
    this.name = "HsrIsolationOperationBlockedError"
    this.operation = operationValue
    this.kind = kind
  }
}

function isBrokerSourcePath({ identifier } = {}) {
  if (typeof identifier !== "string") {
    return false
  }
  const normalized = identifier.split(String.fromCharCode(92)).join("/")
  return normalized.includes("/packages/brokers/") ||
    normalized.includes("/node_modules/@coinzilla/brokers/") ||
    normalized.includes("/apps/harvester/src/infrastructure/brokers/")
}

function isForbiddenBrokerModule({ request, parent } = {}) {
  if (typeof request !== "string") {
    return false
  }
  if (request === "@coinzilla/brokers" || request.startsWith("@coinzilla/brokers/")) {
    return true
  }
  try {
    return isBrokerSourcePath({
      identifier: Module._resolveFilename(request, parent),
    })
  } catch {
    return false
  }
}

function isPersistenceSourcePath({ identifier } = {}) {
  if (typeof identifier !== "string") {
    return false
  }
  const normalized = identifier.split(String.fromCharCode(92)).join("/")
  if (normalized.endsWith("/apps/harvester/src/infrastructure/journal/project-harvester-journal-recovery.js")) {
    return false
  }
  return normalized.includes("/packages/db/") ||
    normalized.includes("/packages/journal/") ||
    normalized.includes("/node_modules/@coinzilla/db/") ||
    normalized.includes("/node_modules/@coinzilla/journal/") ||
    normalized.includes("/apps/harvester/src/infrastructure/persistence/") ||
    normalized.includes("/apps/harvester/src/infrastructure/journal/") ||
    normalized.includes("/apps/harvester/src/infrastructure/operational-state/create-file-store.js")
}


function isPersistenceModuleSpecifier({ specifier }) {
  return specifier === "@coinzilla/db" ||
    specifier.startsWith("@coinzilla/db/") ||
    specifier === "@coinzilla/journal" ||
    specifier.startsWith("@coinzilla/journal/")
}

function isForbiddenPersistenceModule({ request, parent } = {}) {
  if (typeof request !== "string") {
    return false
  }
  if (request === "@coinzilla/db" || request.startsWith("@coinzilla/db/") ||
      request === "@coinzilla/journal" || request.startsWith("@coinzilla/journal/")) {
    return true
  }
  try {
    return isPersistenceSourcePath({
      identifier: Module._resolveFilename(request, parent),
    })
  } catch {
    return false
  }
}

function createBlockedOperation({ operation, kind }) {
  return function blockScenarioOperation() {
    throw new HsrIsolationOperationBlockedError({
      operation,
      kind,
    })
  }
}

function assertScenarioModuleReadAllowed({ identifier, operation }) {
  if (!isAbsolute(identifier) || isAllowedScenarioReadPath({ path: identifier })) {
    return
  }
  throw new HsrIsolationOperationBlockedError({
    operation: `${operation} (${describeBlockedScenarioRead({ path: identifier })})`,
    kind: "module filesystem read",
  })
}

function isNodeInternalParent({ identifier } = {}) {
  return typeof identifier === "string" &&
    (identifier.startsWith("node:internal/") || identifier.startsWith("internal/"))
}

function isWritableOpenFlags({ flags }) {
  if (typeof flags === "number") {
    const writeFlags = filesystem.constants.O_WRONLY |
      filesystem.constants.O_RDWR |
      filesystem.constants.O_CREAT |
      filesystem.constants.O_APPEND |
      filesystem.constants.O_TRUNC
    return (flags & writeFlags) !== 0
  }
  return typeof flags === "string" && /[wax+]/.test(flags)
}

function assertCommonJsModuleAccessAllowed({ request, parent }) {
  const normalized = typeof request === "string" ? request.replace(/^node:/, "") : ""
  const parentIdentifier = parent?.id ?? parent?.filename
  if (isNodeInternalParent({ identifier: parentIdentifier })) {
    return
  }
  if (isForbiddenBrokerModule({
    request,
    parent,
  })) {
    throw new HsrBrokerOperationBlockedError({
      operation: `${request} (imported by ${parentIdentifier ?? "<unknown>"})`,
    })
  }
  if (isForbiddenPersistenceModule({
    request,
    parent,
  })) {
    throw new Error(`Scenario isolation policy blocked production persistence module access: ${request}`)
  }
  assertExternalNodeInternalModuleBlocked({
    specifier: request,
    parentIdentifier,
  })
  if (forbiddenModules.has(normalized)) {
    throw new Error(`Scenario isolation policy blocked module access: ${normalized}`)
  }
}

function assertExternalNodeInternalModuleBlocked({ specifier, parentIdentifier }) {
  const normalized = typeof specifier === "string" ? specifier.replace(/^node:/, "") : ""
  if (normalized.startsWith("internal/")) {
    throw new HsrIsolationOperationBlockedError({
      operation: `${specifier} (imported by ${parentIdentifier ?? "<unknown>"})`,
      kind: "Node internal module access",
    })
  }
}

function assertCommonJsModulePathAllowed({ request, parent }) {
  try {
    const resolvedFilename = Module._resolveFilename(request, parent)
    if (typeof resolvedFilename === "string") {
      assertScenarioModuleReadAllowed({
        identifier: resolvedFilename,
        operation: request,
      })
    }
  } catch (error) {
    if (error.code === "NOT_ALLOWED_IN_HSR") {
      throw error
    }
  }
}

function installCommonJsModuleGuard() {
  if (Module._load[GUARDED_LOAD]) {
    return
  }
  const originalLoad = Module._load
  const guardedLoad = function guardedScenarioModuleLoad(...loadArguments) {
    const [request, parent] = loadArguments
    assertCommonJsModuleAccessAllowed({
      request,
      parent,
    })
    if (!isNodeInternalParent({ identifier: parent?.id ?? parent?.filename })) {
      assertCommonJsModulePathAllowed({
        request,
        parent,
      })
    }
    return originalLoad.apply(this, loadArguments)
  }
  Object.defineProperty(guardedLoad, GUARDED_LOAD, {
    value: true,
  })
  Module._load = guardedLoad
}

function assertEsmModuleSpecifierAllowed({ specifier, context, internalParent }) {
  if (specifier.startsWith("file:")) {
    assertScenarioModuleReadAllowed({
      identifier: fileURLToPath(specifier),
      operation: specifier,
    })
  }
  if (internalParent) {
    return
  }
  const normalized = specifier.replace(/^node:/, "")
  if (specifier === "@coinzilla/brokers" || specifier.startsWith("@coinzilla/brokers/")) {
    throw new HsrBrokerOperationBlockedError({
      operation: `${specifier} (imported by ${context.parentURL ?? "<unknown>"})`,
    })
  }
  if (isPersistenceModuleSpecifier({ specifier })) {
    throw new Error(`Scenario isolation policy blocked production persistence module access: ${specifier}`)
  }
  assertExternalNodeInternalModuleBlocked({
    specifier,
    parentIdentifier: context.parentURL,
  })
  if (forbiddenModules.has(normalized)) {
    throw new Error(`Scenario isolation policy blocked module access: ${normalized}`)
  }
}

function assertEsmModuleResolutionAllowed({ specifier, context, resolution }) {
  if (resolution.url.startsWith("file:")) {
    assertScenarioModuleReadAllowed({
      identifier: fileURLToPath(resolution.url),
      operation: specifier,
    })
  }
  if (isBrokerSourcePath({ identifier: resolution.url })) {
    throw new HsrBrokerOperationBlockedError({
      operation: `${specifier} (imported by ${context.parentURL ?? "<unknown>"})`,
    })
  }
  if (isPersistenceSourcePath({ identifier: resolution.url })) {
    throw new Error(`Scenario isolation policy blocked direct production persistence source import: ${specifier}`)
  }
}

function installEsmModuleGuard() {
  if (typeof Module.registerHooks !== "function") {
    return
  }
  Module.registerHooks({
    resolve(...hookArguments) {
      const [specifier, context, nextResolve] = hookArguments
      const internalParent = isNodeInternalParent({
        identifier: context.parentURL,
      })
      assertEsmModuleSpecifierAllowed({
        specifier,
        context,
        internalParent,
      })
      const resolution = nextResolve(specifier, context)
      assertEsmModuleResolutionAllowed({
        specifier,
        context,
        resolution,
        internalParent,
      })
      return resolution
    },
  })
}

function installModuleGuards() {
  installCommonJsModuleGuard()
  installEsmModuleGuard()
}

function installProcessApiGuards() {
  const originalGetBuiltinModule = process.getBuiltinModule
  if (typeof originalGetBuiltinModule === "function") {
    process.getBuiltinModule = function guardedGetBuiltinModule(identifier) {
      const normalized = typeof identifier === "string"
        ? identifier.replace(/^node:/, "")
        : ""
      if (normalized.startsWith("internal/") || forbiddenModules.has(normalized)) {
        throw new HsrIsolationOperationBlockedError({
          operation: `process.getBuiltinModule(${identifier})`,
          kind: "module access",
        })
      }
      return Reflect.apply(originalGetBuiltinModule, process, [identifier])
    }
  }

  for (const operation of [
    "binding", "_linkedBinding", "dlopen",
    "kill", "_debugProcess", "_debugEnd", "_debugPause", "_debugResume",
    "abort", "setuid", "seteuid", "setgid", "setegid", "setgroups", "initgroups",
  ]) {
    if (typeof process[operation] === "function") {
      process[operation] = createBlockedOperation({
        operation: `process.${operation}`,
        kind: "process control or internals access",
      })
    }
  }
  if (typeof process.report?.writeReport === "function") {
    Object.defineProperty(process.report, "writeReport", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: createBlockedOperation({
        operation: "process.report.writeReport",
        kind: "filesystem mutation",
      }),
    })
  }
}

function installNativeRuntimeApiGuards() {
  const v8 = require("node:v8")
  for (const operation of [
    "writeHeapSnapshot", "takeCoverage", "stopCoverage",
    "setFlagsFromString", "setHeapSnapshotNearHeapLimit",
  ]) {
    if (typeof v8[operation] === "function") {
      v8[operation] = createBlockedOperation({
        operation: `v8.${operation}`,
        kind: "runtime filesystem or configuration mutation",
      })
    }
  }
  const operatingSystem = require("node:os")
  for (const operation of [
    "setPriority", "userInfo", "homedir", "hostname", "networkInterfaces",
  ]) {
    if (typeof operatingSystem[operation] === "function") {
      operatingSystem[operation] = createBlockedOperation({
        operation: `os.${operation}`,
        kind: "host process or identity access",
      })
    }
  }
}

function resolveScenarioReadPath({ path }) {
  let candidate
  if (typeof path === "string") {
    candidate = path
  } else if (Buffer.isBuffer(path)) {
    candidate = path.toString()
  } else if (path instanceof URL) {
    candidate = fileURLToPath(path)
  } else {
    return null
  }
  const resolved = resolvePath(candidate)
  try {
    return originalRealpathSync(resolved)
  } catch {
    return resolved
  }
}

function isWithinScenarioRepository({ path }) {
  const relativePath = relative(SCENARIO_REPOSITORY_ROOT, path)
  return relativePath === "" ||
    (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
}

function isAllowedScenarioReadPath({ path }) {
  const resolved = resolveScenarioReadPath({ path })
  if (resolved === null || !isWithinScenarioRepository({ path: resolved })) {
    return false
  }
  const normalized = resolved.split(sep).join("/").toLowerCase()
  const segments = normalized.split("/")
  const fileName = segments.at(-1) ?? ""
  const sensitiveExtension = /\.(?:db(?:-wal|-shm)?|sqlite(?:3)?(?:-wal|-shm)?|wal|journal|key|pem|p12|pfx|secret|credential)$/i
  const isUserDataProductionSource = normalized.includes("/apps/harvester/src/bootstrap/user-data/") &&
    /\.(?:c|m)?js$/i.test(fileName)
  return !segments.some((segment) => SENSITIVE_PATH_SEGMENTS.has(segment) &&
    !(segment === "user-data" && isUserDataProductionSource)) &&
    !fileName.startsWith(".env") &&
    fileName !== ".npmrc" &&
    fileName !== ".netrc" &&
    !sensitiveExtension.test(fileName)
}

function describeBlockedScenarioRead({ path }) {
  const resolved = resolveScenarioReadPath({ path })
  if (resolved === null) {
    return "<unresolved-path>"
  }
  if (!isWithinScenarioRepository({ path: resolved })) {
    return "<outside-repository>"
  }
  return relative(SCENARIO_REPOSITORY_ROOT, resolved) || "."
}

function assertScenarioReadAllowed({ path }) {
  if (!isAllowedScenarioReadPath({ path })) {
    const blockedPath = describeBlockedScenarioRead({ path })
    throw Object.assign(
      new Error(`Scenario isolation policy blocked filesystem read: ${blockedPath}`),
      {
        code: "SCENARIO_READ_BLOCKED",
        blockedPath,
      },
    )
  }
}

function createGuardedCallbackRead({ original }) {
  return function guardedFilesystemRead(...readArguments) {
    try {
      assertScenarioReadAllowed({
        path: readArguments[0],
      })
    } catch (error) {
      const callback = readArguments.at(-1)
      if (typeof callback === "function") {
        return process.nextTick(callback, error)
      }
      throw error
    }
    return original.apply(this, readArguments)
  }
}

function createGuardedSyncRead({ original }) {
  return function guardedSynchronousFilesystemRead(...readArguments) {
    assertScenarioReadAllowed({
      path: readArguments[0],
    })
    return original.apply(this, readArguments)
  }
}

function createGuardedPromiseRead({ original }) {
  return async function guardedPromiseFilesystemRead(...readArguments) {
    assertScenarioReadAllowed({
      path: readArguments[0],
    })
    return original.apply(this, readArguments)
  }
}

function getDirectoryEntryName({ entry }) {
  const name = Buffer.isBuffer(entry) ? entry : entry?.name ?? entry
  return Buffer.isBuffer(name) ? name.toString() : String(name)
}

function filterDirectoryEntries({ directoryPath, entries }) {
  const resolvedDirectoryPath = resolveScenarioReadPath({
    path: directoryPath,
  })
  return entries.filter((entry) => isAllowedScenarioReadPath({
    path: resolvePath(resolvedDirectoryPath, getDirectoryEntryName({ entry })),
  }))
}

function assertNonRecursiveDirectoryRead({ options }) {
  if (options?.recursive === true) {
    throw new HsrIsolationOperationBlockedError({
      operation: "fs.readdir({ recursive: true })",
      kind: "filesystem enumeration",
    })
  }
}

function createGuardedReaddir({ original }) {
  return function guardedReaddir(...readArguments) {
    try {
      assertScenarioReadAllowed({
        path: readArguments[0],
      })
      assertNonRecursiveDirectoryRead({
        options: readArguments[1],
      })
    } catch (error) {
      const callback = readArguments.at(-1)
      if (typeof callback === "function") {
        return process.nextTick(callback, error)
      }
      throw error
    }
    const callback = readArguments.at(-1)
    if (typeof callback === "function") {
      readArguments[readArguments.length - 1] = (...callbackArguments) => {
        const [error, entries] = callbackArguments
        callback(error, error ? entries : filterDirectoryEntries({
          directoryPath: readArguments[0],
          entries,
        }))
      }
      return original.apply(this, readArguments)
    }
    return Promise.resolve(original.apply(this, readArguments)).then((entries) =>
      filterDirectoryEntries({
        directoryPath: readArguments[0],
        entries,
      }),
    )
  }
}

function createGuardedSyncReaddir({ original }) {
  return function guardedSyncReaddir(...readArguments) {
    assertScenarioReadAllowed({
      path: readArguments[0],
    })
    assertNonRecursiveDirectoryRead({
      options: readArguments[1],
    })
    return filterDirectoryEntries({
      directoryPath: readArguments[0],
      entries: original.apply(this, readArguments),
    })
  }
}

function createGuardedPromiseReaddir({ original }) {
  return async function guardedPromiseReaddir(...readArguments) {
    assertScenarioReadAllowed({
      path: readArguments[0],
    })
    assertNonRecursiveDirectoryRead({
      options: readArguments[1],
    })
    const entries = await original.apply(this, readArguments)
    return filterDirectoryEntries({
      directoryPath: readArguments[0],
      entries,
    })
  }
}

function installFilesystemPathMetadataReadGuards() {
  for (const operation of ["stat", "lstat", "access", "readlink", "statfs"]) {
    if (typeof filesystem[operation] === "function") {
      filesystem[operation] = createGuardedCallbackRead({
        original: filesystem[operation],
      })
    }
    if (typeof filesystem[`${operation}Sync`] === "function") {
      filesystem[`${operation}Sync`] = createGuardedSyncRead({
        original: filesystem[`${operation}Sync`],
      })
    }
    if (typeof filesystemPromises[operation] === "function") {
      filesystemPromises[operation] = createGuardedPromiseRead({
        original: filesystemPromises[operation],
      })
    }
  }
  installFilesystemRealpathGuards()
  installFilesystemExistsGuards()
}

function installFilesystemRealpathGuards() {
  const guardedRealpath = createGuardedCallbackRead({
    original: originalRealpath,
  })
  if (typeof originalRealpathNative === "function") {
    Object.defineProperty(guardedRealpath, "native", {
      configurable: true,
      value: createGuardedCallbackRead({
        original: originalRealpathNative,
      }),
    })
  }
  filesystem.realpath = guardedRealpath
  const guardedRealpathSync = createGuardedSyncRead({
    original: originalRealpathSync,
  })
  if (typeof originalRealpathSyncNative === "function") {
    Object.defineProperty(guardedRealpathSync, "native", {
      configurable: true,
      value: createGuardedSyncRead({
        original: originalRealpathSyncNative,
      }),
    })
  }
  filesystem.realpathSync = guardedRealpathSync
  filesystemPromises.realpath = createGuardedPromiseRead({
    original: filesystemPromises.realpath,
  })
}

function installFilesystemExistsGuards() {
  const originalExists = filesystem.exists
  filesystem.exists = function guardedExists(...readArguments) {
    try {
      assertScenarioReadAllowed({
        path: readArguments[0],
      })
    } catch {
      const callback = readArguments.at(-1)
      if (typeof callback === "function") {
        return process.nextTick(callback, false)
      }
      return false
    }
    return originalExists.apply(this, readArguments)
  }
  const originalExistsSync = filesystem.existsSync
  filesystem.existsSync = function guardedExistsSync(...readArguments) {
    try {
      assertScenarioReadAllowed({
        path: readArguments[0],
      })
    } catch {
      return false
    }
    return originalExistsSync.apply(this, readArguments)
  }
}

function installFilesystemDirectoryReadGuards() {
  filesystem.readdir = createGuardedReaddir({
    original: filesystem.readdir,
  })
  filesystem.readdirSync = createGuardedSyncReaddir({
    original: filesystem.readdirSync,
  })
  filesystemPromises.readdir = createGuardedPromiseReaddir({
    original: filesystemPromises.readdir,
  })
  for (const [target, operationNames] of [
    [filesystem, ["opendir", "opendirSync", "glob", "globSync", "watch", "watchFile"]],
    [filesystemPromises, ["opendir", "glob", "watch"]],
  ]) {
    for (const operation of operationNames) {
      if (typeof target[operation] === "function") {
        target[operation] = createBlockedOperation({
          operation: `fs.${operation}`,
          kind: "filesystem enumeration",
        })
      }
    }
  }
}

function installFilesystemMetadataReadGuards() {
  installFilesystemPathMetadataReadGuards()
  installFilesystemDirectoryReadGuards()
}

function installFilesystemReadGuards() {
  const originalReadFile = filesystem.readFile
  filesystem.readFile = function guardedReadFile(...readArguments) {
    try {
      assertScenarioReadAllowed({
        path: readArguments[0],
      })
    } catch (error) {
      const callback = readArguments.at(-1)
      if (typeof callback === "function") {
        return process.nextTick(callback, error)
      }
      throw error
    }
    return originalReadFile.apply(this, readArguments)
  }
  const originalReadFileSync = filesystem.readFileSync
  filesystem.readFileSync = function guardedReadFileSync(...readArguments) {
    assertScenarioReadAllowed({
      path: readArguments[0],
    })
    return originalReadFileSync.apply(this, readArguments)
  }
  const originalCreateReadStream = filesystem.createReadStream
  filesystem.createReadStream = function guardedCreateReadStream(...readArguments) {
    assertScenarioReadAllowed({
      path: readArguments[0],
    })
    return originalCreateReadStream.apply(this, readArguments)
  }
  const originalPromiseReadFile = filesystemPromises.readFile
  filesystemPromises.readFile = async function guardedPromiseReadFile(...readArguments) {
    assertScenarioReadAllowed({
      path: readArguments[0],
    })
    return originalPromiseReadFile.apply(this, readArguments)
  }
  if (typeof filesystem.openAsBlob === "function") {
    const originalOpenAsBlob = filesystem.openAsBlob
    filesystem.openAsBlob = async function guardedOpenAsBlob(...openArguments) {
      assertScenarioReadAllowed({
        path: openArguments[0],
      })
      return originalOpenAsBlob.apply(this, openArguments)
    }
  }
}

function installFilesystemMutationGuards() {
  const synchronousMutations = [
    "writeFile", "writeFileSync", "appendFile", "appendFileSync",
    "createWriteStream", "mkdir", "mkdirSync", "mkdtemp", "mkdtempSync",
    "rm", "rmSync", "rmdir", "rmdirSync", "unlink", "unlinkSync",
    "rename", "renameSync", "copyFile", "copyFileSync", "cp", "cpSync", "truncate",
    "truncateSync", "chmod", "chmodSync", "chown", "chownSync",
    "utimes", "utimesSync", "lutimes", "lutimesSync",
    "fchmod", "fchmodSync", "fchown", "fchownSync",
    "ftruncate", "ftruncateSync", "futimes", "futimesSync",
    "write", "writeSync", "writev", "writevSync",
    "symlink", "symlinkSync", "link", "linkSync",
  ]
  for (const operation of synchronousMutations) {
    if (typeof filesystem[operation] === "function") {
      filesystem[operation] = createBlockedOperation({
        operation,
        kind: "filesystem mutation",
      })
    }
  }
  const asynchronousMutations = [
    "writeFile", "appendFile", "mkdir", "mkdtemp", "rm", "rmdir",
    "unlink", "rename", "copyFile", "cp", "truncate", "chmod", "chown",
    "utimes", "lutimes",
    "symlink", "link",
  ]
  for (const operation of asynchronousMutations) {
    if (typeof filesystemPromises[operation] === "function") {
      filesystemPromises[operation] = createBlockedOperation({
        operation,
        kind: "promise filesystem mutation",
      })
    }
  }
}

function guardFileHandleMutations({ fileHandle }) {
  for (const operation of [
    "appendFile", "chmod", "chown", "createWriteStream", "truncate",
    "utimes", "write", "writeFile", "writev",
  ]) {
    if (typeof fileHandle[operation] !== "function") {
      continue
    }
    Object.defineProperty(fileHandle, operation, {
      configurable: true,
      value: createBlockedOperation({
        operation: `FileHandle.${operation}`,
        kind: "filesystem mutation",
      }),
      writable: true,
    })
  }
  return fileHandle
}

function installFilesystemOpenGuards() {
  const originalOpen = filesystem.open
  filesystem.open = function guardedOpen(...openArguments) {
    if (isWritableOpenFlags({ flags: openArguments[1] })) {
      throw new Error("Scenario isolation policy blocked writable filesystem handles")
    }
    assertScenarioReadAllowed({
      path: openArguments[0],
    })
    return originalOpen.apply(this, openArguments)
  }
  const originalOpenSync = filesystem.openSync
  filesystem.openSync = function guardedOpenSync(...openArguments) {
    if (isWritableOpenFlags({ flags: openArguments[1] })) {
      throw new Error("Scenario isolation policy blocked writable filesystem handles")
    }
    assertScenarioReadAllowed({
      path: openArguments[0],
    })
    return originalOpenSync.apply(this, openArguments)
  }
  const originalPromiseOpen = filesystemPromises.open
  filesystemPromises.open = async function guardedPromiseOpen(...openArguments) {
    if (isWritableOpenFlags({ flags: openArguments[1] })) {
      throw new Error("Scenario isolation policy blocked writable filesystem handles")
    }
    assertScenarioReadAllowed({
      path: openArguments[0],
    })
    const fileHandle = await originalPromiseOpen.apply(this, openArguments)
    return guardFileHandleMutations({
      fileHandle,
    })
  }
}

function installFilesystemGuards() {
  installFilesystemReadGuards()
  installFilesystemMetadataReadGuards()
  installFilesystemMutationGuards()
  installFilesystemOpenGuards()
  syncBuiltinESMExports()
}

function installGlobalNetworkGuards() {
  for (const networkApi of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]) {
    if (typeof globalThis[networkApi] === "function") {
      globalThis[networkApi] = createBlockedOperation({
        operation: networkApi,
        kind: "network API",
      })
    }
  }
}

export function installScenarioWorkerGuards() {
  installModuleGuards()
  installProcessApiGuards()
  installNativeRuntimeApiGuards()
  installFilesystemGuards()
  installGlobalNetworkGuards()
  return Object.freeze({
    level: "node-api-guards",
  })
}
