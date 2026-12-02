import test from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { createNodeGuardedSimulationLauncher } from "./create-node-guarded-simulation-launcher.js"
import { createProcessScenarioAdapter } from "./create-process-scenario-adapter.js"

const guardFixture = fileURLToPath(new URL("./scenario-worker-guard-fixture.js", import.meta.url))

test("guarded HSR worker cannot import or construct the production broker package", async () => {
  const previousSecret = process.env.COINZILLA_SCENARIO_TEST_SECRET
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
        writePath: "/tmp/hsr-broker-import-guard",
      },
    })
    assert.ok(result.blockedModules.includes("node:sqlite"),
      "The HSR worker must block Node's built-in SQLite API because it bypasses guarded filesystem methods.")
    assert.ok(result.blockedModules.includes("@coinzilla/db") &&
      result.blockedModules.includes("@coinzilla/journal"),
    "The isolated HSR worker must block production database and journal packages.")
    assert.deepEqual(result.blockedPersistenceSourceImports, [
      "../../../../../packages/db/src/index.js",
      "../../../../../packages/journal/src/index.js",
      "../operational-state/create-file-store.js",
    ], "Direct source imports must not bypass production persistence package restrictions.")
    assert.ok(result.blockedModules.includes("@coinzilla/brokers"),
      "HSR must block the production broker package before an exchange adapter can be constructed.")
    assert.equal(result.harvesterBrokerAdapterImportBlocked, true,
      "The isolated HSR worker must block direct imports of Harvester's concrete broker adapters.")
    assert.equal(result.directBrokerSourceImportBlocked, true,
      "The isolated HSR worker must block direct source-tree imports that bypass the broker package export.")
    assert.equal(result.secretInherited, false,
      "The HSR worker must not inherit caller credentials or unrelated environment secrets.")
    assert.equal(result.esmImportBlocked, true,
      "The HSR worker must block ESM imports of child-process capabilities.")
    assert.equal(result.syncWriteBlocked, true,
      "The HSR worker must block synchronous filesystem writes.")
    assert.equal(result.promiseWriteBlocked, true,
      "The HSR worker must block promise-based filesystem writes.")
    assert.equal(result.esmPromiseWriteBlocked, true,
      "The HSR worker must block ESM named filesystem-write imports.")
    assert.equal(result.writeOpenBlocked, true,
      "The HSR worker must block writable filesystem handles.")
    assert.equal(result.outsideReadBlocked, true,
      "The HSR worker must not read files outside the repository runtime.")
    assert.equal(result.sensitiveDbReadBlocked, true,
      "The HSR worker must block account/database file reads.")
    assert.equal(result.promiseSensitiveReadBlocked, true,
      "The HSR worker must block promise-based environment/credential file reads.")
    assert.equal(result.readOpenBlocked, true,
      "The HSR worker must block read-only file handles outside the runtime.")
    assert.equal(result.promiseReadOpenBlocked, true,
      "The HSR worker must block promise-based read-only file handles outside the runtime.")
    assert.equal(result.callbackReadBlocked, true,
      "The HSR worker must block callback-based reads of credential paths.")
    assert.equal(result.streamReadBlocked, true,
      "The HSR worker must block read streams for account/database paths.")
    assert.equal(result.allowedSourceRead, true,
      "The HSR worker must retain read access to its allowlisted source runtime.")
    assert.equal(result.fetchBlocked, true,
      "The HSR worker must retain its global network guard alongside the broker-package import guard.")
  } finally {
    if (previousSecret === undefined) {
      delete process.env.COINZILLA_SCENARIO_TEST_SECRET
    } else {
      process.env.COINZILLA_SCENARIO_TEST_SECRET = previousSecret
    }
  }
})
test("HSR worker installs broker import guards before loading strategy adapters", async () => {
  const workerPath = fileURLToPath(new URL("./scenario-worker-bootstrap-guard-fixture.js", import.meta.url))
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
