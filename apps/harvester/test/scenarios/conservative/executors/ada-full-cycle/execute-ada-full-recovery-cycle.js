import { MARKET, validateStrategySubmissionOwnership, strategyProjectors, strategyReplayAdapters, MIN_PROFIT, compareDecimal, multiplyDecimal, subtractDecimal, StrategyId, projectHarvesterOperationalState } from "./shared.js"
import { createScenarioOperationalStateStore, readOperationalStateRecords, createScenarioRunStore, createAppRuntime } from "./runtime.js"
import { createAssertion, createTraceStep, persistProcessStart, executeBuyStage, executeSellStage } from "./execution.js"

export function createScenarioExpected() {
  return {
    buySubmissionCount: 1,
    sellSubmissionCount: 1,
    simulatedCommittedFillFactCount: 2,
    simulatedCommittedCompletionFactCount: 1,
    projectedCompletedCycleCountFromFreshProjection: 1,
    activeQuantityAfterCompletion: "0",
    freeQuantityAfterCompletion: "0.1",
    completionFactDustStatus: "EXCHANGE_CONSTRAINED_DUST",
    completionFactDustReason: "MIN_NOTIONAL",
    completionFactDustQuantity: "0.1",
    independentProfitMeetsMinProfit: true,
    completionFactContainsBothFills: true,
    recoverySellStrategyId: StrategyId.COIN_GRABBER,
    recoverySellPurpose: "RECOVERY_SELL",
    recoverySellHasPositionOwnership: true,
    recoverySellHasLprCycleId: false,
  }
}

export function createScenarioCycleAssertions({
      actual,
      expected,
    }) {
  return [
    createAssertion({
      name: "Production Harvester composition submits exactly one ADA BUY",
      actual: actual.buySubmissionCount,
      expected: expected.buySubmissionCount,
    }),
    createAssertion({
      name: "Production Harvester composition submits exactly one recovery SELL",
      actual: actual.sellSubmissionCount,
      expected: expected.sellSubmissionCount,
    }),
    createAssertion({
      name: "Conservative recovery SELL retains Conservative strategy ownership",
      actual: actual.recoverySellStrategyId,
      expected: expected.recoverySellStrategyId,
    }),
    createAssertion({
      name: "Conservative recovery SELL uses the RECOVERY_SELL order purpose",
      actual: actual.recoverySellPurpose,
      expected: expected.recoverySellPurpose,
    }),
    createAssertion({
      name: "Conservative recovery SELL retains its Position identity without an LPR cycle",
      actual: actual.recoverySellHasPositionOwnership && !actual.recoverySellHasLprCycleId,
      expected: expected.recoverySellHasPositionOwnership && !expected.recoverySellHasLprCycleId,
    }),
    createAssertion({
      name: "Production Portfolio workflow resets active recovery quantity after completion",
      actual: actual.activeQuantityAfterCompletion,
      expected: expected.activeQuantityAfterCompletion,
    }),
    createAssertion({
      name: "Production completion retains the validated 0.1 ADA dust as free quantity",
      actual: actual.freeQuantityAfterCompletion,
      expected: expected.freeQuantityAfterCompletion,
    }),
  ]
}

export function createScenarioDurabilityAssertions({
      actual,
      expected,
    }) {
  return [
    createAssertion({
      name: "Both exchange fills are durably recorded through recordExecutionFill",
      actual: actual.simulatedCommittedFillFactCount,
      expected: expected.simulatedCommittedFillFactCount,
    }),
    createAssertion({
      name: "Recovery completion is durably recorded exactly once",
      actual: actual.simulatedCommittedCompletionFactCount,
      expected: expected.simulatedCommittedCompletionFactCount,
    }),
    createAssertion({
      name: "A fresh operational-state projection from a fresh read of simulated committed facts retains the completed ADA cycle",
      actual: actual.projectedCompletedCycleCountFromFreshProjection,
      expected: expected.projectedCompletedCycleCountFromFreshProjection,
    }),
  ]
}

export function createScenarioDustAssertions({ actual, expected }) {
  const disposition = actual.productionCompletionFactInventoryDisposition
  return [
    createAssertion({
      name: "Production completion classifies residual as exchange-constrained dust",
      actual: disposition?.status ?? null,
      expected: expected.completionFactDustStatus,
    }),
    createAssertion({
      name: "Production completion identifies MIN_NOTIONAL as the limiting filter",
      actual: disposition?.reason ?? null,
      expected: expected.completionFactDustReason,
    }),
    createAssertion({
      name: "Production completion retains exactly the residual 0.1 ADA",
      actual: disposition?.quantity ?? null,
      expected: expected.completionFactDustQuantity,
    }),
  ]
}

export function createScenarioProfitAssertions({ actual, expected, buyFill, sellFill, completionFact }) {
  const independentProfit = actual.independentlyCalculatedNetProfit
  const hasBothFillIds = completionFact?.data.appliedFillIds?.length === 2 &&
    completionFact.data.appliedFillIds.includes(buyFill.id) &&
    completionFact.data.appliedFillIds.includes(sellFill.id)
  return [
    createAssertion({
      name: "Independent BUY/SELL fill oracle meets minProfit",
      actual: compareDecimal({
        left: independentProfit,
        right: MIN_PROFIT,
      }) >= 0,
      expected: expected.independentProfitMeetsMinProfit,
    }),
    createAssertion({
      name: "Durable completion fact references both canonical execution fills",
      actual: hasBothFillIds,
      expected: expected.completionFactContainsBothFills,
    }),
    createAssertion({
      name: "Durable completion profit matches the independent fill oracle",
      actual: compareDecimal({
        left: completionFact?.data.realizedNetProfit ?? "0",
        right: independentProfit,
      }) === 0,
      expected: true,
    }),
  ]
}

export function resolveRecoverySellOwnership({ records } = {}) {
  const sellIntent = records.find((record) =>
    record.factType === "ORDER_SUBMISSION_INTENT" && record.data?.side === "SELL")
  const ownership = sellIntent?.data
  return {
    recoverySellStrategyId: ownership?.strategyId ?? null,
    recoverySellPurpose: ownership?.purpose ?? null,
    recoverySellHasPositionOwnership:
      typeof ownership?.positionId === "string" && ownership.positionId.length > 0,
    recoverySellHasLprCycleId: ownership?.cycleId !== undefined,
  }
}

export function createScenarioActual({ runtime, records, projectedCycles, independentNetProfit, simulatedStoreVerified }) {
  const completionFacts = records.filter((record) => record.factType === "RECOVERY_CYCLE_COMPLETED")
  const fillFacts = records.filter((record) => record.factType === "EXECUTION_FILL_APPLIED")
  const recoverySellOwnership = resolveRecoverySellOwnership({ records })
  const position = runtime.workflow.getPortfolio().getPosition({
    marketId: MARKET.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  return {
    buySubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "BUY").length,
    sellSubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "SELL").length,
    ...recoverySellOwnership,
    simulatedCommittedFillFactCount: fillFacts.length,
    simulatedCommittedCompletionFactCount: completionFacts.length,
    projectedCompletedCycleCountFromFreshProjection: projectedCycles.length,
    simulatedStoreVerified,
    independentlyCalculatedNetProfit: independentNetProfit,
    activeQuantityAfterCompletion: position.baseQuantity.amount,
    freeQuantityAfterCompletion: position.freeBaseQuantity.amount,
    productionCompletionFactProfit: completionFacts[0]?.data.realizedNetProfit ?? null,
    productionCompletionFactInventoryDisposition: completionFacts[0]?.data.inventoryDisposition ?? null,
    productionCompletionFactFillIds: completionFacts[0]?.data.appliedFillIds ?? [],
    completionFacts,
  }
}

export function appendRestartProjectionTrace({
    trace,
    projected,
    projectedCycles,
  }) {
  trace.push(createTraceStep({
    id: "ada-restart-projection",
    source: "projectHarvesterOperationalState",
    label: "A fresh production operational-state projection reconstructed the completed recovery-cycle evidence",
    outputs: {
      source: projected.data.source,
      candidateOnly: projected.data.candidateOnly,
      recoveryCycles: projectedCycles,
    },
  }))
}

export function createScenarioPayload({ runId, scenarioId, actual, expected, assertions, trace }) {
  const output = { ...actual }
  delete output.completionFacts
  return Object.freeze({
    runId,
    strategyId: "CG-conservative",
    scenarioId,
    scenarioName: "ADA recovery BUY-to-SELL cycle completes through production Harvester orchestration and remains in simulated-fact projection",
    input: Object.freeze({}),
    output: Object.freeze(output),
    expected: Object.freeze(expected),
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze(trace),
    diagnostics: Object.freeze([]),
    source: "production-harvester-composition-and-operational-state-projection",
  })
}

export async function calculateCompletionProjection({ store, buyFill, sellFill }) {
  const sellQuoteCommission = multiplyDecimal({
    left: sellFill.quoteQuantity.amount,
    right: "0.001",
  })
  const netSellProceeds = subtractDecimal({
    left: sellFill.quoteQuantity.amount,
    right: sellQuoteCommission,
  })
  const independentNetProfit = subtractDecimal({
    left: netSellProceeds,
    right: buyFill.quoteQuantity.amount,
  })
  const records = await readOperationalStateRecords({ store })
  const verified = await store.verify()
  if (verified?.ok !== true || verified.data?.valid !== true) {
    throw verified?.errors?.[0] ?? new Error("Scenario persistence simulation verification failed")
  }
  const restartedStore = createScenarioOperationalStateStore({ backing: store.backing })
  const restartedRecords = await readOperationalStateRecords({ store: restartedStore })
  const projected = projectHarvesterOperationalState({
    records: restartedRecords,
    validateStrategySubmissionOwnership,
    strategyProjectors,
    strategyReplayAdapters,
  })
  if (projected?.ok !== true) {
    throw projected?.errors?.[0] ?? new Error("Fresh production projection rejected the ADA recovery facts")
  }
  return {
    projected,
    projectedCycles: projected.data.recoveryCycles,
    independentNetProfit,
    records,
    restartedRecords,
    simulatedStoreVerified: verified.data.valid,
  }
}

export function appendSimulatedFactTrace({ trace, actual, buyFill, sellFill, completionFact }) {
  if (actual.simulatedCommittedFillFactCount > 0) {
    trace.push(createTraceStep({
      id: "ada-fill-facts-simulated-commit",
      source: "recordExecutionFill",
      label: "Production accounting callbacks submitted the canonical BUY and SELL facts to the run-local simulated store",
      outputs: {
        fillFactCount: actual.simulatedCommittedFillFactCount,
        fillIds: [buyFill.id, sellFill.id],
      },
    }))
  }
  if (completionFact) {
    trace.push(createTraceStep({
      id: "ada-completion-fact-simulated-commit",
      source: "recordRecoveryCycleCompleted",
      label: "Production completion callback submitted the accepted recovery cycle to the run-local simulated store",
      outputs: {
        completionFactCount: actual.simulatedCommittedCompletionFactCount,
        cycleId: completionFact.data.cycleId ?? null,
        appliedFillIds: actual.productionCompletionFactFillIds,
        realizedNetProfit: actual.productionCompletionFactProfit,
      },
    }))
  }
}

export function createScenarioAssertions({ actual, expected, buyFill, sellFill, completionFact }) {
  return [
    ...createScenarioCycleAssertions({
      actual,
      expected,
    }),
    ...createScenarioDurabilityAssertions({
      actual,
      expected,
    }),
    ...createScenarioDustAssertions({
      actual,
      expected,
    }),
    ...createScenarioProfitAssertions({
      actual,
      expected,
      buyFill,
      sellFill,
      completionFact,
    }),
  ]
}

export async function createScenarioResult({ runId, scenarioId, runtime, store, trace, buyFill, sellFill }) {
  const projection = await calculateCompletionProjection({
    store,
    buyFill,
    sellFill,
  })
  const actual = createScenarioActual({
    runtime,
    records: projection.restartedRecords,
    projectedCycles: projection.projectedCycles,
    simulatedStoreVerified: projection.simulatedStoreVerified,
    independentNetProfit: projection.independentNetProfit,
  })
  const expected = createScenarioExpected()
  const [completionFact] = actual.completionFacts
  appendSimulatedFactTrace({
    trace,
    actual,
    buyFill,
    sellFill,
    completionFact,
  })
  const assertions = createScenarioAssertions({
    actual,
    expected,
    buyFill,
    sellFill,
    completionFact,
  })
  appendRestartProjectionTrace({
    trace,
    projected: projection.projected,
    projectedCycles: projection.projectedCycles,
  })
  return createScenarioPayload({
    runId,
    scenarioId,
    actual,
    expected,
    assertions,
    trace,
  })
}

export async function executeAdaFullRecoveryCycleScenario({ runId, scenarioId, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const store = await createScenarioRunStore()
  try {
    await persistProcessStart({ store })
    const runtime = createAppRuntime({ store })
    const trace = []
    const { buyFill } = await executeBuyStage({
      runtime,
      trace,
      signal,
    })
    const { sellFill } = await executeSellStage({
      runtime,
      trace,
      signal,
    })
    return await createScenarioResult({
      runId,
      scenarioId,
      runtime,
      store,
      trace,
      buyFill,
      sellFill,
    })
  } finally {
    await store.cleanup()
  }
}
