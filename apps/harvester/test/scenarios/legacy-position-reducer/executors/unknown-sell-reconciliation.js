import { isDeepStrictEqual } from "node:util"
import { validateSingleActiveLegacyPositionReducerSell } from "../../../../src/strategies/legacy-position-reducer/use-cases/create-unknown-sell-reconciliation-workflow.js"

function createUnknownSellOrders({ input }) {
  const market = {
    id: input.marketId,
    symbol: input.symbol,
  }
  return {
    unknownSell: {
      clientOrderId: input.clientOrderId,
      brokerOrderId: `broker-${input.clientOrderId}`,
      market,
      side: "SELL",
      status: "UNKNOWN",
    },
    buyOrder: {
      clientOrderId: "lpr-buy-1",
      brokerOrderId: "broker-lpr-buy-1",
      market,
      side: "BUY",
      status: "PARTIALLY_FILLED",
    },
  }
}

function createUnknownSellState({ input, unknownSell, ownership }) {
  return {
    registry: {
      getOwnership: ({ clientOrderId }) => {
        if (clientOrderId === input.clientOrderId || clientOrderId === "lpr-buy-1") {
          return ownership
        }
        return undefined
      },
      getActiveOrders: ({ marketId }) => {
        if (marketId === input.marketId) {
          return [unknownSell]
        }
        return []
      },
    },
    reconciledTerminalOrderClientIds: new Set(input.terminalReconciled === true
      ? [input.clientOrderId]
      : []),
    deferredEvaluations: new Set(),
  }
}

function createCanonicalReconciliationPort({ input, unknownSell, reconciliationCalls }) {
  return async (request) => {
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
        data: {
          deferred: true,
        },
      }
    }
    if (["ACTIVE", "PARTIALLY_FILLED", "TERMINAL"].includes(input.lookupOutcome)) {
      return {
        ok: true,
        data: {
          reconciledOrders: [{
            ...unknownSell,
            clientOrderId: input.clientOrderId,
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
      data: {
        reconciledOrders: [],
      },
    }
  }
}

function createUnknownSellDependencies({ input, state, unknownSell, pauseCalls, reconciliationCalls }) {
  const dependencies = {
    state,
    pause: async (pause) => {
      pauseCalls.push(pause)
    },
  }
  if (input.lookupOutcome !== "UNAVAILABLE") {
    dependencies.cancelAndReconcileRecoverySells = createCanonicalReconciliationPort({
      input,
      unknownSell,
      reconciliationCalls,
    })
  }
  return dependencies
}

function createUnknownSellFixture({ input }) {
  const { unknownSell, buyOrder } = createUnknownSellOrders({ input })
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: input.positionId,
    cycleId: input.cycleId,
  }
  const pauseCalls = []
  const reconciliationCalls = []
  const state = createUnknownSellState({
    input,
    unknownSell,
    ownership,
  })
  const dependencies = createUnknownSellDependencies({
    input,
    state,
    unknownSell,
    pauseCalls,
    reconciliationCalls,
  })
  return {
    buyOrder,
    dependencies,
    pauseCalls,
    reconciliationCalls,
    state,
  }
}

function projectReconciliationRequest({ reconciliationCalls }) {
  const request = reconciliationCalls[0]
  if (!request) {
    return null
  }
  return {
    symbol: request.symbol,
    marketId: request.marketId,
    strategyId: request.strategyId,
    positionId: request.positionId,
    cycleId: request.cycleId,
    reconcileOnly: request.reconcileOnly,
  }
}

function createUnknownSellLifecycleFacts({ result }) {
  return {
    ok: result.result?.ok ?? true,
    activeSellCount: result.activeSells?.length ?? 0,
    activeSellClientOrderId: result.activeSells?.[0]?.clientOrderId ?? null,
    activeSellStatus: result.activeSells?.[0]?.status ?? null,
    deferred: result.result?.data?.recoveryReplacementDeferred === true,
  }
}

function createUnknownSellPauseFacts({ fixture }) {
  return {
    pauseCount: fixture.pauseCalls.length,
    pauseReason: fixture.pauseCalls[0]?.reason ?? null,
  }
}

function createUnknownSellFailureFacts({ result }) {
  return {
    failureStage: result.result?.failure?.stage ?? null,
    failureRetryable: result.result?.failure?.retryable ?? null,
  }
}

function createUnknownSellReconciliationActual({ result, fixture, input }) {
  return {
    ...createUnknownSellLifecycleFacts({ result }),
    deferredSymbolRecorded: fixture.state.deferredEvaluations.has(input.symbol),
    ...createUnknownSellPauseFacts({ fixture }),
    ...createUnknownSellFailureFacts({ result }),
    reconciliationCallCount: fixture.reconciliationCalls.length,
    reconciliationRequest: projectReconciliationRequest({
      reconciliationCalls: fixture.reconciliationCalls,
    }),
  }
}

function createUnknownSellAssertions({
    actual,
    expected,
  }) {
  return Object.entries(expected).map(([key, value]) => Object.freeze({
    name: `production UNKNOWN SELL reconciliation ${key} matches the independent scenario oracle`,
    passed: isDeepStrictEqual(actual[key], value),
    actual: actual[key],
    expected: value,
  }))
}

function createUnknownSellTrace({
      definition,
      fixture,
      actual,
      assertions,
    }) {
  return Object.freeze([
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
  ])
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
  const scenarioInput = definition.given.input
  const fixture = createUnknownSellFixture({
    input: scenarioInput,
  })
  const result = await validateSingleActiveLegacyPositionReducerSell({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: scenarioInput.symbol,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = createUnknownSellReconciliationActual({
    result,
    fixture,
    input: scenarioInput,
  })
  const expected = definition.then
  const assertions = createUnknownSellAssertions({
    actual,
    expected,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input: input ?? scenarioInput,
    output: actual,
    expected,
    assertions: Object.freeze(assertions),
    passed: assertions.every(({ passed }) => passed),
    trace: createUnknownSellTrace({
      definition,
      fixture,
      actual,
      assertions,
    }),
    diagnostics: Object.freeze([]),
    source: "production-application-workflow",
  })
}
