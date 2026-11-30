import assert from "node:assert/strict"
import test from "node:test"
import { executeConservativeRunnerScenario } from "../../../src/infrastructure/scenario-runner/cg-conservative-filter-scenario-adapter.js"
import { getCgConservativeScenarioRegistration } from "../../../src/infrastructure/scenario-runner/cg-conservative-scenario-catalog.js"

test("CON-FILTER-002 executes the production Conservative strategy and metadata cache", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-FILTER-002")

  assert.equal(scenario.executable, true,
    "The startup-filter lifecycle scenario must be executable through the isolated production-flow worker.")
  assert.equal(scenario.executionStatus, "EXECUTABLE",
    "The catalogue must expose executable status only after a production adapter and input schema are registered.")
  assert.ok(scenario.inputSchema,
    "The executable scenario must publish the schema used by Dashboard and the Harvester runner.")

  const result = await executeConservativeRunnerScenario({
    runId: "run-cg-filter-002",
    scenarioId: "CON-FILTER-002",
  })

  assert.equal(result.source, "production-domain-functions",
    "The run must identify that it invoked the production Conservative strategy and metadata-cache functions.")
  assert.equal(result.passed, true, JSON.stringify(result.assertions, null, 2))
  assert.equal(result.output.normalEvaluation.refreshRequests, 0,
    "Normal evaluation after elapsed time must reuse the startup snapshot without a broker filter request.")
  assert.equal(result.output.normalEvaluation.metadataVersion, 0,
    "The delayed evaluation must still use the original startup filter snapshot.")
  assert.equal(result.output.activeSell.clientOrderId, "cg-filter-existing-sell",
    "The production strategy evaluation must preserve the exact existing recovery SELL identity.")
  assert.equal(result.output.activeSell.brokerOrderId, "broker-sell-42",
    "The production strategy evaluation must preserve the exact acknowledged broker order identity.")
  assert.equal(result.output.rejectionRefresh.refreshRequests, 1,
    "A definite filter rejection must trigger exactly one forced metadata request.")
  assert.equal(result.output.rejectionRefresh.requestedSymbols[0], "DOGEUSDT",
    "The rejection-triggered refresh must be scoped to the rejected market.")
  assert.equal(result.output.subsequentEvaluation.metadataVersion, 1,
    "The next production strategy evaluation must use the newly validated market snapshot.")
  assert.equal(result.output.subsequentEvaluation.refreshRequests, 1,
    "A successful rejection refresh must be cached and reused without another broker request.")
  assert.ok(result.trace.some((step) => step.source === "evaluateConservativeStrategy"),
    "The execution trace must prove that the same production Conservative strategy function was invoked.")
  assert.ok(result.trace.some((step) => step.source === "createMarketMetadataCache"),
    "The execution trace must prove that the same production metadata-cache function was invoked.")
  assert.ok(result.trace.some((step) => step.source === "classifySubmissionFailure"),
    "The execution trace must prove that broker rejection classification uses the production trading policy.")
  assert.ok(result.trace.some((step) => step.source === "refreshFiltersAfterDefiniteBrokerRejection"),
    "The execution trace must prove that the production trading rejection handler triggered the refresh.")
  assert.ok(result.trace.some((step) => step.kind === "assertion"),
    "The run must expose independently evaluated assertions, not only a narrated trace.")
})

test("CG Conservative adapter rejects unknown scenario IDs and input fields", async () => {
  await assert.rejects(
    executeConservativeRunnerScenario({
      runId: "run-cg-unknown",
      scenarioId: "CON-UNKNOWN-999",
    }),
    /not supported/,
    "The strategy adapter must not silently route unknown IDs through another scenario.",
  )
  await assert.rejects(
    executeConservativeRunnerScenario({
      runId: "run-cg-filter-invalid",
      scenarioId: "CON-FILTER-002",
      input: { untrusted: true },
    }),
    /Unknown scenario input field/,
    "The adapter must reject input fields that are not declared by the scenario schema.",
  )
})
