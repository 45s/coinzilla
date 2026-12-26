import test from "node:test"
import assert from "node:assert/strict"
import {
  executeLegacyPositionReducerRunnerScenario,
  getLegacyPositionReducerRunnerCatalog,
} from "./runner-adapter.js"
import { executeLegacyPositionReducerRuntimeScenario } from "./runtime-scenario.js"
import { legacyPositionReducerScenarioRegistry } from "./registry/index.js"
import { createScenarioExecutorRegistry, executeScenario } from "../shared/execution-contract.js"
import { LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS } from "./executors/registry.js"
import { validateScenarioInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"

test("RS profitability domain scenario executes its production function through the shared DSR contract", async () => {
  const definition = legacyPositionReducerScenarioRegistry.find((scenario) => scenario.id === "RS-004-011")
  const execution = await executeScenario({
    definition,
    executorRegistry: LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS,
    runId: "run-rs-1",
    input: definition.input,
    context: { strategyId: "legacy-position-reducer" },
  })
  const result = execution.output
  const catalogEntry = getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry }).find(({ id }) => id === definition.id)
  assert.equal(catalogEntry.executable, true)
  assert.equal(catalogEntry.executionStatus, "EXECUTABLE")
  assert.deepEqual(result.output, definition.then)
  assert.equal(result.passed, true)
  assert.equal(result.output.recovery.netProfit, "0.01")
  assert.equal(result.output.legacy.netProfit, "0")
  assert.equal(result.trace.length, 3)
})

test("RS scenario adapter blocks unsupported scenario IDs", async () => {
  await assert.rejects(
    executeLegacyPositionReducerRunnerScenario({
      runId: "run-rs-2",
      scenarioId: "RS-999-999",
    }),
    /not supported/,
  )
})

test("RS profitability domain scenario is ready for DSR execution without claiming full lifecycle coverage", () => {
  const scenario = getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry }).find((item) => item.id === "RS-004-011")
  assert.ok(scenario, "the canonical helper scenario must remain present in the catalog")
  assert.equal(scenario.status, "TEST-MAPPED", "the public catalogue preserves canonical coverage status")
  assert.equal(scenario.executionStatus, "EXECUTABLE")
  assert.equal(scenario.executable, true)
  assert.deepEqual(scenario.readinessReasons, [])
})

test("RS helper input schema rejects malformed decimal strings and unknown fields", () => {
  const definition = legacyPositionReducerScenarioRegistry.find((scenario) => scenario.id === "RS-004-011")
  const invalidDecimal = validateScenarioInput({
    schema: definition.inputSchema,
    input: {
      ...definition.input,
      minProfit: "1%",
    },
  })
  assert.equal(invalidDecimal.valid, false)
  assert.ok(invalidDecimal.errors.some((error) => error.includes("minProfit")))

  const unknownField = validateScenarioInput({
    schema: definition.inputSchema,
    input: {
      ...definition.input,
      unknown: "1",
    },
  })
  assert.equal(unknownField.valid, false)
  assert.ok(unknownField.errors.some((error) => error.includes("Unknown input field")))
})


test("LPR DSR adapter executes the canonical runtime definition through the shared executor contract", async () => {
  const result = await executeLegacyPositionReducerRunnerScenario({
    runId: "run-rs-dsr-runtime-1",
    scenarioId: "RS-RUNTIME-SELL-SUBMISSION-001",
    input: { marketPrice: "12.3" },
  })
  assert.equal(result.scenarioId, "RS-RUNTIME-SELL-SUBMISSION-001")
  assert.equal(result.source, "production-harvester-runtime")
  assert.equal(result.passed, true, JSON.stringify({
    assertions: result.assertions,
    trace: result.trace,
  }))
  assert.equal(result.output.productionAssertionsPass, true, JSON.stringify(result.assertions))
  assert.equal(result.output.action.side, "SELL")
  assert.equal(result.output.action.quantity, "55")
  assert.equal(result.output.userDataQueueDrained, true,
    "The production user-data queue must be drained after the simulated BUY fill before the next strategy decision.")
  assert.ok(result.trace.some((step) => step.source === "startHarvester"))
  assert.ok(result.trace.some((step) => step.source === "HarvesterUserDataEventHandler"))
})

test("internal RS runtime fixture exercises the production SELL dispatch with a deterministic simulation broker", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-1",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.scenarioId, "RS-RUNTIME-SELL-DISPATCH-001")
  assert.equal(result.source, "production-runtime-evaluator")
  assert.equal(result.passed, true)
  assert.equal(result.output.decision.outcome, "SUBMIT")
  assert.equal(result.output.action.side, "SELL",
    "The runtime scenario output must expose the submitted recovery SELL action.")
  assert.equal(result.output.action.quantity, "55")
  assert.equal(result.output.submitted, true,
    "The production dispatch must confirm the simulated SELL submission.")
  assert.equal(result.output.submittedOrders.length, 1)
  assert.equal(result.output.reservedSellCycle.clientOrderId, result.output.submittedOrders[0].clientOrderId)
  assert.ok(result.trace.some((step) => step.source === "createLegacyPositionReducerRuntimeDispatch"))
  assert.ok(result.trace.some((step) => step.kind === "simulated-broker"))
  assert.ok(result.trace.some((step) => step.kind === "assertion"))
})

test("production RS runtime resolves caller-supplied symbol, configuration and market rules", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-custom-config",
    scenarioId: "RS-RUNTIME-SELL-CUSTOM-CONFIG-001",
  })

  assert.equal(result.scenarioId, "RS-RUNTIME-SELL-CUSTOM-CONFIG-001")
  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.action.quantity, "46")
  const runtimeStep = result.trace.find((step) =>
    step.source === "createLegacyPositionReducerRuntimeDispatch")
  assert.equal(runtimeStep.inputs.symbol, "ADAUSDT")
  assert.deepEqual(runtimeStep.inputs.marketMetadata.tradingRules, [
    {
      type: "PRICE_INCREMENT",
      status: "SUPPORTED",
      amount: "0.01",
    },
    {
      type: "QUANTITY_INCREMENT",
      status: "SUPPORTED",
      amount: "0.1",
    },
    {
      type: "MIN_QUANTITY",
      status: "SUPPORTED",
      amount: "0.1",
    },
    {
      type: "MIN_NOTIONAL",
      status: "SUPPORTED",
      amount: "5",
    },
  ])
})

test("production RS runtime rejects inconsistent symbol/asset configuration before dispatch", async () => {
  await assert.rejects(
    executeLegacyPositionReducerRuntimeScenario({
      runId: "run-rs-runtime-invalid-market",
      input: {
        symbol: "ADAUSDT",
        baseAssetCode: "BTC",
      },
    }),
    /symbol must match its base and quote asset codes/,
  )
})

test("production RS submitter records a rejected SELL and invokes the STOP workflow", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-rejected",
    scenarioId: "RS-RUNTIME-SELL-REJECTION-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.submissionRejected, true)
  assert.equal(result.output.submittedOrders.length, 0)
  assert.equal(result.output.stopFactAppended, true)
  assert.ok(result.output.reservedSellCycle,
    "The unresolved rejected SELL must retain its sole-cycle reservation.")
})

test("production RS accounting durably stops after a profitable partial CANCELED SELL", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-partial-cancel",
    scenarioId: "RS-RUNTIME-SELL-PARTIAL-CANCEL-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.terminalSell.orderStatus, "CANCELED")
  assert.equal(result.output.terminalSell.executedQuantity, "2.5")
  assert.equal(result.output.terminalSell.profitabilityEligible, true)
  assert.equal(result.output.terminalSell.cycleState.status, "UNRESOLVED")
  assert.equal(result.output.terminalSell.cycleState.terminalReconciled, true)
  assert.equal(result.output.terminalSell.eventFillStaged, true)
  assert.equal(result.output.terminalSell.eventWorkflowFailedClosed, true)
  assert.equal(result.output.terminalSell.stopFactAppended, true,
    "The adverse terminal SELL must persist the simulated account-wide STOP fact.")
  assert.equal(result.output.reservedSellCycle, null,
    "Canonical terminal accounting releases the terminal order reservation; account STOP remains active.")
  assert.ok(result.output.simulationFacts.some((fact) =>
    fact.factType === "RECOVERY_SELLER_MIXED_SELL_RECONCILED"))
})

test("production RS accounting durably stops after a fully FILLED SELL misses the profitability target", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-filled-under-target",
    scenarioId: "RS-RUNTIME-SELL-FILLED-UNDER-TARGET-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.terminalSell.orderStatus, "FILLED",
    "The simulated broker lifecycle must report the complete SELL as FILLED.")
  assert.equal(result.output.terminalSell.executedQuantity, "55",
    "The FILLED SELL must reconcile its complete 55-unit original quantity.")
  assert.equal(result.output.terminalSell.profitabilityEligible, false,
    "The realized quote proceeds after the canonical commission must miss the approved target.")
  assert.equal(result.output.terminalSell.cycleState.status, "UNRESOLVED",
    "An under-target FILLED SELL must not close the Legacy Position Reducer cycle.")
  assert.equal(result.output.terminalSell.cycleState.terminalReconciled, true,
    "The full canonical fill and terminal order facts must reconcile before STOP is accepted.")
  assert.equal(result.output.terminalSell.cycleState.profitabilityEligible, false,
    "The canonical cycle state must retain the failed profitability result.")
  assert.equal(result.output.terminalSell.eventFillStaged, true,
    "The production user-data transition must stage the canonical SELL fill exactly once.")
  assert.equal(result.output.terminalSell.stagedSellFillCount, 1,
    "The complete terminal SELL fill must be staged exactly once.")
  assert.equal(result.output.terminalSell.eventWorkflowFailedClosed, true,
    "The terminal event must fail closed after the adverse profitability outcome.")
  assert.equal(result.output.terminalSell.marketPaused, true,
    "The affected market must be paused after the terminal profitability STOP.")
  assert.ok(result.output.terminalSell.pauseReasons.includes("RS_TERMINAL_SELL_PROFITABILITY_STOP"),
    "The production event workflow must use the canonical under-target FILLED SELL STOP reason.")
  assert.equal(result.output.terminalSell.stopFactAppended, true,
    "The adverse FILLED SELL must durably append the account-wide STOP fact.")
  assert.equal(result.output.reservedSellCycle, null,
    "Canonical terminal accounting releases the completed order reservation while account STOP remains active.")
})

test("production RS STOP blocks new BUY spending while allowing an eligible first recovery SELL", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-stop-buy-block-sell-allowed",
    scenarioId: "RS-RUNTIME-STOP-BLOCK-BUY-ALLOW-SELL-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.stopAdmissionChecks.buyAdmissionBlocked, true,
    "The BUY admission gate must remain active while STOP permits the eligible SELL.")
  assert.equal(result.output.stopAdmissionChecks.sellActionSide, "SELL",
    "The higher-price dispatch must still submit an eligible first recovery SELL.")
  assert.equal(result.output.stopAdmissionChecks.stopStateStatus, "STOPPED",
    "The STOP must remain latched after the recovery SELL is submitted.")
  assert.equal(result.output.stopAdmissionChecks.sellAdmissionBlocked, false,
    "A durably persisted RS STOP must leave the first recovery SELL gate available.")
  assert.equal(result.output.action.side, "SELL",
    "The result must contain the eligible recovery SELL action.")
  assert.equal(result.output.submitted, true,
    "The production runtime must report the simulated SELL as submitted.")
})

test("production RS runtime fails closed when terminal reconciliation persistence fails", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-terminal-reconciliation-persistence-failure",
    scenarioId: "RS-RUNTIME-SELL-TERMINAL-RECONCILIATION-PERSISTENCE-FAILURE-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.terminalSell.orderStatus, "FILLED",
    "The canonical broker terminal status must remain FILLED after persistence fails.")
  assert.equal(result.output.terminalSell.terminalReconciliationFailed, true,
    "The production accounting boundary must report its failed durable reconciliation.")
  assert.equal(result.output.terminalSell.terminalReconciled, false,
    "The runtime must not report terminal reconciliation as committed.")
  assert.equal(result.output.terminalSell.eventWorkflowFailedClosed, true,
    "The production order-event workflow must fail closed.")
  assert.equal(result.output.terminalSell.stopFactAppended, true,
    "The account STOP must be durably appended in the run-local operational store.")
  assert.equal(result.output.terminalSell.marketPaused, true,
    "The affected market must be paused after reconciliation persistence fails.")
  assert.equal(result.output.buyAdmissionBlocked, true,
    "RS BUY admission must remain blocked after the terminal reconciliation failure.")
  assert.equal(result.output.sellAdmissionBlocked, false,
    "A durable RS STOP must not block the first eligible recovery SELL.")
  assert.equal(result.output.reservedSellCycle.clientOrderId,
    result.output.terminalSell.clientOrderId,
    "The sole-SELL reservation must remain held until reconciliation commits.")
  assert.equal(result.output.terminalSell.stagedSellFillCount, 1,
    "The canonical fill must be staged once for the failed reconciliation attempt.")
})

test("production RS runtime fails closed when account STOP persistence fails after an under-target FILLED SELL", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-filled-stop-persistence-failure",
    scenarioId: "RS-RUNTIME-SELL-STOP-PERSISTENCE-FAILURE-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.terminalSell.orderStatus, "FILLED",
    "The broker terminal state must remain FILLED even when STOP persistence fails.")
  assert.equal(result.output.terminalSell.cycleState.status, "UNRESOLVED",
    "The under-target cycle must remain unresolved.")
  assert.equal(result.output.terminalSell.cycleState.terminalReconciled, true,
    "Canonical terminal accounting must complete before the STOP persistence failure is handled.")
  assert.equal(result.output.terminalSell.profitabilityEligible, false,
    "The realized profitability gates must remain failed.")
  assert.equal(result.output.terminalSell.stopFactAppended, false,
    "The simulated operational store must not claim a STOP fact was persisted.")
  assert.equal(result.output.terminalSell.stopPersistenceFailed, true,
    "The production workflow must surface that durable account STOP could not be confirmed.")
  assert.equal(result.output.terminalSell.marketPaused, true,
    "The affected market must still be paused after STOP persistence fails.")
  assert.ok(result.output.terminalSell.pauseReasons.includes("RS_TERMINAL_SELL_PROFITABILITY_STOP"),
    "The failure path must retain the canonical under-target FILLED SELL STOP reason.")
  assert.equal(result.output.terminalSell.eventWorkflowFailedClosed, true,
    "The terminal event must fail closed when account STOP persistence is unavailable.")
  assert.equal(result.output.terminalSell.sellAdmissionBlocked, true,
    "The STOP workflow must block SELL admission until the STOP fact is durably acknowledged.")
  assert.equal(result.output.terminalSell.buyAdmissionBlocked, true,
    "The STOP workflow must block new BUY spending even if durable STOP persistence fails.")
  assert.equal(result.output.terminalSell.postFailureSellAdmissionBlocked, true,
    "The production runtime must continue blocking SELL admission after persistence fails.")
  assert.equal(result.output.terminalSell.postFailureSubmittedOrderCount, 0,
    "The production runtime must submit no further orders while account STOP persistence is unresolved.")
  assert.equal(result.output.terminalSell.postFailureActionSubmitted, false,
    "The follow-up production dispatch must not create an order action.")
  assert.equal(result.output.reservedSellCycle, null,
    "The terminal reservation may be released only after canonical accounting has committed.")
})

test("production RS runner catalogue is a projection of the canonical scenario registry", () => {
  const catalog = getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry })
  assert.deepEqual(
    catalog.map((scenario) => scenario.id),
    legacyPositionReducerScenarioRegistry.map((scenario) => scenario.id),
    "The DSR catalogue must expose the canonical RS definitions in canonical order without inventing or omitting scenario IDs.",
  )
  const helperScenario = catalog.find((scenario) => scenario.id === "RS-004-011")
  assert.equal(helperScenario.executable, true)
  assert.equal(helperScenario.executionStatus, "EXECUTABLE")
  const runtimeScenario = catalog.find((scenario) => scenario.id === "RS-RUNTIME-SELL-SUBMISSION-001")
  assert.equal(runtimeScenario.executable, true,
    "Runtime-flow scenarios are eligible for isolated simulation; the host enforces launcher attestation.")
  assert.equal(runtimeScenario.executionStatus, "EXECUTABLE")
  assert.equal(runtimeScenario.status, "PARTIAL")
  assert.equal(runtimeScenario.layer, "APPLICATION")
  assert.ok(runtimeScenario.readinessReasons.some((reason) => reason.includes("remaining infrastructure")))
  assert.equal(runtimeScenario.readinessReasons.some((reason) => reason.includes("OS-level sandbox")), false)
})

test("production RS runtime fails closed before broker submission when SELL intent persistence fails", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-sell-intent-persistence-failure",
    scenarioId: "RS-RUNTIME-SELL-INTENT-PERSISTENCE-FAILURE-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.submissionRejected, true,
    "The production submitter must fail the SELL when its durable intent cannot be recorded.")
  assert.equal(result.output.submittedOrders.length, 0,
    "The simulated broker must not acknowledge an order whose intent was not durably recorded.")
  assert.equal(result.output.brokerSubmissionCallCount, 0,
    "The broker port must not be called before durable submission intent succeeds.")
  assert.equal(result.output.stopFactAppended, true,
    "An unresolved SELL submission must latch the run-local account STOP.")
  assert.equal(result.output.reservedSellCycle, null,
    "A SELL cycle must not be reserved before durable submission intent succeeds.")
  assert.equal(result.output.buyAdmissionBlocked, true,
    "Failed intent persistence must keep RS BUY admission blocked.")
  assert.equal(result.output.sellAdmissionBlocked, false,
    "After durable STOP acknowledgement, the first recovery SELL remains eligible.")
})


test("production RS runtime fails closed when broker acknowledgement outcome persistence fails", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-sell-outcome-persistence-failure",
    scenarioId: "RS-RUNTIME-SELL-OUTCOME-PERSISTENCE-FAILURE-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.submissionRejected, true,
    "The submitter must not report success when the broker acknowledgement outcome is not durably recorded.")
  assert.equal(result.output.brokerSubmissionCallCount, 1,
    "The simulated broker must be called once before the outcome persistence failure.")
  assert.ok(result.output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_INTENT"),
    "The immutable SELL intent must be persisted before broker placement.")
  assert.equal(result.output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_OUTCOME"), false,
    "The failed outcome append must not appear as a durable fact.")
  assert.equal(result.output.stopFactAppended, true,
    "An acknowledged-but-unconfirmed submission must latch the run-local account STOP.")
  assert.notEqual(result.output.reservedSellCycle, null,
    "The sole-SELL reservation must remain retained while the submission outcome is unresolved.")
  assert.equal(result.output.buyAdmissionBlocked, true,
    "RS BUY admission must remain blocked while broker outcome persistence is unresolved.")
  assert.equal(result.output.sellAdmissionBlocked, false,
    "A durably persisted STOP leaves the first recovery SELL gate available.")
})


test("production RS runtime keeps account admission blocked when both outcome and STOP persistence fail", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-sell-outcome-and-stop-persistence-failure",
    scenarioId: "RS-RUNTIME-SELL-OUTCOME-AND-STOP-PERSISTENCE-FAILURE-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.submissionRejected, true,
    "The submitter must fail closed when both outcome and STOP persistence are unavailable.")
  assert.equal(result.output.brokerSubmissionCallCount, 1,
    "The simulated broker must be called once before both persistence failures.")
  assert.ok(result.output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_INTENT"),
    "The durable SELL intent must exist before the broker side effect.")
  assert.equal(result.output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_OUTCOME"), false,
    "The failed outcome append must not be reported as durable.")
  assert.equal(result.output.stopFactAppended, false,
    "The failed STOP append must not be reported as durable.")
  assert.notEqual(result.output.reservedSellCycle, null,
    "The SELL reservation must remain retained while broker outcome and STOP persistence are unresolved.")
  assert.equal(result.output.buyAdmissionBlocked, true,
    "The in-memory RS BUY latch must stay active despite STOP persistence failure.")
  assert.equal(result.output.sellAdmissionBlocked, true,
    "The in-memory RS SELL latch must stay active while STOP persistence is unresolved.")
})


test("production RS runtime persists UNKNOWN and blocks BUY admission after broker placement throws", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-sell-broker-exception",
    scenarioId: "RS-RUNTIME-SELL-BROKER-EXCEPTION-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.submissionRejected, true,
    "A thrown broker transport error must remain an unresolved submission, not success.")
  assert.equal(result.output.brokerSubmissionCallCount, 1,
    "The simulated broker placement port must be invoked exactly once.")
  assert.ok(result.output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_INTENT"),
    "The durable SELL intent must precede the broker placement attempt.")
  assert.ok(result.output.simulationFacts.some((fact) =>
    fact.factType === "ORDER_SUBMISSION_OUTCOME" && fact.data?.outcome === "UNKNOWN"),
    "The ambiguous broker response must be durably classified UNKNOWN.")
  assert.equal(result.output.stopFactAppended, true,
    "An ambiguous broker outcome must latch the account STOP.")
  assert.notEqual(result.output.reservedSellCycle, null,
    "The sole-SELL reservation must remain held pending reconciliation.")
  assert.equal(result.output.buyAdmissionBlocked, true,
    "RS BUY admission must remain blocked after the broker transport exception.")
  assert.equal(result.output.sellAdmissionBlocked, false,
    "A durably persisted STOP must leave the first recovery SELL gate available.")
})


test("production RS runtime fails closed when sole-SELL reservation callback fails", async () => {
  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-sell-reservation-failure",
    scenarioId: "RS-RUNTIME-SELL-RESERVATION-FAILURE-001",
    input: {
      marketPrice: "12.3",
    },
  })

  assert.equal(result.passed, true, JSON.stringify(result.assertions))
  assert.equal(result.output.submissionRejected, true,
    "The production submitter must reject when the sole-SELL reservation callback fails.")
  assert.ok(result.output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_INTENT"),
    "The immutable SELL intent must be recorded before reservation.")
  assert.equal(result.output.brokerSubmissionCallCount, 0,
    "The broker must not be called unless the sole-SELL reservation is accepted.")
  assert.equal(result.output.reservedSellCycle, null,
    "The failed reservation callback must not leave a cycle reservation.")
  assert.equal(result.output.stopFactAppended, true,
    "Reservation failure must latch account STOP.")
  assert.equal(result.output.buyAdmissionBlocked, true,
    "RS BUY admission must remain blocked after reservation failure.")
  assert.equal(result.output.sellAdmissionBlocked, false,
    "A durable STOP must leave the first recovery SELL gate available.")
})


test("Legacy Position Reducer DSR projection blocks executable declarations without registered executor bindings", () => {
  const registration = getLegacyPositionReducerRunnerCatalog({
    scenarioDefinitions: legacyPositionReducerScenarioRegistry,
    executorRegistry: createScenarioExecutorRegistry(),
  })
  const executableDeclarations = legacyPositionReducerScenarioRegistry.filter((scenario) => scenario.executable === true)
  assert.ok(executableDeclarations.length > 0,
    "The regression must exercise at least one canonical Legacy Position Reducer executable declaration.")
  for (const definition of executableDeclarations) {
    const projected = registration.find((scenario) => scenario.id === definition.id)
    assert.equal(projected.executable, false,
      `Legacy Position Reducer scenario ${definition.id} must not be advertised as executable when its declared executor is unresolved.`)
    assert.equal(projected.executionStatus, "BLOCKED",
      `Legacy Position Reducer scenario ${definition.id} must fail closed in the public DSR catalogue when its executor is missing.`)
    assert.ok(projected.readinessReasons.some((reason) => reason.includes("executor")),
      `Legacy Position Reducer scenario ${definition.id} must explain that its executor binding is unavailable.`)
  }
})


test("production RS runtime projects actual business facts for its canonical Then state", async () => {
  const scenario = legacyPositionReducerScenarioRegistry.find(({ id }) =>
    id === "RS-RUNTIME-SELL-BROKER-EXCEPTION-001")
  assert.ok(scenario, "the broker-exception runtime scenario must remain registered")

  const result = await executeLegacyPositionReducerRuntimeScenario({
    runId: "run-rs-runtime-business-state-projection",
    scenarioId: scenario.id,
  })

  assert.deepEqual(result.businessState, scenario.then,
    "The runtime executor must project canonical Then fields from actual broker and operational-store evidence, not echo the expected object.")
})
