import { isDeepStrictEqual } from "node:util"
import { validateSingleActiveLegacyPositionReducerSell } from "../../../../src/strategies/legacy-position-reducer/use-cases/create-unknown-sell-reconciliation-workflow.js"

function createUnknownSellFixture({ input }) {
  const market = {
    id: input.marketId,
    symbol: input.symbol,
  }
  const unknownSell = {
    clientOrderId: input.clientOrderId,
    brokerOrderId: `broker-${input.clientOrderId}`,
    market,
    side: "SELL",
    status: "UNKNOWN",
  }
  const buyOrder = {
    clientOrderId: "lpr-buy-1",
    brokerOrderId: "broker-lpr-buy-1",
    market,
    side: "BUY",
    status: "PARTIALLY_FILLED",
  }
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: input.positionId,
    cycleId: input.cycleId,
  }
  const pauseCalls = []
  const reconciliationCalls = []
  const state = {
    registry: {
      getOwnership: ({ clientOrderId }) =>
        clientOrderId === input.clientOrderId ? ownership : undefined,
      getActiveOrders: ({ marketId }) => marketId === input.marketId ? [unknownSell] : [],
    },
    reconciledTerminalOrderClientIds: new Set(input.terminalReconciled === true
      ? [input.clientOrderId]
      : []),
    deferredEvaluations: new Set(),
  }
  const dependencies = {
    state,
    pause: async (pause) => {
      pauseCalls.push(pause)
    },
    ...(input.lookupOutcome === "UNAVAILABLE" ? {} : {
      cancelAndReconcileRecoverySells: async (request) => {
        reconciliationCalls.push(request)
        if (input.lookupOutcome === "FAILED") {
          return {
            ok: false,
            errors: [new Error(input.reconciliationError)],
          }
        }
        if (input.lookupOutcome === "DEFERRED") {
          return {
            ok: true,
            data: { deferred: true },
          }
        }
        if (input.lookupOutcome === "ACTIVE" ||
            input.lookupOutcome === "PARTIALLY_FILLED" ||
            input.lookupOutcome === "TERMINAL") {
          return {
            ok: true,
            data: {
              reconciledOrders: [{
                ...unknownSell,
                clientOrderId: input.lookupOutcome === "WRONG_ID"
                  ? "different-client-order-id"
                  : input.clientOrderId,
                status: input.resolvedStatus,
              }],
            },
          }
        }
        if (input.lookupOutcome === "WRONG_ID") {
          return {
            ok: true,
            data: {
              reconciledOrders: [{
                ...unknownSell,
                clientOrderId: "different-client-order-id",
                status: "OPEN",
              }],
            },
          }
        }
        return {
          ok: true,
          data: { reconciledOrders: [] },
        }
      },
    }),
  }
  return {
    buyOrder,
    dependencies,
    pauseCalls,
    reconciliationCalls,
    state,
  }
}

function createUnknownSellReconciliationActual({ result, fixture }) {
  const reconciliationRequest = fixture.reconciliationCalls[0]
  return {
    ok: result.result?.ok ?? true,
    activeSellCount: result.activeSells?.length ?? 0,
    activeSellClientOrderId: result.activeSells?.[0]?.clientOrderId ?? null,
    activeSellStatus: result.activeSells?.[0]?.status ?? null,
    deferred: result.result?.data?.recoveryReplacementDeferred === true,
    deferredSymbolRecorded: fixture.state.deferredEvaluations.has(input.symbol),
    pauseCount: fixture.pauseCalls.length,
    pauseReason: fixture.pauseCalls[0]?.reason ?? null,
    failureStage: result.result?.failure?.stage ?? null,
    failureRetryable: result.result?.failure?.retryable ?? null,
    reconciliationCallCount: fixture.reconciliationCalls.length,
    reconciliationRequest: reconciliationRequest ? {
      symbol: reconciliationRequest.symbol,
      marketId: reconciliationRequest.marketId,
      strategyId: reconciliationRequest.strategyId,
      positionId: reconciliationRequest.positionId,
      cycleId: reconciliationRequest.cycleId,
      reconcileOnly: reconciliationRequest.reconcileOnly,
    } : null,
  }
}

export async function executeUnknownSellReconciliationScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const fixture = createUnknownSellFixture({
    input: definition.given.input,
  })
  const result = await validateSingleActiveLegacyPositionReducerSell({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: definition.given.input.symbol,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = createUnknownSellReconciliationActual({
    result,
    fixture,
  })
  const expected = definition.then
  const assertions = Object.entries(expected).map(([key, value]) => Object.freeze({
    name: `production UNKNOWN SELL reconciliation ${key} matches the independent scenario oracle`,
    passed: isDeepStrictEqual(actual[key], value),
    actual: actual[key],
    expected: value,
  }))
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input: input ?? definition.given.input,
    output: actual,
    expected,
    assertions: Object.freeze(assertions),
    passed: assertions.every(({ passed }) => passed),
    trace: Object.freeze([
      Object.freeze({
        id: "input-1",
        kind: "input",
        label: "Identity-scoped UNKNOWN SELL and reconciliation outcome",
        inputs: definition.given.input,
      }),
      Object.freeze({
        id: "reconciliation-1",
        kind: "production-application-workflow",
        label: "Resolve the UNKNOWN SELL through identity-scoped canonical reconciliation",
        source: "validateSingleActiveLegacyPositionReducerSell",
        inputs: fixture.reconciliationCalls[0] ?? null,
        outputs: actual,
      }),
      Object.freeze({
        id: "assertions-1",
        kind: "assertion",
        label: "Compare production reconciliation and pause behavior with the independent oracle",
        outputs: assertions,
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-application-workflow",
  })
}
