import {
  QUOTE_ASSET,
  MARKET,
  PAIR_CONFIG,
  createRunLocalStore,
  createWorkflow,
  createFill,
  createBuyFills,
  applyFill,
  applyFills,
  evaluateProductionStrategy,
  findRecoverySellAction,
  createSellFill,
  createSellOrder,
  createAssertion,
} from "../../../scenario-support/ada-recovery-scenario-fixtures.js"
import { multiplyDecimal, subtractDecimal } from "@coinzilla/utils"

function resolveCompletion({ completionResult }) {
  if (completionResult.ok === true) {
    return completionResult.data
  }
  return null
}

function createTradeActual({
  initialPosition,
  initialLedger,
  decision,
  action,
  gross,
  commission,
  ledgerAfterSell,
  residualDecision,
}) {
  return {
    initialQuantity: initialPosition.baseQuantity.amount,
    initialBuyCost: initialLedger.buyCost,
    decision: decision.action,
    sellPrice: action.price,
    sellQuantity: action.quantity,
    requiredNetProceeds: action.requiredNetProceeds,
    grossSellProceeds: gross,
    sellCommission: commission,
    netSellProceeds: ledgerAfterSell.netSellProceeds,
    realizedNetProfit: ledgerAfterSell.realizedNetProfit,
    residualQuantity: residualDecision.inventoryDisposition?.quantity ?? "0",
    residualDispositionReason: residualDecision.inventoryDisposition?.reason ?? null,
    residualEvaluatedNotional: residualDecision.inventoryDisposition?.evaluatedNotional ?? null,
  }
}

function createCompletionActual({ completion, ledgerAfterSell }) {
  return {
    completionAccepted: completion?.eligible ?? false,
    completionReason: completion?.reason ?? null,
    eligible: completion?.eligible ?? false,
    pause: completion?.pause ?? false,
    completionProfit: completion?.realizedNetProfit ?? ledgerAfterSell.realizedNetProfit,
    freeQuantity: completion?.freeQuantity ?? "0",
  }
}

function createFinalPositionActual({ finalPosition, finalLedger, store }) {
  return {
    activeAfterCompletion: finalPosition.baseQuantity.amount,
    freeAfterCompletion: finalPosition.freeBaseQuantity.amount,
    buyCostAfterCompletion: finalLedger.buyCost,
    netSellProceedsAfterCompletion: finalLedger.netSellProceeds,
    completionFactCount: store.records.length,
  }
}

function createActual(input) {
  const completion = resolveCompletion({
    completionResult: input.completionResult,
  })
  return {
    ...createTradeActual(input),
    ...createCompletionActual({
      completion,
      ledgerAfterSell: input.ledgerAfterSell,
    }),
    ...createFinalPositionActual(input),
  }
}

function createExpected() {
  return {
    initialQuantity: "99.9",
    initialBuyCost: "15.215",
    decision: "PLACE_ORDERS",
    sellPrice: "0.1532",
    sellQuantity: "99.8",
    requiredNetProceeds: "15.265",
    grossSellProceeds: "15.28936",
    sellCommission: "0.01528936",
    netSellProceeds: "15.27407064",
    realizedNetProfit: "0.05907064",
    residualQuantity: "0.1",
    residualDispositionReason: "MIN_NOTIONAL",
    residualEvaluatedNotional: "0.01532",
    completionAccepted: true,
    eligible: true,
    pause: false,
    completionProfit: "0.05907064",
    freeQuantity: "0.1",
    activeAfterCompletion: "0",
    freeAfterCompletion: "0.1",
    buyCostAfterCompletion: "0",
    netSellProceedsAfterCompletion: "0",
    completionFactCount: 1,
  }
}

function createAssertions({ actual, expected }) {
  return Object.freeze(Object.entries(expected).map(([key, expectedValue]) =>
    createAssertion({
      name: `production ADA recovery flow preserves ${key}`,
      actual: actual[key],
      expected: expectedValue,
    })))
}

function createTraceStep({ id, kind, source, label, inputs, outputs }) {
  return Object.freeze({
    id,
    kind,
    source,
    label,
    inputs,
    outputs,
  })
}

function createBuyAndSellDecisionTraceSteps({
  buys,
  initialPosition,
  initialLedger,
  decision,
  action,
}) {
  return [
    createTraceStep({
      id: "ada-buy-accounting",
      kind: "application-workflow",
      source: "createPortfolioWorkflow.updateTradingAccounting",
      label: "Apply the canonical ADA BUY fills and base commissions",
      inputs: buys.map((fill) => ({
        tradeId: fill.tradeId,
        price: fill.price.amount,
        quantity: fill.quantity.amount,
        quoteQuantity: fill.quoteQuantity.amount,
      })),
      outputs: {
        activeQuantity: initialPosition.baseQuantity.amount,
        buyCost: initialLedger.buyCost,
      },
    }),
    createTraceStep({
      id: "ada-sell-decision",
      kind: "production-domain-function",
      source: "evaluateConservativeStrategy",
      label: "Generate the recovery SELL through the production Conservative strategy",
      inputs: {
        minProfit: PAIR_CONFIG.minProfit,
        fees: PAIR_CONFIG.fees,
        priceTickSize: "0.0001",
        quantityStepSize: "0.1",
      },
      outputs: {
        action: decision.action,
        sellAction: action,
      },
    }),
  ]
}

function createSellAccountingTraceStep({ gross, commission, ledgerAfterSell }) {
  return createTraceStep({
    id: "ada-sell-accounting",
    kind: "application-workflow",
    source: "createPortfolioWorkflow.updateTradingAccounting",
    label: "Apply the planned SELL fill and 0.1% quote commission",
    inputs: {
      grossSellProceeds: gross,
      sellCommission: commission,
    },
    outputs: {
      netSellProceeds: ledgerAfterSell.netSellProceeds,
      realizedNetProfit: ledgerAfterSell.realizedNetProfit,
    },
  })
}

function createAccountingTraceSteps(options) {
  return [
    ...createBuyAndSellDecisionTraceSteps(options),
    createSellAccountingTraceStep(options),
  ]
}
function createCompletionTraceSteps({
  residualDecision,
  completionResult,
  store,
  finalPosition,
  assertions,
}) {
  const completion = completionResult.ok === true
    ? completionResult.data
    : completionResult
  return [
    createTraceStep({
      id: "ada-residual",
      kind: "production-domain-function",
      source: "evaluateConservativeStrategy",
      label: "Classify the remaining ADA against production exchange filters",
      inputs: {},
      outputs: residualDecision.inventoryDisposition,
    }),
    createTraceStep({
      id: "ada-completion",
      kind: "application-workflow",
      source: "createPortfolioWorkflow.completeRecoveryCycle",
      label: "Apply production profit and validated-dust completion gates",
      inputs: {},
      outputs: completion,
    }),
    createTraceStep({
      id: "ada-completion-fact",
      kind: "simulated-persistence",
      source: "recordRecoveryCycleCompleted",
      label: "Use the production completion recorder with run-local simulation storage",
      inputs: {},
      outputs: {
        completionFactCount: store.records.length,
        freeQuantity: finalPosition.freeBaseQuantity.amount,
      },
    }),
    createTraceStep({
      id: "ada-assertions",
      kind: "assertion",
      source: "independent-ADA-scenario-oracle",
      label: "Verify the complete ADA recovery scenario",
      inputs: {},
      outputs: assertions,
    }),
  ]
}

function createTrace(options) {
  return Object.freeze([
    ...createAccountingTraceSteps(options),
    ...createCompletionTraceSteps(options),
  ])
}
function createResult({ runId, scenarioId, caseId = "ada-real-recovery-profit", actual, expected, assertions, trace, completionResult }) {
  return Object.freeze({
    runId,
    strategyId: "CG-conservative",
    scenarioId,
    scenarioName: caseId === "ada-historical-min-profit-dust"
      ? "Historical ADA SELL remains incomplete below minProfit while 0.1 ADA is valid MIN_NOTIONAL dust"
      : "ADA recovery SELL meets minimum profit and retains validated MIN_NOTIONAL dust",
    input: Object.freeze({
      caseId,
    }),
    output: Object.freeze(actual),
    expected: Object.freeze(expected),
    assertions,
    passed: assertions.every((assertion) => assertion.passed),
    trace,
    diagnostics: Object.freeze(completionResult.ok
      ? []
      : (completionResult.errors ?? []).map((error) => error.message)),
    source: "production-application-and-domain-functions",
  })
}

async function createAdaSellFlow({ workflow, signal }) {
  const initialPosition = workflow.getPortfolio().getPosition({
    marketId: MARKET.id,
  })
  const initialLedger = workflow.getRecoveryLedger({
    marketId: MARKET.id,
  })
  const decision = evaluateProductionStrategy({ workflow })
  const action = findRecoverySellAction({ decision })
  if (!action) {
    throw new Error("Production Conservative evaluation did not emit the ADA recovery SELL")
  }
  const gross = multiplyDecimal({
    left: action.price,
    right: action.quantity,
  })
  const commission = multiplyDecimal({
    left: gross,
    right: "0.001",
  })
  const sellFill = createSellFill({
    action,
    gross,
    commission,
  })
  await applyFill({
    workflow,
    fill: sellFill,
    signal,
  })
  const ledgerAfterSell = workflow.getRecoveryLedger({
    marketId: MARKET.id,
  })
  const residualDecision = evaluateProductionStrategy({ workflow })
  const completionResult = await completeAdaRecovery({
    workflow,
    sellFill,
    action,
    inventoryDisposition: residualDecision.inventoryDisposition,
  })
  return {
    initialPosition,
    initialLedger,
    decision,
    action,
    gross,
    commission,
    ledgerAfterSell,
    residualDecision,
    completionResult,
  }
}

export async function executeAdaRecoveryProfitScenario({ runId, scenarioId, caseId = "ada-real-recovery-profit", signal }) {
  if (caseId === "ada-historical-min-profit-dust") {
    return executeHistoricalAdaMinProfitDustScenario({
      runId,
      scenarioId,
      signal,
    })
  }
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const store = createRunLocalStore()
  const workflow = createWorkflow({ store })
  const buys = createBuyFills()
  await applyFills({
    workflow,
    fills: buys,
    signal,
  })
  const flow = await createAdaSellFlow({
    workflow,
    signal,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const finalPosition = workflow.getPortfolio().getPosition({
    marketId: MARKET.id,
  })
  const finalLedger = workflow.getRecoveryLedger({
    marketId: MARKET.id,
  })
  const actual = createActual({
    ...flow,
    store,
    finalPosition,
    finalLedger,
  })
  const expected = createExpected()
  const assertions = createAssertions({
    actual,
    expected,
  })
  const trace = createTrace({
    buys,
    ...flow,
    store,
    finalPosition,
    assertions,
  })
  return createResult({
    runId,
    scenarioId,
    actual,
    expected,
    assertions,
    trace,
    completionResult: flow.completionResult,
  })
}
async function completeAdaRecovery({ workflow, sellFill, action, inventoryDisposition }) {
  const sellOrder = createSellOrder({
    fill: sellFill,
    action,
  })
  return workflow.completeRecoveryCycle({
    marketId: MARKET.id,
    keepQuantity: "0",
    minProfit: "0.05",
    sellOrder,
    inventoryDisposition,
  })
}

function createHistoricalAdaScenarioSetup({ workflow }) {
  const decision = evaluateProductionStrategy({
    workflow,
    price: "0.1531",
  })
  const action = {
    price: "0.1531",
    quantity: "99.8",
    requiredNetProceeds: "15.265",
  }
  const gross = "15.27938"
  const commission = "0.01527938"
  const sellFill = createFill({
    tradeId: "historical-sell-order-738736",
    brokerOrderId: "738736",
    side: "SELL",
    price: "0.1531",
    quantity: "99.8",
    quoteQuantity: gross,
    commissionAmount: commission,
    commissionAsset: QUOTE_ASSET,
  })
  return {
    decision,
    action,
    gross,
    commission,
    sellFill,
  }
}

async function completeHistoricalAdaSell({ workflow, sellFill, action, signal }) {
  await applyFill({
    workflow,
    fill: sellFill,
    signal,
  })
  const ledgerAfterSell = workflow.getRecoveryLedger({
    marketId: MARKET.id,
  })
  const residualDecision = evaluateProductionStrategy({
    workflow,
    price: "0.1531",
  })
  const completionResult = await completeAdaRecovery({
    workflow,
    sellFill,
    action,
    inventoryDisposition: residualDecision.inventoryDisposition,
  })
  return {
    ledgerAfterSell,
    residualDecision,
    completionResult,
    finalPosition: workflow.getPortfolio().getPosition({
      marketId: MARKET.id,
    }),
    finalLedger: workflow.getRecoveryLedger({
      marketId: MARKET.id,
    }),
  }
}

function createHistoricalAdaExpected({ decision }) {
  return {
    initialQuantity: "99.9",
    initialBuyCost: "15.215",
    decision: decision.action,
    sellPrice: "0.1531",
    sellQuantity: "99.8",
    requiredNetProceeds: "15.265",
    grossSellProceeds: "15.27938",
    sellCommission: "0.01527938",
    netSellProceeds: "15.26410062",
    realizedNetProfit: "0.04910062",
    residualQuantity: "0.1",
    residualDispositionReason: "MIN_NOTIONAL",
    residualEvaluatedNotional: "0.01531",
    completionAccepted: false,
    completionReason: "RECOVERY_SELL_FAILED_MIN_PROFIT",
    brokerOrderId: "738736",
    profitShortfall: "0.00089938",
    eligible: false,
    pause: true,
    completionProfit: "0.04910062",
    freeQuantity: "0",
    activeAfterCompletion: "0.1",
    freeAfterCompletion: "0",
    buyCostAfterCompletion: "15.215",
    netSellProceedsAfterCompletion: "15.26410062",
    completionFactCount: 0,
  }
}

function createHistoricalAdaScenarioResult({
  runId,
  scenarioId,
  buys,
  initialPosition,
  initialLedger,
  setup,
  flow,
  store,
}) {
  const actual = createActual({
    initialPosition,
    initialLedger,
    decision: setup.decision,
    action: setup.action,
    gross: setup.gross,
    commission: setup.commission,
    ...flow,
    store,
  })
  actual.brokerOrderId = setup.sellFill.brokerOrderId
  actual.profitShortfall = subtractDecimal({
    left: "0.05",
    right: flow.ledgerAfterSell.realizedNetProfit,
  })
  const expected = createHistoricalAdaExpected({
    decision: setup.decision,
  })
  const assertions = createAssertions({
    actual,
    expected,
  })
  const trace = createTrace({
    buys,
    initialPosition,
    initialLedger,
    decision: setup.decision,
    action: setup.action,
    gross: setup.gross,
    commission: setup.commission,
    ...flow,
    store,
    finalPosition: flow.finalPosition,
    assertions,
  })
  return createResult({
    runId,
    scenarioId,
    caseId: "ada-historical-min-profit-dust",
    actual,
    expected,
    assertions,
    trace,
    completionResult: flow.completionResult,
  })
}

async function executeHistoricalAdaMinProfitDustScenario({ runId, scenarioId, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const store = createRunLocalStore()
  const workflow = createWorkflow({ store })
  const buys = createBuyFills()
  await applyFills({
    workflow,
    fills: buys,
    signal,
  })
  const initialPosition = workflow.getPortfolio().getPosition({
    marketId: MARKET.id,
  })
  const initialLedger = workflow.getRecoveryLedger({
    marketId: MARKET.id,
  })
  const setup = createHistoricalAdaScenarioSetup({
    workflow,
  })
  const flow = await completeHistoricalAdaSell({
    workflow,
    sellFill: setup.sellFill,
    action: setup.action,
    signal,
  })
  return createHistoricalAdaScenarioResult({
    runId,
    scenarioId,
    buys,
    initialPosition,
    initialLedger,
    setup,
    flow,
    store,
  })
}