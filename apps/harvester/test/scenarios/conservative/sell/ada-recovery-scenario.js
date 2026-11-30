import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { multiplyDecimal, subtractDecimal } from "@coinzilla/utils"
import { evaluateConservativeStrategy } from "../../../../src/domain/strategies/conservative/strategy.js"
import { createPortfolioWorkflow } from "../../../../src/use-cases/create-portfolio-workflow.js"
import { recordRecoveryCycleCompleted } from "../../../../src/use-cases/record-recovery-cycle-completed.js"

const BASE_ASSET = new Asset({
  id: "scenario:ADA",
  code: "ADA",
})
const QUOTE_ASSET = new Asset({
  id: "scenario:USDT",
  code: "USDT",
})
const MARKET = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset: BASE_ASSET,
  quoteAsset: QUOTE_ASSET,
})
const PAIR_CONFIG = Object.freeze({
  investment: 100,
  orderQuantity: 50,
  sellQuantity: 50,
  keepQuantity: 0,
  minProfit: 0.05,
  priceStepPercent: 0.05,
  makerPercent: 0.1,
  takerPercent: 0.1,
  thirdAssetFeeQuoteValue: "0",
  pricePrecision: 4,
  quantityPrecision: 1,
})
const MARKET_METADATA = Object.freeze({
  market: MARKET,
  orderType: "LIMIT_MAKER",
  tradingRules: Object.freeze({
    constraints: Object.freeze([
      Object.freeze({
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "0.0001",
        }),
      }),
      Object.freeze({
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "0.1",
        }),
      }),
      Object.freeze({
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "0.1",
        }),
      }),
      Object.freeze({
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "5",
        }),
      }),
    ]),
  }),
})

function createRunLocalStore() {
  const records = []
  return {
    records,
    append: async (fact) => {
      const record = Object.freeze({
        factId: fact.factId,
        factType: fact.factType,
        data: Object.freeze({
          ...fact.data,
        }),
      })
      records.push(record)
      return {
        ok: true,
        data: {
          durable: true,
          record,
        },
      }
    },
  }
}

function createWorkflow({ store }) {
  return createPortfolioWorkflow({
    evaluateStrategy: () => ({
      actions: [],
    }),
    logger: {},
    onOperationalStateRecoveryCycleCompleted: ({
      recoveryLedger,
      position,
      sellOrder,
      completion,
      minProfit,
    }) => recordRecoveryCycleCompleted({
      operationalStateStore: store,
      recoveryLedger,
      position,
      sellOrder,
      completion,
      minProfit,
    }),
  })
}

function createFill({
  tradeId,
  side,
  price,
  quantity,
  quoteQuantity,
  commissionAmount,
  commissionAsset,
  brokerOrderId,
}) {
  return new Fill({
    tradeId,
    brokerOrderId: brokerOrderId ?? `ada-${tradeId}-broker-order`,
    clientOrderId: `ada-${tradeId}-client-order`,
    market: MARKET,
    side,
    price: new Money({
      amount: price,
      asset: QUOTE_ASSET,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: BASE_ASSET,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: QUOTE_ASSET,
    }),
    commissions: [
      new Commission({
        amount: new Money({
          amount: commissionAmount,
          asset: commissionAsset,
        }),
      }),
    ],
    commissionStatus: "COMPLETE",
    executedAt: side === "BUY" ? 1 : 2,
  })
}

function createBuyFills() {
  return [
    createFill({
      tradeId: "buy-1",
      side: "BUY",
      price: "0.1524",
      quantity: "50",
      quoteQuantity: "7.62",
      commissionAmount: "0.05",
      commissionAsset: BASE_ASSET,
    }),
    createFill({
      tradeId: "buy-2",
      side: "BUY",
      price: "0.1519",
      quantity: "50",
      quoteQuantity: "7.595",
      commissionAmount: "0.05",
      commissionAsset: BASE_ASSET,
    }),
  ]
}

async function applyFill({ workflow, fill, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const result = await workflow.updateTradingAccounting({
    fill,
  })
  if (result.ok !== true) {
    throw result.errors?.[0] ??
      new Error("Production ADA accounting rejected a canonical scenario fill")
  }
}

async function applyFills({ workflow, fills, signal }) {
  for (const fill of fills) {
    await applyFill({
      workflow,
      fill,
      signal,
    })
  }
}

function evaluateProductionStrategy({ workflow, price = "0.1532" }) {
  return evaluateConservativeStrategy({
    marketPrice: {
      symbol: MARKET.symbol,
      price,
      timestamp: 1_800_000_000_000,
    },
    pairConfig: PAIR_CONFIG,
    settings: {},
    portfolio: workflow.getPortfolio(),
    recoveryLedger: workflow.getRecoveryLedger({
      marketId: MARKET.id,
    }),
    marketMetadata: MARKET_METADATA,
    activeOrders: [],
  })
}

function findRecoverySellAction({ decision }) {
  return decision.actions.find((item) =>
    item.side === "SELL" && item.purpose === "RECOVERY_SELL")
}

function createSellFill({ action, gross, commission }) {
  return createFill({
    tradeId: "recovery-sell",
    side: "SELL",
    price: action.price,
    quantity: action.quantity,
    quoteQuantity: gross,
    commissionAmount: commission,
    commissionAsset: QUOTE_ASSET,
  })
}

function createSellOrder({ fill, action }) {
  return new CanonicalOrder({
    clientOrderId: fill.clientOrderId,
    brokerOrderId: fill.brokerOrderId,
    market: MARKET,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({
      amount: action.price,
      asset: QUOTE_ASSET,
    }),
    originalQuantity: new Quantity({
      amount: action.quantity,
      asset: BASE_ASSET,
    }),
    executedQuantity: new Quantity({
      amount: action.quantity,
      asset: BASE_ASSET,
    }),
    status: "FILLED",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
    completedAt: 2,
  })
}

function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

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
        makerPercent: PAIR_CONFIG.makerPercent,
        takerPercent: PAIR_CONFIG.takerPercent,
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