import assert from "node:assert/strict"
import test from "node:test"
import { Readable } from "node:stream"
import {
  executeLegacyPositionReducerRunnerScenario,
  getLegacyPositionReducerRunnerCatalog,
} from "./runner-adapter.js"
import { createLegacyPositionReducerHarvesterOptions } from "./executors/production-harvester-runtime.js"
import { Fill, Money, Quantity } from "../../bootstrap/broker-test-support.js"
import { startHarvester } from "../../../src/bootstrap/start-harvester.js"
import { StrategyId } from "../../../src/shared/domain/strategy-ids.js"
import { createProcessScenarioAdapter } from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { createNodeGuardedSimulationLauncher } from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "../../../src/infrastructure/http/scenario-runner-api.js"
import { legacyPositionReducerGraphMarketTickScenario as DEFINITION } from "./market-tick/buy-submission/scenario.js"
import { legacyPositionReducerGraphBuyFilledScenario as NEXT_DEFINITION } from "./market-tick-buy-fill/initial-buy-filled/scenario.js"
import { legacyPositionReducerGraphBuyPartiallyFilledScenario as PARTIAL_FILL_DEFINITION } from "./market-tick-buy-fill/initial-buy-partially-filled/scenario.js"
import { legacyPositionReducerGraphBuyPartiallyFilledAgainScenario as SECOND_PARTIAL_BUY_FILL_DEFINITION } from "./market-tick-buy-fill/second-partial-buy-fill/scenario.js"
import { legacyPositionReducerGraphBuyLifecycle005Scenario as SECOND_PARTIAL_FILL_DEFINITION } from "./market-tick-buy-fill/second-partial-fill/scenario.js"
import { legacyPositionReducerGraphBuyLifecycle006Scenario as COMPLETED_AFTER_PARTIAL_FILLS_DEFINITION } from "./market-tick-buy-fill/completed-after-partial-fills/scenario.js"
import { legacyPositionReducerGraphBuyLifecycle007Scenario as CANCELED_AFTER_PARTIAL_FILL_DEFINITION } from "./market-tick-buy-fill/canceled-after-partial-fill/scenario.js"
import { legacyPositionReducerGraphBuyLifecycle008Scenario as EXPIRED_AFTER_PARTIAL_FILL_DEFINITION } from "./market-tick-buy-fill/expired-after-partial-fill/scenario.js"
import { createScenarioGraphExecutionPayload } from "../shared/hsr.js"

const [CATALOG_ENTRY] = getLegacyPositionReducerRunnerCatalog({
  scenarioDefinitions: [DEFINITION],
})
const GRAPH_EXECUTION = createScenarioGraphExecutionPayload({
  scenario: DEFINITION,
})

test("LPR graph runner executes a market event through the production Harvester runtime", async () => {
  const result = await executeLegacyPositionReducerRunnerScenario({
    runId: "lpr-graph-market-tick",
    scenarioId: DEFINITION.id,
    definition: DEFINITION,
    catalogEntry: CATALOG_ENTRY,
    input: DEFINITION.defaultInput,
    execution: GRAPH_EXECUTION,
  })

  assert.equal(result.status, "COMPLETED",
    "Graph-mode requests must execute through the shared graph controller, not the legacy ordered scenario runner.")
  assert.equal(result.currentNodeId, "no-duplicate-buy",
    "The production market event must advance the canonical graph to its BUY-submitted checkpoint.")
  assert.equal(result.history.length, 2,
    "The graph must execute the initial BUY tick and the subsequent no-duplicate tick.")
  assert.equal(result.history[0].event.price, "1")
  assert.equal(result.history[1].event.price, "1")
  const buyOrders = result.history[0].evidence.orders.filter((order) =>
    order.strategyId === "legacy-position-reducer" && order.side === "BUY")
  assert.equal(buyOrders.length, 1)
  assert.equal(buyOrders[0].price, "0.997")
  assert.equal(buyOrders[0].quantity, "100")
  assert.equal(buyOrders[0].status, "OPEN",
    "Graph evidence must capture the actual configured BUY submitted by production Harvester.")
  assert.deepEqual(result.history[1].evidence.orders, DEFINITION.then.orders,
    "The second production tick must not submit a duplicate BUY.")
})


test("DSR blocks graph definitions without registered production event and evidence ports", () => {
  const [catalogEntry] = getLegacyPositionReducerRunnerCatalog({
    scenarioDefinitions: [DEFINITION],
    executorRegistry: {
      resolve: () => async () => ({}),
      resolveHarvesterOptions: () => undefined,
      resolveGraphEventHandler: () => undefined,
      resolveGraphEvidenceHandler: () => undefined,
      resolveGraphGuardEvaluator: () => undefined,
    },
  })

  assert.equal(catalogEntry.executable, false,
    "A registered ordered executor alone must not make a graph scenario launchable.")
  assert.equal(catalogEntry.executionStatus, "BLOCKED")
  assert.ok(catalogEntry.readinessReasons.some((reason) =>
    reason.includes("No registered executor binding")),
  "The catalog must explain why graph execution is unavailable.")
})

test("Legacy Position Reducer runner rejects unknown execution modes instead of falling back to ordered execution", async () => {
  await assert.rejects(executeLegacyPositionReducerRunnerScenario({
    runId: "lpr-graph-unknown-mode",
    scenarioId: DEFINITION.id,
    definition: DEFINITION,
    catalogEntry: CATALOG_ENTRY,
    input: DEFINITION.defaultInput,
    execution: {
      mode: "unknown",
    },
  }), /Unsupported Legacy Position Reducer execution mode/,
  "Unknown execution modes must fail closed instead of being interpreted as legacy scenario input.")
})

test("process-backed HSR transports graph execution separately and injects it into production runtime", async () => {
  const adapter = createProcessScenarioAdapter({
    strategyId: "legacy-position-reducer",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const result = await adapter.execute({
    runId: "lpr-graph-process-worker",
    scenarioId: DEFINITION.id,
    definition: DEFINITION,
    catalogEntry: CATALOG_ENTRY,
    input: DEFINITION.defaultInput,
    execution: GRAPH_EXECUTION,
  })

  assert.equal(result.status, "COMPLETED",
    "The process worker must dispatch graph mode through the shared production graph executor.")
  assert.equal(result.currentNodeId, "no-duplicate-buy",
    "The selected graph transition must execute inside the worker and advance the graph.")
  assert.equal(result.history.length, 2)
  assert.equal(result.history[0].event.type, "MARKET_TICK",
    "The market-price event sent separately from scenario input must arrive unchanged through worker IPC.")
  assert.equal(result.history[0].event.price, "1")
  const buyOrders = result.history[0].evidence.orders.filter((order) =>
    order.strategyId === "legacy-position-reducer" && order.side === "BUY")
  assert.equal(buyOrders.length, 1)
  assert.equal(buyOrders[0].price, "0.997")
  assert.equal(buyOrders[0].quantity, "100")
  assert.equal(buyOrders[0].status, "OPEN",
    "The worker must return evidence from the actual production simulation broker.")
  assert.equal(result.history[1].event.price, "1")
  assert.deepEqual(result.history[1].evidence.orders, DEFINITION.then.orders,
    "The worker must preserve the no-duplicate-BUY result on the second tick.")
})

function createGraphApiHost() {
  return createScenarioRunnerHost({
    sourceRevision: "a".repeat(40),
    adapters: [createProcessScenarioAdapter({
      strategyId: "legacy-position-reducer",
      spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
    })],
    strategyRegistrations: [{
      strategyId: "legacy-position-reducer",
      strategyKey: "LPR",
      strategyName: "Legacy Position Reducer",
      scenarios: [
        DEFINITION,
        NEXT_DEFINITION,
        PARTIAL_FILL_DEFINITION,
        SECOND_PARTIAL_BUY_FILL_DEFINITION,
        SECOND_PARTIAL_FILL_DEFINITION,
        COMPLETED_AFTER_PARTIAL_FILLS_DEFINITION,
        CANCELED_AFTER_PARTIAL_FILL_DEFINITION,
        EXPIRED_AFTER_PARTIAL_FILL_DEFINITION,
      ],
    }],
  })
}

async function submitGraphApiRequest({ host, body }) {
  const request = Object.assign(
    Readable.from([Buffer.from(JSON.stringify(body))]),
    {
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      headers: {},
    },
  )
  const response = {
    status: null,
    body: null,
    writeHead(status) {
      this.status = status
    },
    end(bodyText) {
      this.body = bodyText
    },
  }
  await handleScenarioRunnerRequest({
    request,
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner: host.runner,
    catalog: host.catalog,
  })
  return response
}

test("Scenario Runner API dispatches graph execution through worker IPC into the production runtime", async () => {
  const host = createGraphApiHost()
  try {
    const execution = GRAPH_EXECUTION
    const response = await submitGraphApiRequest({
      host,
      body: {
        strategyId: "legacy-position-reducer",
        scenarioId: DEFINITION.id,
        input: DEFINITION.defaultInput,
        execution,
      },
    })
    assert.equal(response.status, 202,
      `The public run API must accept a valid canonical graph execution request: ${response.body}`)
    const accepted = JSON.parse(response.body).data
    const completed = await host.runner.waitForRun(accepted.runId)
    assert.deepEqual(completed.input, DEFINITION.defaultInput,
      "Scenario input must remain separate from the graph execution payload.")
    assert.deepEqual(completed.execution, execution,
      "The run record must preserve replay and selected event data separately.")
    assert.equal(completed.status, "Completed")
    assert.equal(completed.output.currentNodeId, "no-duplicate-buy")
    assert.equal(completed.output.history[0].event.price, "1")
    assert.equal(completed.output.history.length, 2)
    assert.equal(completed.output.history[1].event.price, "1")
    assert.equal(completed.output.history[1].evidence.orders.some(({ side }) => side === "BUY"), true,
      "The API result must expose actual production BUY evidence.")
  } finally {
    await host.runner.close()
  }
})

test("Scenario Runner API fails graph runs with unknown transitions without injecting events", async () => {
  const host = createGraphApiHost()
  const execution = {
    ...GRAPH_EXECUTION,
    nextStep: {
      ...GRAPH_EXECUTION.nextStep,
      transitionId: "unknown-transition",
    },
  }
  try {
    const response = await submitGraphApiRequest({
      host,
      body: {
        strategyId: "legacy-position-reducer",
        scenarioId: DEFINITION.id,
        input: DEFINITION.defaultInput,
        execution,
      },
    })
    assert.equal(response.status, 202,
      "A structurally valid request is accepted before its worker validates the graph transition.")
    const accepted = JSON.parse(response.body).data
    const failed = await host.runner.waitForRun(accepted.runId)
    assert.equal(failed.status, "Failed",
      "An unknown graph transition must fail the run rather than report a successful graph step.")
    assert.deepEqual(failed.input, DEFINITION.defaultInput,
      "A failed graph run must retain scenario input independently.")
    assert.deepEqual(failed.execution, execution,
      "A failed graph run must retain its separate execution payload for diagnosis.")
    assert.match(failed.diagnostics.join(" "), /not available from current node/,
      "The API run record must expose the graph controller's unknown-transition failure.")
  } finally {
    await host.runner.close()
  }
})

test("concurrent production graph branches do not share order or event state", async () => {
  const secondExecution = {
    ...GRAPH_EXECUTION,
    replaySequence: [{
      ...GRAPH_EXECUTION.replaySequence[0],
      event: {
        ...GRAPH_EXECUTION.replaySequence[0].event,
        branchId: "second-branch",
      },
    }],
    nextStep: {
      ...GRAPH_EXECUTION.nextStep,
      event: {
        ...GRAPH_EXECUTION.nextStep.event,
        branchId: "second-branch",
      },
    },
  }
  const [first, second] = await Promise.all([
    executeLegacyPositionReducerRunnerScenario({
      runId: "lpr-graph-concurrent-one",
      scenarioId: DEFINITION.id,
      definition: DEFINITION,
      catalogEntry: CATALOG_ENTRY,
      input: DEFINITION.defaultInput,
      execution: GRAPH_EXECUTION,
    }),
    executeLegacyPositionReducerRunnerScenario({
      runId: "lpr-graph-concurrent-two",
      scenarioId: DEFINITION.id,
      definition: DEFINITION,
      catalogEntry: CATALOG_ENTRY,
      input: DEFINITION.defaultInput,
      execution: secondExecution,
    }),
  ])

  assert.equal(first.history.length, 2)
  assert.equal(second.history.length, 2)
  assert.equal(first.history[0].event.price, "1")
  assert.equal(first.history[1].event.price, "1")
  assert.equal(second.history[0].event.price, "1")
  assert.equal(second.history[1].event.price, "1")
  assert.equal(first.history[0].event.branchId, undefined)
  assert.equal(second.history[0].event.branchId, "second-branch",
    "The second graph branch must retain only its own event metadata.")
  assert.equal(first.history[1].evidence.submissionCount, 1,
    "The first graph branch must observe only its own production broker submission.")
  assert.equal(second.history[1].evidence.submissionCount, 1,
    "The second graph branch must observe only its own production broker submission.")
  assert.equal(first.history[1].evidence.orders.length, 1)
  assert.equal(second.history[1].evidence.orders.length, 1)
  assert.equal(first.history[1].evidence.orders[0].quantity, "100")
  assert.equal(second.history[1].evidence.orders[0].quantity, "100")
  assert.notStrictEqual(first.history[1].evidence.orders, second.history[1].evidence.orders,
    "Each concurrent graph branch must own its own broker evidence collection.")
})

async function assertBranchOperationalStoresAreIsolated({ first, second }) {
  const firstInitialRecords = first.store.getRecords()
  const secondInitialRecords = second.store.getRecords()
  await first.store.append({
    factType: "HSR_BRANCH_ISOLATION_TEST",
    data: {
      branchId: "first",
    },
  })
  const firstRecords = first.store.getRecords()
  const secondRecords = second.store.getRecords()
  assert.equal(firstRecords.length, firstInitialRecords.length + 1,
    "Appending an operational-state fact must add exactly one record to the first branch store.")
  assert.equal(firstRecords.at(-1).factType, "HSR_BRANCH_ISOLATION_TEST",
    "The first branch store must retain the fact appended by its own test action.")
  assert.equal(secondRecords.length, secondInitialRecords.length,
    "The second branch store must remain unchanged when the first branch appends a fact.")
  assert.equal(secondRecords.some(({ factType }) =>
    factType === "HSR_BRANCH_ISOLATION_TEST"), false,
  "Operational-state facts must not leak between graph branches.")
}

async function assertBranchEventPublishersAreIsolated({ firstOptions, secondOptions }) {
  const firstInitialEventCount = firstOptions.eventPublisher.events.length
  const secondInitialEventCount = secondOptions.eventPublisher.events.length
  assert.notEqual(firstOptions.eventPublisher, secondOptions.eventPublisher,
    "Each production graph branch must receive a run-local event publisher.")
  assert.notEqual(firstOptions.eventPublisher.events, secondOptions.eventPublisher.events,
    "Each production graph branch must own a distinct event queue.")
  await firstOptions.eventPublisher.publish({
    name: "branch-only-event",
    data: {
      branchId: "first",
    },
  })
  assert.equal(firstOptions.eventPublisher.events.length, firstInitialEventCount + 1,
    "Publishing a runtime event must append exactly one event to the first branch queue.")
  assert.equal(firstOptions.eventPublisher.events.at(-1).name, "branch-only-event",
    "The first branch queue must retain the event published by its own test action.")
  assert.equal(secondOptions.eventPublisher.events.length, secondInitialEventCount,
    "The second branch event queue must remain unchanged when the first branch publishes.") 
}

function assertBranchBrokerEventQueuesAreIsolated({ first, second }) {
  assert.notEqual(first.brokerState.subscriptions, second.brokerState.subscriptions,
    "Market-price event subscriptions must be branch-local.")
  assert.notEqual(first.brokerState.bookSubscriptions, second.brokerState.bookSubscriptions,
    "Book-ticker event subscriptions must be branch-local.")
  assert.notEqual(first.brokerState.fillHistoryByOrder, second.brokerState.fillHistoryByOrder,
    "User-data fill queues must be branch-local.")
  first.brokerState.subscriptions.set("BRANCH-ONLY", () => undefined)
  first.brokerState.bookSubscriptions.set("BRANCH-ONLY", () => undefined)
  first.brokerState.fillHistoryByOrder.set("branch-only-order", [])
  assert.equal(second.brokerState.subscriptions.has("BRANCH-ONLY"), false,
    "A price subscription created in one branch must not appear in another branch.")
  assert.equal(second.brokerState.bookSubscriptions.has("BRANCH-ONLY"), false,
    "A book-ticker subscription created in one branch must not appear in another branch.")
  assert.equal(second.brokerState.fillHistoryByOrder.has("branch-only-order"), false,
    "A user-data fill queue created in one branch must not appear in another branch.")
  assert.ok(first.brokerState.userDataHandlers,
    "The first production branch must register its own user-data handler.")
  assert.ok(second.brokerState.userDataHandlers,
    "The second production branch must register its own user-data handler.")
  assert.notEqual(first.brokerState.userDataHandlers, second.brokerState.userDataHandlers,
    "Production graph branches must not share user-data handler state.")
  assert.notEqual(first.brokerState.userDataHandlers.onEvent, second.brokerState.userDataHandlers.onEvent,
    "Production graph branches must register independent user-data event callbacks.")
}

async function assertBranchBrokerBalanceMutationsAreIsolated({
  first,
  firstBroker,
  secondBroker,
}) {
  const firstBefore = (await firstBroker.getAccountSnapshot()).data
  const secondBefore = (await secondBroker.getAccountSnapshot()).data
  first.applyFillToBalances({
    side: "BUY",
    quantity: { amount: "1" },
    quoteQuantity: { amount: "1" },
  })
  const firstAfter = (await firstBroker.getAccountSnapshot()).data
  const secondAfter = (await secondBroker.getAccountSnapshot()).data
  assert.notEqual(firstAfter.balances[0].free.amount, firstBefore.balances[0].free.amount,
    "A production fill must mutate its own branch's base-asset balance.")
  assert.notEqual(firstAfter.balances[1].free.amount, firstBefore.balances[1].free.amount,
    "A production fill must mutate its own branch's quote-asset balance.")
  assert.equal(secondAfter.balances[0].free.amount, secondBefore.balances[0].free.amount,
    "A production fill must not contaminate another branch's base-asset balance.")
  assert.equal(secondAfter.balances[1].free.amount, secondBefore.balances[1].free.amount,
    "A production fill must not contaminate another branch's quote-asset balance.")
}

function createBranchAccountingFill({ scenarioContext, providerIdentity, branchId }) {
  return new Fill({
    tradeId: `hsr-graph-branch-${branchId}-fill`,
    brokerOrderId: `hsr-graph-branch-${branchId}-broker-order`,
    clientOrderId: `hsr-graph-branch-${branchId}-client-order`,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market: scenarioContext.market,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: scenarioContext.quoteAsset,
    }),
    quantity: new Quantity({
      amount: "1",
      asset: scenarioContext.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "2",
      asset: scenarioContext.quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
    executedAt: scenarioContext.now(),
  })
}

function assertBranchHarvesterCompositionReferencesAreIsolated({
  firstHarvester,
  secondHarvester,
}) {
  assert.notEqual(firstHarvester, secondHarvester,
    "Each graph branch must start a distinct production Harvester composition.")
  assert.notEqual(firstHarvester.portfolio, secondHarvester.portfolio,
    "Each production Harvester must own a separate Portfolio instance.")
  assert.notEqual(firstHarvester.updateTradingAccounting, secondHarvester.updateTradingAccounting,
    "Each production Harvester must own its own serialized accounting workflow.")
  assert.notEqual(firstHarvester.getRecoveryLedger, secondHarvester.getRecoveryLedger,
    "Each production Harvester must own its own RecoveryLedger accessor and state.")
  assert.notEqual(firstHarvester.drainUserDataEvents, secondHarvester.drainUserDataEvents,
    "Each production Harvester must own an independent user-data event queue.")
  assert.notEqual(firstHarvester.eventPublisher, secondHarvester.eventPublisher,
    "Each production Harvester must publish through its own event queue.")
}

async function assertBranchProductionPortfolioAndAccountingAreIsolated({
  firstHarvester,
  secondHarvester,
  firstOptions,
}) {
  const fill = createBranchAccountingFill({
    scenarioContext: firstOptions.scenarioContext,
    providerIdentity: firstOptions.providerIdentity,
    branchId: "first",
  })
  const result = await firstHarvester.updateTradingAccounting({ fill })
  const errorMessages = (result.errors ?? []).map((error) =>
    error?.message ?? String(error))
  assert.equal(result.ok, true,
    `The first production branch must accept its own canonical fill: ${JSON.stringify(errorMessages)}.`)
  assert.equal(result.data.applied, true,
    "The first production branch must apply its accounting transition.")

  const marketId = firstOptions.scenarioContext.market.id
  const firstPosition = firstHarvester.portfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const secondPosition = secondHarvester.portfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(firstPosition.baseQuantity.amount, "1",
    "The first production branch must retain its own accounted base position.")
  assert.equal(secondPosition, undefined,
    "The second production branch must not inherit the first branch's Position.")
  assert.ok(firstHarvester.getRecoveryLedger({ marketId }),
    "The first production branch must create its own recovery-accounting ledger.")
  assert.equal(secondHarvester.getRecoveryLedger({ marketId }), undefined,
    "The second production branch must not inherit the first branch's RecoveryLedger.")
}

async function assertBranchProductionHarvesterRuntimesAreIsolated({
  firstOptions,
  secondOptions,
}) {
  const firstHarvester = await startHarvester(firstOptions)
  let secondHarvester
  try {
    secondHarvester = await startHarvester(secondOptions)
    assertBranchHarvesterCompositionReferencesAreIsolated({
      firstHarvester,
      secondHarvester,
    })
    await assertBranchProductionPortfolioAndAccountingAreIsolated({
      firstHarvester,
      secondHarvester,
      firstOptions,
    })
  } finally {
    await Promise.all([
      firstHarvester.stop(),
      ...(secondHarvester ? [secondHarvester.stop()] : []),
    ])
  }
}

function assertBranchRuntimeReferencesAreIsolated({ first, second }) {
  assert.notEqual(first, second,
    "Each graph branch must receive a separately composed production runtime context.")
  assert.notEqual(first.brokerState, second.brokerState,
    "Branches must not share mutable broker order registries.")
  assert.notEqual(first.brokerState.canonicalOrdersByBrokerId, second.brokerState.canonicalOrdersByBrokerId,
    "Each branch must own its canonical broker-order map.")
  assert.notEqual(first.submissions, second.submissions,
    "Broker adapter submission history must be branch-local.")
  assert.notEqual(first.emitUserDataEvent, second.emitUserDataEvent,
    "User-data event streams must be independently composed.")
  assert.notEqual(first.store, second.store,
    "Operational-state stores must not be shared between branches.")
  assert.notEqual(first.now, second.now,
    "Each branch must own its deterministic runtime clock.")
  assert.notEqual(first.loggerRecords, second.loggerRecords,
    "Adapter diagnostics must remain branch-local.")
}

function mutateAndAssertBranchLocalAdapters({ first, second }) {
  first.advanceClock(1_000)
  assert.notEqual(first.now(), second.now(),
    "Advancing one branch's clock must not advance another branch's clock.")
  first.submissions.push({ side: "BUY" })
  assert.equal(second.submissions.length, 0,
    "Mutating one branch's adapter state must not mutate another branch's adapter state.")
  first.brokerState.canonicalOrdersByBrokerId.set("branch-only-order", {})
  assert.equal(second.brokerState.canonicalOrdersByBrokerId.has("branch-only-order"), false,
    "A branch-local order must not appear in another branch's order registry.")
}

test("production graph branches own isolated broker, portfolio, event, store, clock and adapter state", async () => {
  const branchInput = {
    ...DEFINITION.defaultInput,
    baseBalanceFree: "400",
  }
  const firstOptions = await createLegacyPositionReducerHarvesterOptions({
    definition: DEFINITION,
    runId: "lpr-graph-branch-one",
    input: branchInput,
  })
  const secondOptions = await createLegacyPositionReducerHarvesterOptions({
    definition: DEFINITION,
    runId: "lpr-graph-branch-two",
    input: branchInput,
  })
  const first = firstOptions.scenarioContext
  const second = secondOptions.scenarioContext
  const firstBroker = await firstOptions.brokerAdapterFactory()
  const secondBroker = await secondOptions.brokerAdapterFactory()

  assertBranchRuntimeReferencesAreIsolated({
    first,
    second,
  })
  await assertBranchProductionHarvesterRuntimesAreIsolated({
    firstOptions,
    secondOptions,
  })
  await assertBranchBrokerBalanceMutationsAreIsolated({
    first,
    second,
    firstBroker,
    secondBroker,
  })
  mutateAndAssertBranchLocalAdapters({
    first,
    second,
  })
  assertBranchBrokerEventQueuesAreIsolated({
    first,
    second,
  })
  await assertBranchEventPublishersAreIsolated({
    firstOptions,
    secondOptions,
  })
  await assertBranchOperationalStoresAreIsolated({
    first,
    second,
  })
})
