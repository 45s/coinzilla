import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createNodeGuardedSimulationLauncher } from "./create-node-guarded-simulation-launcher.js"
import { createProcessScenarioAdapter } from "./create-process-scenario-adapter.js"

const guardFixture = fileURLToPath(new URL("../../../test/scenarios/shared/worker-fixtures/scenario-worker-guard-fixture.js", import.meta.url))

function assertGuardedWorkerResults({ result }) {
  assert.ok(result.blockedModules.includes("node:sqlite"),
    "The HSR worker must block Node's built-in SQLite API.")
  assert.ok(result.blockedModules.includes("@coinzilla/db") &&
    result.blockedModules.includes("@coinzilla/journal"),
  "The isolated HSR worker must block production database and journal packages.")
  assert.deepEqual(result.blockedPersistenceSourceImports, [
    "../../../../../../packages/db/src/index.js",
    "../../../../../../packages/journal/src/index.js",
    "../../../../src/infrastructure/operational-state/create-file-store.js",
  ], "Direct source imports must not bypass production persistence package restrictions.")
  assert.ok(result.blockedModules.includes("@coinzilla/brokers"),
    "HSR must block the production broker package.")
  assertGuardedNativeModules({ result })
  assert.equal(result.harvesterBrokerAdapterImportBlocked, true)
  assert.equal(result.directBrokerSourceImportBlocked, true)
  assert.equal(result.secretInherited, false)
  assert.equal(result.esmImportBlocked, true)
  assert.equal(result.syncWriteBlocked, true)
  assert.equal(result.promiseWriteBlocked, true)
  assert.equal(result.esmPromiseWriteBlocked, true)
  assert.equal(result.writeOpenBlocked, true)
  assert.equal(result.outsideReadBlocked, true)
  assert.equal(result.sensitiveDbReadBlocked, true)
  assert.equal(result.openAsBlobReadBlocked, true,
    "The worker must guard the Blob-based filesystem read API as well as file descriptors.")
  assert.equal(result.syncCopyBlocked, true,
    "The worker must block recursive synchronous copy operations from sensitive files.")
  assert.equal(result.promiseCopyBlocked, true,
    "The worker must block promise-based recursive copy operations from sensitive files.")
  assertGuardedFilesystemMetadataResults({ result })
  assertGuardedFileHandleMutationResults({ result })
  assertGuardedProcessApiResults({ result })
  assert.equal(result.promiseSensitiveReadBlocked, true)
  assert.equal(result.readOpenBlocked, true)
  assert.equal(result.promiseReadOpenBlocked, true)
  assert.equal(result.callbackReadBlocked, true)
  assert.equal(result.streamReadBlocked, true)
  assert.equal(result.allowedSourceRead, true)
  assert.equal(result.allowedPersistenceSourceRead, true,
    "The worker must allow reading application persistence source code while denying persistence data.")
  assert.equal(result.allowedUserDataProductionSourceRead, true,
    "The worker must allow production user-data handler source code while denying user-data files.")
  assert.equal(result.fetchBlocked, true)
}

function assertGuardedFilesystemMetadataResults({ result }) {
  assert.equal(result.outsideDirectoryReadBlocked, true)
  assert.equal(result.sensitiveStatBlocked, true)
  assert.equal(result.sensitivePromiseStatBlocked, true)
  assert.equal(result.sensitiveAccessBlocked, true)
  assert.equal(result.sensitiveRealpathBlocked, true)
  assert.equal(result.sensitiveOpenDirectoryBlocked, true)
  assert.equal(result.sensitivePromiseOpenDirectoryBlocked, true)
  assert.equal(result.sensitiveDirectoryEntryFiltered, true)
  assert.equal(result.sensitivePromiseDirectoryEntryFiltered, true)
  assert.equal(result.globBlocked, true)
  assert.equal(result.watchBlocked, true)
}

function assertGuardedNativeModules({ result }) {
  assert.ok(result.blockedModules.includes("node:inspector/promises"))
  assert.ok(result.blockedModules.includes("node:trace_events"))
  assert.ok(result.blockedBuiltinModules.includes("node:inspector/promises"))
  assert.ok(result.blockedBuiltinModules.includes("node:trace_events"))
}

function assertGuardedProcessApiResults({ result }) {
  assert.equal(
    result.outsideEsmImportBlocked,
    true,
    JSON.stringify({
      errorCode: result.outsideEsmImportErrorCode,
      errorMessage: result.outsideEsmImportErrorMessage,
      errorStack: result.outsideEsmImportErrorStack,
      outsideModulePathType: result.outsideModulePathType,
    }),
  )
  assert.equal(result.outsideCommonJsRequireBlocked, true)
  assert.equal(result.internalModuleAccessBlocked, true)
  assert.equal(result.processKillBlocked, true)
  assert.equal(result.processDebugBlocked, true)
  assert.equal(result.processReportWriteBlocked, true)
  assert.equal(result.v8HeapSnapshotBlocked, true)
  assert.equal(result.osSetPriorityBlocked, true)
  assert.equal(result.osUserInfoBlocked, true)
  assert.equal(result.osHomeDirectoryBlocked, true)
  assert.equal(result.osHostnameBlocked, true)
  assert.equal(result.osNetworkInterfacesBlocked, true)
}

function assertGuardedFileHandleMutationResults({ result }) {
  assert.equal(result.fileDescriptorChmodBlocked, true)
  assert.equal(result.fileHandleChmodBlocked, true)
}

test("guarded HSR worker blocks production broker, database and journal access", async () => {
  const previousSecret = process.env.COINZILLA_SCENARIO_TEST_SECRET
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "hsr-guard-"))
  const writePath = join(temporaryDirectory, "write-probe.txt")
  const outsideModulePath = join(temporaryDirectory, "outside-module.js")
  writeFileSync(outsideModulePath, "module.exports = true\n")
  const workspaceTemporaryDirectory = mkdtempSync(join(
    fileURLToPath(new URL("../../../test/scenarios/shared/worker-fixtures/", import.meta.url)),
    "hsr-guard-workspace-",
  ))
  const allowedFilePath = join(workspaceTemporaryDirectory, "allowed.txt")
  const sensitiveFilePath = join(workspaceTemporaryDirectory, ".env.hsr-test")
  writeFileSync(allowedFilePath, "scenario worker read-only file handle probe")
  writeFileSync(sensitiveFilePath, "scenario worker must not see this file")
  process.env.COINZILLA_SCENARIO_TEST_SECRET = "hsr-test-only-secret"
  const adapter = createProcessScenarioAdapter({
    strategyId: "HSR-guard-probe",
    workerPath: guardFixture,
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })

  try {
    const result = await adapter.execute({
      runId: "hsr-broker-import-guard",
      scenarioId: "broker-import-guard",
      input: {
        writePath,
        allowedFilePath,
        allowedDirectoryPath: workspaceTemporaryDirectory,
        outsideModulePath,
      },
    })
    assertGuardedWorkerResults({ result })
  } finally {
    if (previousSecret === undefined) {
      delete process.env.COINZILLA_SCENARIO_TEST_SECRET
    } else {
      process.env.COINZILLA_SCENARIO_TEST_SECRET = previousSecret
    }
    rmSync(temporaryDirectory, {
      recursive: true,
      force: true,
    })
    rmSync(workspaceTemporaryDirectory, {
      recursive: true,
      force: true,
    })
  }
})

test("HSR worker installs broker import guards before loading strategy adapters", async () => {
  const workerPath = fileURLToPath(new URL("../../../test/scenarios/shared/worker-fixtures/scenario-worker-bootstrap-guard-fixture.js", import.meta.url))
  const adapter = createProcessScenarioAdapter({
    strategyId: "HSR-bootstrap-guard-probe",
    workerPath,
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })

  await assert.rejects(
    adapter.execute({
      runId: "hsr-bootstrap-broker-import-guard",
      scenarioId: "broker-bootstrap-import-guard",
      input: {},
    }),
    (error) => error.code === "NOT_ALLOWED_IN_HSR" &&
      typeof error.operation === "string" && error.operation.includes("packages/brokers"),
    "A broker import during adapter loading must preserve its typed safety code and attempted module path.",
  )
  assert.equal(await adapter.cancel({ runId: "hsr-bootstrap-broker-import-guard" }), false,
    "The bootstrap-failed HSR worker must be terminated and removed before the failed run is returned.")
})
