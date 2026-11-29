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
import { validateScenarioInput } from "../../application/scenario-runner/validate-scenario-input.js"
import { createPortfolioWorkflow } from "../../use-cases/create-portfolio-workflow.js"
import { recordRecoveryCycleCompleted } from "../../use-cases/record-recovery-cycle-completed.js"
import { getCgConservativeScenarioRegistration } from "./cg-conservative-scenario-catalog.js"

const STRATEGY_ID = "CG-conservative"
const BASE_ASSET = new Asset({ id: "scenario:ZRO", code: "ZRO" })
const QUOTE_ASSET = new Asset({ id: "scenario:USDT", code: "USDT" })
const MARKET = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset: BASE_ASSET,
  quoteAsset: QUOTE_ASSET,
})

const ZRO_QUANTITY_STEP_CASE = Object.freeze({
  buy: { quantity: "5", price: "1.081", quoteQuantity: "5.405", commission: { amount: "0.005", asset: "base" } },
  sell: { quantity: "4.98", price: "1.089", quoteQuantity: "5.42322", commission: { amount: "0.00542322", asset: "quote" } },
  keepQuantity: "0.01",
  minProfit: "0.01",
  inventoryDisposition: {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.005",
    reason: "QUANTITY_INCREMENT",
    quantityStepSize: "0.01",
    evaluatedQuantity: "0",
    evaluatedPrice: "1.089",
    evaluatedNotional: "0.005445",
  },
  expected: {
    completionAccepted: true,
    eligible: true,
    reason: null,
    pause: false,
    realizedNetProfit: "0.01279678",
    freeQuantity: "0.015",
    activeQuantity: "0.015",
    activeAfterCompletion: "0",
    freeAfterCompletion: "0.015",
    spentAfterCompletion: "0",
    buyCostAfterCompletion: "0",
    netSellProceedsAfterCompletion: "0",
    completionFactCount: 1,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.005",
      reason: "QUANTITY_INCREMENT",
      quantityStepSize: "0.01",
      evaluatedQuantity: "0",
      evaluatedPrice: "1.089",
      evaluatedNotional: "0.005445",
    },
  },
})

const POSITIVE_SUB_STEP_CASE = Object.freeze({
  buy: { quantity: "1.2", price: "10", quoteQuantity: "12" },
  sell: { quantity: "0.1", price: "130", quoteQuantity: "13" },
  keepQuantity: "1",
  minProfit: "0.01",
  inventoryDisposition: {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.1",
    reason: "QUANTITY_INCREMENT",
    quantityStepSize: "0.2",
    evaluatedQuantity: "0.1",
    evaluatedPrice: "130",
    evaluatedNotional: "13",
  },
  expected: {
    completionAccepted: true,
    eligible: true,
    reason: null,
    pause: false,
    realizedNetProfit: "1",
    freeQuantity: "1.1",
    activeQuantity: "1.1",
    activeAfterCompletion: "0",
    freeAfterCompletion: "1.1",
    spentAfterCompletion: "0",
    buyCostAfterCompletion: "0",
    netSellProceedsAfterCompletion: "0",
    completionFactCount: 1,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.1",
      reason: "QUANTITY_INCREMENT",
      quantityStepSize: "0.2",
      evaluatedQuantity: "0.1",
      evaluatedPrice: "130",
      evaluatedNotional: "13",
    },
  },
})

const MINIMUM_QUANTITY_CASE = Object.freeze({
  buy: { quantity: "1.14", price: "100", quoteQuantity: "114" },
  sell: { quantity: "0.1", price: "1150", quoteQuantity: "115" },
  keepQuantity: "1",
  minProfit: "0.01",
  inventoryDisposition: {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.04",
    reason: "MIN_QUANTITY",
    minimumQuantity: "0.05",
    evaluatedQuantity: "0.04",
    evaluatedPrice: "100",
  },
  expected: {
    completionAccepted: true,
    eligible: true,
    reason: null,
    pause: false,
    realizedNetProfit: "1",
    freeQuantity: "1.04",
    activeQuantity: "1.04",
    activeAfterCompletion: "0",
    freeAfterCompletion: "1.04",
    spentAfterCompletion: "0",
    buyCostAfterCompletion: "0",
    netSellProceedsAfterCompletion: "0",
    completionFactCount: 1,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_QUANTITY",
      minimumQuantity: "0.05",
      evaluatedQuantity: "0.04",
      evaluatedPrice: "100",
    },
  },
})

const MINIMUM_NOTIONAL_CASE = Object.freeze({
  buy: { quantity: "1.14", price: "100", quoteQuantity: "114" },
  sell: { quantity: "0.1", price: "1150", quoteQuantity: "115" },
  keepQuantity: "1",
  minProfit: "0.01",
  inventoryDisposition: {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: "0.04",
    reason: "MIN_NOTIONAL",
    minimumQuantity: "0.01",
    minimumNotional: "5",
    evaluatedQuantity: "0.04",
    evaluatedPrice: "100",
    evaluatedNotional: "4",
  },
  expected: {
    completionAccepted: true,
    eligible: true,
    reason: null,
    pause: false,
    realizedNetProfit: "1",
    freeQuantity: "1.04",
    activeQuantity: "1.04",
    activeAfterCompletion: "0",
    freeAfterCompletion: "1.04",
    spentAfterCompletion: "0",
    buyCostAfterCompletion: "0",
    netSellProceedsAfterCompletion: "0",
    completionFactCount: 1,
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_NOTIONAL",
      minimumQuantity: "0.01",
      minimumNotional: "5",
      evaluatedQuantity: "0.04",
      evaluatedPrice: "100",
      evaluatedNotional: "4",
    },
  },
})

function createIneligibleCase({ inventoryDisposition, sellPrice = "1150", sellOrderStatus = "FILLED", sellOrderQuantity = "0.1" } = {}) {
  const buy = { quantity: "1.14", price: "100", quoteQuantity: "114" }
  const sell = { quantity: "0.1", price: sellPrice, quoteQuantity: multiplyQuote({ quantity: "0.1", price: sellPrice }) }
  return {
    buy,
    sell,
    keepQuantity: "1",
    minProfit: "0.01",
    sellOrderStatus,
    sellOrderQuantity,
    inventoryDisposition,
  }
}

function multiplyQuote({ quantity, price }) {
  const quantityParts = quantity.split(".")
  const priceParts = price.split(".")
  const scale = (quantityParts[1]?.length ?? 0) + (priceParts[1]?.length ?? 0)
  const integer = BigInt(quantity.replace(".", "")) * BigInt(price.replace(".", ""))
  const digits = integer.toString().padStart(scale + 1, "0")
  if (scale === 0) {
    return digits
  }
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/0+$/, "").replace(/\.$/, "")
}

const INELIGIBLE_CASES = Object.freeze({
  "sellable-residual": createIneligibleCase({}),
  "zero-notional": createIneligibleCase({
    inventoryDisposition: {
      status: "EXCHANGE_CONSTRAINED_DUST",
      quantity: "0.04",
      reason: "MIN_NOTIONAL",
      minimumQuantity: "0.01",
      minimumNotional: "5",
      evaluatedQuantity: "0.04",
      evaluatedPrice: "100",
      evaluatedNotional: "0",
    },
  }),
  "non-terminal-sell": createIneligibleCase({
    inventoryDisposition: MINIMUM_QUANTITY_CASE.inventoryDisposition,
    sellOrderStatus: "PARTIALLY_FILLED",
    sellOrderQuantity: "0.2",
  }),
  "below-minimum-profit": createIneligibleCase({
    inventoryDisposition: MINIMUM_QUANTITY_CASE.inventoryDisposition,
    sellPrice: "1000",
  }),
  "price-filter-blocked": createIneligibleCase({
    inventoryDisposition: {
      status: "PRICE_FILTER_BLOCKED",
      quantity: "0.04",
      reason: "MIN_PRICE",
    },
  }),
})

const EXPECTED_INELIGIBLE = Object.freeze({
  "sellable-residual": {
    completionAccepted: true, eligible: false, reason: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    pause: false, realizedNetProfit: "1", freeQuantity: "0", activeQuantity: "1.04",
    activeAfterCompletion: "1.04", freeAfterCompletion: "0", spentAfterCompletion: "114",
    buyCostAfterCompletion: "114", netSellProceedsAfterCompletion: "115", completionFactCount: 0,
    inventoryDisposition: null,
  },
  "zero-notional": {
    completionAccepted: true, eligible: false, reason: "INVALID_EXCHANGE_CONSTRAINED_DUST_EVIDENCE",
    pause: true, realizedNetProfit: "1", freeQuantity: "0", activeQuantity: "1.04",
    activeAfterCompletion: "1.04", freeAfterCompletion: "0", spentAfterCompletion: "114",
    buyCostAfterCompletion: "114", netSellProceedsAfterCompletion: "115", completionFactCount: 0,
    inventoryDisposition: null,
  },
  "non-terminal-sell": {
    completionAccepted: false, eligible: false, reason: "TERMINAL_SELL_REJECTED",
    pause: false, realizedNetProfit: "1", freeQuantity: "0", activeQuantity: "1.04",
    activeAfterCompletion: "1.04", freeAfterCompletion: "0", spentAfterCompletion: "114",
    buyCostAfterCompletion: "114", netSellProceedsAfterCompletion: "115", completionFactCount: 0,
    inventoryDisposition: null,
  },
  "below-minimum-profit": {
    completionAccepted: true, eligible: false, reason: "RECOVERY_SELL_FAILED_MIN_PROFIT",
    pause: true, realizedNetProfit: "-14", freeQuantity: "0", activeQuantity: "1.04",
    activeAfterCompletion: "1.04", freeAfterCompletion: "0", spentAfterCompletion: "114",
    buyCostAfterCompletion: "114", netSellProceedsAfterCompletion: "100", completionFactCount: 0,
    inventoryDisposition: null,
  },
  "price-filter-blocked": {
    completionAccepted: true, eligible: false, reason: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    pause: false, realizedNetProfit: "1", freeQuantity: "0", activeQuantity: "1.04",
    activeAfterCompletion: "1.04", freeAfterCompletion: "0", spentAfterCompletion: "114",
    buyCostAfterCompletion: "114", netSellProceedsAfterCompletion: "115", completionFactCount: 0,
    inventoryDisposition: null,
  },
})

const CASES_BY_SCENARIO = Object.freeze({
  "CON-RECOVERY-002": Object.freeze({
    "zro-quantity-step": ZRO_QUANTITY_STEP_CASE,
    "positive-sub-step": POSITIVE_SUB_STEP_CASE,
  }),
  "CON-RECOVERY-003": Object.freeze({
    "minimum-quantity": MINIMUM_QUANTITY_CASE,
    "minimum-notional": MINIMUM_NOTIONAL_CASE,
  }),
  "CON-RECOVERY-004": INELIGIBLE_CASES,
})

const SCENARIOS = new Map(
  getCgConservativeScenarioRegistration().scenarios.map((scenario) => [scenario.id, scenario]),
)

function assertNotAborted({ signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
}

function createFill({ tradeId, side, values }) {
  const commissions = values.commission
    ? [new Commission({
      amount: new Money({
        amount: values.commission.amount,
        asset: values.commission.asset === "base" ? BASE_ASSET : QUOTE_ASSET,
      }),
    })]
    : []
  return new Fill({
    tradeId,
    brokerOrderId: `scenario-${tradeId}-broker-order`,
    clientOrderId: `scenario-${tradeId}-client-order`,
    market: MARKET,
    side,
    price: new Money({ amount: values.price, asset: QUOTE_ASSET }),
    quantity: new Quantity({ amount: values.quantity, asset: BASE_ASSET }),
    quoteQuantity: new Money({ amount: values.quoteQuantity, asset: QUOTE_ASSET }),
    commissions,
    commissionStatus: "COMPLETE",
    executedAt: side === "BUY" ? 1 : 2,
  })
}

function createFilledSellOrder({ sell, sellFill, status = "FILLED", originalQuantity = sell.quantity } = {}) {
  return new CanonicalOrder({
    clientOrderId: sellFill.clientOrderId,
    brokerOrderId: sellFill.brokerOrderId,
    market: MARKET,
    side: "SELL",
    type: "LIMIT",
    limitPrice: new Money({ amount: sell.price, asset: QUOTE_ASSET }),
    originalQuantity: new Quantity({ amount: originalQuantity, asset: BASE_ASSET }),
    executedQuantity: new Quantity({ amount: sell.quantity, asset: BASE_ASSET }),
    status,
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
    ...(status === "FILLED" ? { completedAt: 2 } : {}),
  })
}

function createRunLocalOperationalStateStore() {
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

function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function createScenarioTrace({ scenario, caseId, caseData, actual, assertions }) {
  return [
    {
      id: "input-1",
      kind: "input",
      label: "Canonical recovery BUY and terminal SELL execution facts",
      inputs: {
        market: MARKET.symbol,
        buyFill: caseData.buy,
        sellFill: caseData.sell,
        inventoryDisposition: caseData.inventoryDisposition ?? null,
      },
      source: "run-local-canonical-fill-fixture",
    },
    {
      id: "accounting-1",
      kind: "application-workflow",
      label: "Apply canonical fills through the production Portfolio and RecoveryLedger accounting workflow",
      outputs: actual.accountingBeforeCompletion,
      source: "createPortfolioWorkflow.updateTradingAccounting",
    },
    {
      id: "completion-1",
      kind: "application-workflow",
      label: "Evaluate and commit recovery completion through the production Portfolio workflow",
      inputs: {
        sellOrderStatus: caseData.sellOrderStatus ?? "FILLED",
        keepQuantity: caseData.keepQuantity,
        minProfit: caseData.minProfit,
        inventoryDisposition: caseData.inventoryDisposition ?? null,
      },
      outputs: {
        completionAccepted: actual.completionAccepted,
        eligible: actual.eligible,
        reason: actual.reason,
        pause: actual.pause,
        freeQuantity: actual.freeQuantity,
      },
      source: "createPortfolioWorkflow.completeRecoveryCycle",
    },
    {
      id: "persistence-1",
      kind: "simulated-persistence",
      label: "Record the completed-cycle fact through the production recorder and a run-local simulation port",
      outputs: {
        completionFactCount: actual.completionFactCount,
        inventoryDisposition: actual.inventoryDisposition,
      },
      source: "recordRecoveryCycleCompleted",
    },
    {
      id: "assertions-1",
      kind: "assertion",
      label: `Verify ${scenario.name} — ${caseId}`,
      outputs: assertions,
    },
  ]
}

async function executeCase({ runId, scenario, caseId, caseData, signal }) {
  assertNotAborted({ signal })
  const operationalStateStore = createRunLocalOperationalStateStore()
  const workflow = createPortfolioWorkflow({
    evaluateStrategy: () => ({ actions: [] }),
    logger: {},
    onOperationalStateRecoveryCycleCompleted: ({ recoveryLedger, position, sellOrder, completion, minProfit }) =>
      recordRecoveryCycleCompleted({
        operationalStateStore,
        recoveryLedger,
        position,
        sellOrder,
        completion,
        minProfit,
      }),
  })

  const buyFill = createFill({
    tradeId: `${scenario.id}-${caseId}-buy`,
    side: "BUY",
    values: caseData.buy,
  })
  const sellFill = createFill({
    tradeId: `${scenario.id}-${caseId}-sell`,
    side: "SELL",
    values: caseData.sell,
  })
  const buyAccounting = await workflow.updateTradingAccounting({ fill: buyFill })
  assertNotAborted({ signal })
  if (buyAccounting.ok !== true) {
    throw buyAccounting.errors?.[0] ?? new Error("Production BUY accounting workflow rejected the canonical scenario fill")
  }
  const sellAccounting = await workflow.updateTradingAccounting({ fill: sellFill })
  assertNotAborted({ signal })
  if (sellAccounting.ok !== true) {
    throw sellAccounting.errors?.[0] ?? new Error("Production SELL accounting workflow rejected the canonical scenario fill")
  }

  const positionBeforeCompletion = workflow.getPortfolio().getPosition({ marketId: MARKET.id })
  const ledgerBeforeCompletion = workflow.getRecoveryLedger({ marketId: MARKET.id })
  const accountingBeforeCompletion = {
    activeQuantity: positionBeforeCompletion.baseQuantity.amount,
    spent: positionBeforeCompletion.spent.amount,
    buyCost: ledgerBeforeCompletion.buyCost,
    netSellProceeds: ledgerBeforeCompletion.netSellProceeds,
    realizedNetProfit: ledgerBeforeCompletion.realizedNetProfit,
  }
  const sellOrder = createFilledSellOrder({
    sell: caseData.sell,
    sellFill,
    status: caseData.sellOrderStatus ?? "FILLED",
    originalQuantity: caseData.sellOrderQuantity ?? caseData.sell.quantity,
  })
  const completionResult = await workflow.completeRecoveryCycle({
    marketId: MARKET.id,
    keepQuantity: caseData.keepQuantity,
    minProfit: caseData.minProfit,
    sellOrder,
    inventoryDisposition: caseData.inventoryDisposition,
  })
  assertNotAborted({ signal })

  const completion = completionResult.ok === true ? completionResult.data : null
  const positionAfterCompletion = workflow.getPortfolio().getPosition({ marketId: MARKET.id })
  const ledgerAfterCompletion = workflow.getRecoveryLedger({ marketId: MARKET.id })
  const actual = {
    completionAccepted: completionResult.ok === true,
    eligible: completion?.eligible ?? false,
    reason: completion?.reason ?? (completionResult.ok ? null : "TERMINAL_SELL_REJECTED"),
    pause: completion?.pause ?? false,
    realizedNetProfit: completion?.realizedNetProfit ?? ledgerBeforeCompletion.realizedNetProfit,
    freeQuantity: completion?.freeQuantity ?? "0",
    activeQuantity: accountingBeforeCompletion.activeQuantity,
    activeAfterCompletion: positionAfterCompletion.baseQuantity.amount,
    freeAfterCompletion: positionAfterCompletion.freeBaseQuantity.amount,
    spentAfterCompletion: positionAfterCompletion.spent.amount,
    buyCostAfterCompletion: ledgerAfterCompletion.buyCost,
    netSellProceedsAfterCompletion: ledgerAfterCompletion.netSellProceeds,
    completionFactCount: operationalStateStore.records.length,
    inventoryDisposition: operationalStateStore.records[0]?.data.inventoryDisposition ?? null,
    accountingBeforeCompletion,
  }
  const expected = caseData.expected ?? EXPECTED_INELIGIBLE[caseId]
  const assertions = Object.freeze(Object.entries(expected).map(([key, expectedValue]) =>
    createAssertion({
      name: `production application workflow preserves ${key} for ${scenario.id}/${caseId}`,
      actual: actual[key],
      expected: expectedValue,
    })))
  return Object.freeze({
    runId,
    strategyId: STRATEGY_ID,
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    input: Object.freeze({ caseId }),
    output: Object.freeze(actual),
    expected: Object.freeze(expected),
    assertions,
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze(createScenarioTrace({
      scenario,
      caseId,
      caseData,
      actual,
      assertions,
    }).map((step) => Object.freeze(step))),
    diagnostics: Object.freeze(completionResult.ok ? [] : (completionResult.errors ?? []).map((error) => error.message)),
    source: "production-application-workflow",
  })
}

export async function executeConservativeScenario({
  runId,
  scenarioId,
  input,
  signal,
} = {}) {
  assertNotAborted({ signal })
  const scenario = SCENARIOS.get(scenarioId)
  if (!scenario || scenario.executable !== true || !scenario.inputSchema) {
    throw new Error(`Conservative scenario "${scenarioId}" is not executable in the current isolated adapter`)
  }
  const effectiveInput = {
    ...scenario.input,
    ...(input ?? {}),
  }
  const validation = validateScenarioInput({
    schema: scenario.inputSchema,
    input: effectiveInput,
  })
  if (!validation.valid) {
    throw new TypeError(validation.errors.join("; "))
  }
  const caseId = validation.value?.caseId ?? effectiveInput.caseId
  const caseData = CASES_BY_SCENARIO[scenarioId]?.[caseId]
  if (!caseData) {
    throw new TypeError(`Conservative scenario "${scenarioId}" does not define case "${caseId}"`)
  }
  return executeCase({
    runId,
    scenario,
    caseId,
    caseData,
    signal,
  })
}
