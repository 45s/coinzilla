import { createRequire, registerHooks } from "node:module"
import { SystemCustomError } from "@coinzilla/utils"
import { HsrBrokerOperationBlockedError } from "./create-hsr-broker-boundary.js"
import { isAbsolute, relative, resolve as resolvePath, sep } from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const Module = require("node:module")
const filesystem = require("node:fs")
const originalRealpathSync = filesystem.realpathSync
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

export class HsrIsolationOperationBlockedError extends SystemCustomError {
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
  if (normalized.endsWith("/apps/harvester/src/journal/application/project-harvester-journal-recovery.js")) {
    return false
  }
  return normalized.includes("/packages/db/") ||
    normalized.includes("/packages/journal/") ||
    normalized.includes("/node_modules/@coinzilla/db/") ||
    normalized.includes("/node_modules/@coinzilla/journal/") ||
    normalized.includes("/apps/harvester/src/infrastructure/persistence/") ||
    normalized.includes("/apps/harvester/src/journal/infrastructure/") ||
    normalized.includes("/apps/harvester/src/operational-state/infrastructure/create-file-store.js")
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

export function resolveScenarioReadPath({ path }) {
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

export function isWithinScenarioRepository({ path }) {
  const relativePath = relative(SCENARIO_REPOSITORY_ROOT, path)
  return relativePath === "" ||
    (relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
}

export function isAllowedScenarioReadPath({ path }) {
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

export function describeBlockedScenarioRead({ path }) {
  const resolved = resolveScenarioReadPath({ path })
  if (resolved === null) {
    return "<unresolved-path>"
  }
  if (!isWithinScenarioRepository({ path: resolved })) {
    return "<outside-repository>"
  }
  return relative(SCENARIO_REPOSITORY_ROOT, resolved) || "."
}

export function assertScenarioReadAllowed({ path }) {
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


export function createBlockedOperation({ operation, kind }) {
  return function blockScenarioOperation() {
    throw new HsrIsolationOperationBlockedError({
      operation,
      kind,
    })
  }
}

export function assertScenarioModuleReadAllowed({ identifier, operation }) {
  if (!isAbsolute(identifier) || isAllowedScenarioReadPath({ path: identifier })) {
    return
  }
  throw new HsrIsolationOperationBlockedError({
    operation: `${operation} (${describeBlockedScenarioRead({ path: identifier })})`,
    kind: "module filesystem read",
  })
}

export function isNodeInternalParent({ identifier } = {}) {
  return typeof identifier === "string" &&
    (identifier.startsWith("node:internal/") || identifier.startsWith("internal/"))
}

export function isWritableOpenFlags({ flags }) {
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
  if (typeof registerHooks !== "function") {
    return
  }
  registerHooks({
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
      })
      return resolution
    },
  })
}

export function installModuleGuards() {
  installCommonJsModuleGuard()
  installEsmModuleGuard()
}

export function installProcessApiGuards() {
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

export function installNativeRuntimeApiGuards() {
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

export function installScenarioModuleGuards() {
  installModuleGuards()
  installProcessApiGuards()
  installNativeRuntimeApiGuards()
}

export function installGlobalNetworkGuards() {
  for (const networkApi of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]) {
    if (typeof globalThis[networkApi] === "function") {
      globalThis[networkApi] = createBlockedOperation({
        operation: networkApi,
        kind: "network API",
      })
    }
  }
}

