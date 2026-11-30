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
import { multiplyDecimal } from "@coinzilla/utils"
import { evaluateConservativeStrategy } from "../../domain/strategies/conservative/strategy.js"
import { createPortfolioWorkflow } from "../../use-cases/create-portfolio-workflow.js"
import { recordRecoveryCycleCompleted } from "../../use-cases/record-recovery-cycle-completed.js"

const BASE_ASSET = new Asset({ id: "scenario:ADA", code: "ADA" })
const QUOTE_ASSET = new Asset({ id: "scenario:USDT", code: "USDT" })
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
      { type: "PRICE_INCREMENT", status: "SUPPORTED", value: { amount: "0.0001" } },
      { type: "QUANTITY_INCREMENT", status: "SUPPORTED", value: { amount: "0.1" } },
      { type: "MIN_QUANTITY", status: "SUPPORTED", value: { amount: "0.1" } },
      { type: "MIN_NOTIONAL", status: "SUPPORTED", value: { amount: "5" } },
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
        data: Object.freeze({ ...fact.data }),
      })
      records.push(record)
      return { ok: true, data: { durable: true, record } }
    },
  }
}

function createWorkflow({ store }) {
  return createPortfolioWorkflow({
    evaluateStrategy: () => ({ actions: [] }),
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
}) {
  return new Fill({
    tradeId,
    brokerOrderId: `ada-${tradeId}-broker-order`,
    clientOrderId: `ada-${tradeId}-client-order`,
    market: MARKET,
    side,
    price: new Money({ amount: price, asset: QUOTE_ASSET }),
    quantity: new Quantity({ amount: quantity, asset: BASE_ASSET }),
    quoteQuantity: new Money({ amount: quoteQuantity, asset: QUOTE_ASSET }),
    commissions: [new Commission({
      amount: new Money({ amount: commissionAmount, asset: commissionAsset }),
    })],
    commissionStatus: "COMPLETE",
    executedAt: side === "BUY" ? 1 : 2,
  })
}

async function applyFill({ workflow, fill, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const result = await workflow.updateTradingAccounting({ fill })
  if (result.ok !== true) {
    throw result.errors?.[0] ?? new Error("Production ADA accounting rejected a canonical scenario fill")
  }
}

function evaluateProductionStrategy({ workflow }) {
  return evaluateConservativeStrategy({
    marketPrice: {
      symbol: MARKET.symbol,
      price: "0.1532",
      timestamp: 1_800_000_000_000,
    },
    pairConfig: PAIR_CONFIG,
    settings: {},
    portfolio: workflow.getPortfolio(),
    recoveryLedger: workflow.getRecoveryLedger({ marketId: MARKET.id }),
    marketMetadata: MARKET_METADATA,
    activeOrders: [],
  })
}

function createSellOrder({ fill, action }) {
  return new CanonicalOrder({
    clientOrderId: fill.clientOrderId,
    brokerOrderId: fill.brokerOrderId,
    market: MARKET,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({ amount: action.price, asset: QUOTE_ASSET }),
    originalQuantity: new Quantity({ amount: action.quantity, asset: BASE_ASSET }),
    executedQuantity: new Quantity({ amount: action.quantity, asset: BASE_ASSET }),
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

export async function executeAdaRecoveryProfitScenario({ runId, scenarioId, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const store = createRunLocalStore()
  const workflow = createWorkflow({ store })
  const buys = [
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
  for (const fill of buys) {
    await applyFill({ workflow, fill, signal })
  }
  const initialPosition = workflow.getPortfolio().getPosition({ marketId: MARKET.id })
  const initialLedger = workflow.getRecoveryLedger({ marketId: MARKET.id })
  const decision = evaluateProductionStrategy({ workflow })
  const action = decision.actions.find((item) =>
    item.side === "SELL" && item.purpose === "RECOVERY_SELL")
  if (!action) {
    throw new Error("Production Conservative evaluation did not emit the ADA recovery SELL")
  }
  const gross = multiplyDecimal({ left: action.price, right: action.quantity })
  const commission = multiplyDecimal({ left: gross, right: "0.001" })
  const sellFill = createFill({
    tradeId: "recovery-sell",
    side: "SELL",
    price: action.price,
    quantity: action.quantity,
    quoteQuantity: gross,
    commissionAmount: commission,
    commissionAsset: QUOTE_ASSET,
  })
  await applyFill({ workflow, fill: sellFill, signal })
  const ledgerAfterSell = workflow.getRecoveryLedger({ marketId: MARKET.id })
  const residualDecision = evaluateProductionStrategy({ workflow })
  const completionResult = await workflow.completeRecoveryCycle({
    marketId: MARKET.id,
    keepQuantity: "0",
    minProfit: "0.05",
    sellOrder: createSellOrder({ fill: sellFill, action }),
    inventoryDisposition: residualDecision.inventoryDisposition,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const completion = completionResult.ok === true ? completionResult.data : null
  const finalPosition = workflow.getPortfolio().getPosition({ marketId: MARKET.id })
  const finalLedger = workflow.getRecoveryLedger({ marketId: MARKET.id })
  const actual = {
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
    residualQuantity: residualDecision.inventoryDisposition?.quantity ?? finalPosition.baseQuantity.amount,
    residualDispositionReason: residualDecision.inventoryDisposition?.reason ?? null,
    residualEvaluatedNotional: residualDecision.inventoryDisposition?.evaluatedNotional ?? null,
    completionAccepted: completionResult.ok === true,
    eligible: completion?.eligible ?? false,
    pause: completion?.pause ?? false,
    completionProfit: completion?.realizedNetProfit ?? ledgerAfterSell.realizedNetProfit,
    freeQuantity: completion?.freeQuantity ?? "0",
    activeAfterCompletion: finalPosition.baseQuantity.amount,
    freeAfterCompletion: finalPosition.freeBaseQuantity.amount,
    buyCostAfterCompletion: finalLedger.buyCost,
    netSellProceedsAfterCompletion: finalLedger.netSellProceeds,
    completionFactCount: store.records.length,
  }
  const expected = {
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
  const assertions = Object.freeze(Object.entries(expected).map(([key, expectedValue]) =>
    createAssertion({
      name: `production ADA recovery flow preserves ${key}`,
      actual: actual[key],
      expected: expectedValue,
    })))
  const trace = Object.freeze([
    Object.freeze({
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
    Object.freeze({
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
      outputs: { action: decision.action, sellAction: action },
    }),
    Object.freeze({
      id: "ada-sell-accounting",
      kind: "application-workflow",
      source: "createPortfolioWorkflow.updateTradingAccounting",
      label: "Apply the planned SELL fill and 0.1% quote commission",
      outputs: {
        netSellProceeds: ledgerAfterSell.netSellProceeds,
        realizedNetProfit: ledgerAfterSell.realizedNetProfit,
      },
    }),
    Object.freeze({
      id: "ada-residual",
      kind: "production-domain-function",
      source: "evaluateConservativeStrategy",
      label: "Classify the remaining ADA against production exchange filters",
      outputs: residualDecision.inventoryDisposition,
    }),
    Object.freeze({
      id: "ada-completion",
      kind: "application-workflow",
      source: "createPortfolioWorkflow.completeRecoveryCycle",
      label: "Apply production profit and validated-dust completion gates",
      outputs: completion ?? completionResult,
    }),
    Object.freeze({
      id: "ada-completion-fact",
      kind: "simulated-persistence",
      source: "recordRecoveryCycleCompleted",
      label: "Use the production completion recorder with run-local simulation storage",
      outputs: {
        completionFactCount: store.records.length,
        freeQuantity: finalPosition.freeBaseQuantity.amount,
      },
    }),
    Object.freeze({
      id: "ada-assertions",
      kind: "assertion",
      label: "Verify the complete ADA recovery scenario",
      outputs: assertions,
    }),
  ])
  return Object.freeze({
    runId,
    strategyId: "CG-conservative",
    scenarioId,
    scenarioName: "ADA recovery SELL meets minimum profit and retains validated MIN_NOTIONAL dust",
    input: Object.freeze({ caseId: "ada-real-recovery-profit" }),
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
