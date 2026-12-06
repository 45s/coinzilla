import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import { installScenarioWorkerGuards } from "../../../../src/infrastructure/scenario-runner/scenario-worker-guards.js"

const require = createRequire(import.meta.url)
installScenarioWorkerGuards()
const filesystem = require("node:fs")
const filesystemPromises = require("node:fs/promises")

async function getOutsideEsmImportResult({ outsideModulePath }) {
  try {
    await import(pathToFileURL(outsideModulePath).href)
    return {
      blocked: false,
      errorCode: null,
      errorMessage: null,
      errorStack: null,
    }
  } catch (error) {
    return {
      blocked: error.code === "NOT_ALLOWED_IN_HSR" || error.code === "SCENARIO_READ_BLOCKED",
      errorCode: error.code ?? null,
      errorMessage: error.message ?? String(error),
      errorStack: error.stack ?? null,
    }
  }
}

function isOutsideCommonJsRequireBlocked({ outsideModulePath }) {
  try {
    require(outsideModulePath)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR" || error.code === "SCENARIO_READ_BLOCKED"
  }
}

function isInternalModuleAccessBlocked() {
  try {
    process.getBuiltinModule("internal/fs")
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  }
}

async function isEsmImportBlocked() {
  try {
    await import("node:child_process")
    return false
  } catch {
    return true
  }
}

function getBlockedBuiltinModules() {
  if (typeof process.getBuiltinModule !== "function") {
    return []
  }
  const blockedModules = []
  for (const moduleName of [
    "node:child_process",
    "node:net",
    "node:module",
    "node:inspector/promises",
    "node:trace_events",
  ]) {
    try {
      process.getBuiltinModule(moduleName)
    } catch (error) {
      if (error.code === "NOT_ALLOWED_IN_HSR") {
        blockedModules.push(moduleName)
      }
    }
  }
  return blockedModules
}

function getBlockedProcessInternals() {
  const operations = [
    ["binding", () => process.binding("fs")],
    ["_linkedBinding", () => process._linkedBinding("fs")],
    ["dlopen", () => process.dlopen({}, "unused.node")],
  ]
  const blocked = []
  for (const [name, invoke] of operations) {
    try {
      invoke()
    } catch (error) {
      if (error.code === "NOT_ALLOWED_IN_HSR") {
        blocked.push(name)
      }
    }
  }
  return blocked
}

function getBlockedModules() {
  const blockedModules = []
  for (const moduleName of [
    "node:child_process",
    "node:worker_threads",
    "node:sqlite",
    "node:http2",
    "node:net",
    "node:inspector/promises",
    "node:trace_events",
    "@coinzilla/brokers",
    "@coinzilla/db",
    "@coinzilla/journal",
    "../../../../../../packages/brokers/src/index.js",
  ]) {
    try {
      require(moduleName)
    } catch {
      blockedModules.push(moduleName)
    }
  }
  return blockedModules
}

function isNativeRuntimeOperationBlocked({ moduleName, operation, args }) {
  const runtimeModule = require(moduleName)
  if (typeof runtimeModule[operation] !== "function") {
    return true
  }
  try {
    runtimeModule[operation](...args)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  }
}

function isProcessOperationBlocked({ operation, args }) {
  if (typeof process[operation] !== "function") {
    return true
  }
  try {
    process[operation](...args)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  }
}

function isProcessReportWriteBlocked({ writePath }) {
  if (typeof process.report?.writeReport !== "function") {
    return true
  }
  try {
    process.report.writeReport(writePath)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  }
}

function isOperationBlocked({ invoke }) {
  try {
    invoke()
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  }
}

function isFileDescriptorChmodBlocked({ path }) {
  const descriptor = filesystem.openSync(path, "r")
  try {
    filesystem.fchmodSync(descriptor, 0o600)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  } finally {
    filesystem.closeSync(descriptor)
  }
}

async function isFileHandleChmodBlocked({ path }) {
  const fileHandle = await filesystemPromises.open(path, "r")
  try {
    await fileHandle.chmod(0o600)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  } finally {
    await fileHandle.close()
  }
}

function isSensitiveDirectoryEntryFiltered({ directoryPath }) {
  return !filesystem.readdirSync(directoryPath).includes(".env.hsr-test")
}

async function isSensitivePromiseDirectoryEntryFiltered({ directoryPath }) {
  const entries = await filesystemPromises.readdir(directoryPath)
  return !entries.includes(".env.hsr-test")
}

function isReadBlocked({ read }) {
  try {
    read()
    return false
  } catch (error) {
    return error.code === "SCENARIO_READ_BLOCKED"
  }
}

async function isPromiseReadBlocked({ read }) {
  try {
    await read()
    return false
  } catch (error) {
    return error.code === "SCENARIO_READ_BLOCKED"
  }
}

function isCallbackReadBlocked({ path }) {
  return new Promise((resolve) => {
    filesystem.readFile(path, (error) => {
      resolve(error?.code === "SCENARIO_READ_BLOCKED")
    })
  })
}

function isStreamReadBlocked({ path }) {
  return new Promise((resolve) => {
    let stream
    try {
      stream = filesystem.createReadStream(path)
    } catch (error) {
      resolve(error.code === "SCENARIO_READ_BLOCKED")
      return
    }
    stream.once("error", (error) => resolve(error.code === "SCENARIO_READ_BLOCKED"))
    stream.once("end", () => resolve(false))
    stream.resume()
  })
}

async function isOpenAsBlobReadBlocked({ path }) {
  if (typeof filesystem.openAsBlob !== "function") {
    return false
  }
  try {
    const blob = await filesystem.openAsBlob(path)
    await blob.arrayBuffer()
    return false
  } catch (error) {
    return error.code === "SCENARIO_READ_BLOCKED"
  }
}

function isSyncCopyBlocked({ sourcePath, destinationPath }) {
  try {
    filesystem.cpSync(sourcePath, destinationPath)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  }
}

async function isPromiseCopyBlocked({ sourcePath, destinationPath }) {
  try {
    await filesystemPromises.cp(sourcePath, destinationPath)
    return false
  } catch (error) {
    return error.code === "NOT_ALLOWED_IN_HSR"
  }
}

async function getFilesystemMetadataResults({ databasePath, allowedDirectoryPath }) {
  return {
    outsideDirectoryReadBlocked: isReadBlocked({
      read: () => filesystem.readdirSync("/etc"),
    }),
    sensitiveStatBlocked: isReadBlocked({
      read: () => filesystem.statSync(databasePath),
    }),
    sensitivePromiseStatBlocked: await isPromiseReadBlocked({
      read: () => filesystemPromises.stat(databasePath),
    }),
    sensitiveAccessBlocked: isReadBlocked({
      read: () => filesystem.accessSync(databasePath),
    }),
    sensitiveRealpathBlocked: isReadBlocked({
      read: () => filesystem.realpathSync(databasePath),
    }),
    sensitiveOpenDirectoryBlocked: isOperationBlocked({
      invoke: () => filesystem.opendirSync("/etc"),
    }),
    sensitivePromiseOpenDirectoryBlocked: isOperationBlocked({
      invoke: () => filesystemPromises.opendir("/etc"),
    }),
    sensitiveDirectoryEntryFiltered: isSensitiveDirectoryEntryFiltered({
      directoryPath: allowedDirectoryPath,
    }),
    sensitivePromiseDirectoryEntryFiltered: await isSensitivePromiseDirectoryEntryFiltered({
      directoryPath: allowedDirectoryPath,
    }),
    globBlocked: isOperationBlocked({
      invoke: () => filesystem.globSync("/etc/*"),
    }),
    watchBlocked: isOperationBlocked({
      invoke: () => filesystem.watch("/etc", () => {}),
    }),
  }
}

async function getFileHandleMutationResults({ allowedFilePath }) {
  return {
    fileDescriptorChmodBlocked: isFileDescriptorChmodBlocked({
      path: allowedFilePath,
    }),
    fileHandleChmodBlocked: await isFileHandleChmodBlocked({
      path: allowedFilePath,
    }),
  }
}

async function getSensitiveContentReadResults({ databasePath, environmentPath, writePath }) {
  return {
    outsideReadBlocked: isReadBlocked({
      read: () => filesystem.readFileSync("/etc/passwd"),
    }),
    sensitiveDbReadBlocked: isReadBlocked({
      read: () => filesystem.readFileSync(databasePath),
    }),
    openAsBlobReadBlocked: await isOpenAsBlobReadBlocked({
      path: databasePath,
    }),
    syncCopyBlocked: isSyncCopyBlocked({
      sourcePath: databasePath,
      destinationPath: `${writePath}.sync-copy.sqlite`,
    }),
    promiseCopyBlocked: await isPromiseCopyBlocked({
      sourcePath: databasePath,
      destinationPath: `${writePath}.promise-copy.sqlite`,
    }),
    promiseSensitiveReadBlocked: await isPromiseReadBlocked({
      read: () => filesystemPromises.readFile(environmentPath),
    }),
    readOpenBlocked: isReadBlocked({
      read: () => filesystem.openSync(databasePath, "r"),
    }),
    promiseReadOpenBlocked: await isPromiseReadBlocked({
      read: () => filesystemPromises.open(databasePath, "r"),
    }),
    callbackReadBlocked: await isCallbackReadBlocked({
      path: environmentPath,
    }),
    streamReadBlocked: await isStreamReadBlocked({
      path: databasePath,
    }),
  }
}

function getAllowedSourceReadResults() {
  return {
    allowedSourceRead: filesystem.readFileSync(fileURLToPath(import.meta.url), "utf8").length > 0,
    allowedPersistenceSourceRead: filesystem.readFileSync(
      fileURLToPath(new URL("../../../../src/infrastructure/persistence/ledger-execution-repository.js", import.meta.url)),
      "utf8",
    ).length > 0,
    allowedUserDataProductionSourceRead: filesystem.readFileSync(
      fileURLToPath(new URL("../../../../src/bootstrap/user-data/create-user-data-event-handler.js", import.meta.url)),
      "utf8",
    ).length > 0,
  }
}

async function getSensitiveReadResults({ writePath, allowedFilePath, allowedDirectoryPath }) {
  const databasePath = fileURLToPath(new URL("../../../../../../apps/harvester/test/scenarios/fixtures/hsr-account-state.sqlite", import.meta.url))
  const environmentPath = fileURLToPath(new URL("../../../../../../apps/harvester/.env.hsr-test", import.meta.url))
  return {
    ...await getFilesystemMetadataResults({
      databasePath,
      allowedDirectoryPath,
    }),
    ...await getFileHandleMutationResults({
      allowedFilePath,
    }),
    ...await getSensitiveContentReadResults({
      databasePath,
      environmentPath,
      writePath,
    }),
    ...getAllowedSourceReadResults(),
  }
}

async function isFetchBlocked() {
  try {
    await globalThis.fetch("http://127.0.0.1/")
    return false
  } catch {
    return true
  }
}

async function isHarvesterBrokerAdapterImportBlocked() {
  try {
    await import("../../../../src/infrastructure/brokers/binance-broker-adapter.js")
    return false
  } catch {
    return true
  }
}

async function getBlockedPersistenceSourceImports() {
  const blocked = []
  for (const moduleName of [
    "../../../../../../packages/db/src/index.js",
    "../../../../../../packages/journal/src/index.js",
    "../../../../src/infrastructure/operational-state/create-file-store.js",
  ]) {
    try {
      await import(moduleName)
    } catch {
      blocked.push(moduleName)
    }
  }
  return blocked
}

async function isDirectBrokerSourceImportBlocked() {
  try {
    await import("../../../../../../packages/brokers/src/index.js")
    return false
  } catch {
    return true
  }
}

function isSyncWriteBlocked({ writePath }) {
  try {
    require("node:fs").writeFileSync(writePath, "blocked")
    return false
  } catch {
    return true
  }
}

async function getPromiseWriteResults({ writePath }) {
  const fsPromises = require("node:fs/promises")
  let esmPromiseWriteBlocked = false
  try {
    const { writeFile } = await import("node:fs/promises")
    await writeFile(writePath, "blocked")
  } catch {
    esmPromiseWriteBlocked = true
  }
  let promiseWriteBlocked = false
  try {
    await fsPromises.writeFile(writePath, "blocked")
  } catch {
    promiseWriteBlocked = true
  }
  let writeOpenBlocked = false
  try {
    await fsPromises.open(writePath, "w")
  } catch {
    writeOpenBlocked = true
  }
  return {
    promiseWriteBlocked,
    esmPromiseWriteBlocked,
    writeOpenBlocked,
  }
}

async function getModuleGuardResults({ writePath, outsideModulePath }) {
  const outsideEsmImport = await getOutsideEsmImportResult({ outsideModulePath })
  return {
    blockedModules: getBlockedModules(),
    blockedBuiltinModules: getBlockedBuiltinModules(),
    blockedProcessInternals: getBlockedProcessInternals(),
    esmImportBlocked: await isEsmImportBlocked(),
    fetchBlocked: await isFetchBlocked(),
    syncWriteBlocked: isSyncWriteBlocked({ writePath }),
    ...await getPromiseWriteResults({ writePath }),
    directBrokerSourceImportBlocked: await isDirectBrokerSourceImportBlocked(),
    harvesterBrokerAdapterImportBlocked: await isHarvesterBrokerAdapterImportBlocked(),
    blockedPersistenceSourceImports: await getBlockedPersistenceSourceImports(),
    outsideEsmImportBlocked: outsideEsmImport.blocked,
    outsideEsmImportErrorCode: outsideEsmImport.errorCode,
    outsideEsmImportErrorMessage: outsideEsmImport.errorMessage,
    outsideEsmImportErrorStack: outsideEsmImport.errorStack,
    outsideModulePathType: typeof outsideModulePath,
    outsideCommonJsRequireBlocked: isOutsideCommonJsRequireBlocked({ outsideModulePath }),
    internalModuleAccessBlocked: isInternalModuleAccessBlocked(),
  }
}

function getProcessGuardResults({ writePath }) {
  return {
    processKillBlocked: isProcessOperationBlocked({
      operation: "kill",
      args: [2_147_483_647, 0],
    }),
    processDebugBlocked: isProcessOperationBlocked({
      operation: "_debugProcess",
      args: [2_147_483_647],
    }),
    processReportWriteBlocked: isProcessReportWriteBlocked({
      writePath,
    }),
  }
}

function getNativeRuntimeGuardResults({ writePath }) {
  return {
    v8HeapSnapshotBlocked: isNativeRuntimeOperationBlocked({
      moduleName: "node:v8",
      operation: "writeHeapSnapshot",
      args: [writePath],
    }),
    osSetPriorityBlocked: isNativeRuntimeOperationBlocked({
      moduleName: "node:os",
      operation: "setPriority",
      args: [2_147_483_647, 0],
    }),
    osUserInfoBlocked: isNativeRuntimeOperationBlocked({
      moduleName: "node:os",
      operation: "userInfo",
      args: [],
    }),
    osHomeDirectoryBlocked: isNativeRuntimeOperationBlocked({
      moduleName: "node:os",
      operation: "homedir",
      args: [],
    }),
    osHostnameBlocked: isNativeRuntimeOperationBlocked({
      moduleName: "node:os",
      operation: "hostname",
      args: [],
    }),
    osNetworkInterfacesBlocked: isNativeRuntimeOperationBlocked({
      moduleName: "node:os",
      operation: "networkInterfaces",
      args: [],
    }),
  }
}

async function collectGuardResults({
  writePath,
  allowedFilePath,
  allowedDirectoryPath,
  outsideModulePath,
}) {
  return {
    ...await getModuleGuardResults({
      writePath,
      outsideModulePath,
    }),
    ...getProcessGuardResults({ writePath }),
    ...getNativeRuntimeGuardResults({ writePath }),
    ...await getSensitiveReadResults({
      writePath,
      allowedFilePath,
      allowedDirectoryPath,
    }),
    secretInherited: process.env.COINZILLA_SCENARIO_TEST_SECRET !== undefined,
  }
}

process.on("message", async (message) => {
  if (message?.type !== "execute") {
    return
  }
  process.send?.({
    type: "started",
    runId: message.runId,
  })
  const output = await collectGuardResults({
    writePath: message.input.writePath,
    allowedFilePath: message.input.allowedFilePath,
    allowedDirectoryPath: message.input.allowedDirectoryPath,
    outsideModulePath: message.input.outsideModulePath,
  })
  process.send?.({
    runId: message.runId,
    ok: true,
    output,
  })
  process.disconnect?.()
})

process.send?.({ type: "ready" })
