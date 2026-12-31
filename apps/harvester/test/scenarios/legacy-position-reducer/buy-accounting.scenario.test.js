import nodeTest from "node:test"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../src/shared/domain/strategy-ids.js"
import { evaluateLegacyPositionReducerBuyDecision } from "../../../src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js"
import { createLegacyPositionReducerCycleState } from "../../../src/strategies/legacy-position-reducer/domain/cycle-state.js"
import { createLegacyPositionReducerStopState } from "../../../src/strategies/legacy-position-reducer/domain/stop-decision.js"
import { Portfolio } from "../../../src/domain/portfolio/portfolio.js"
import { createOrderOwnership } from "../../../src/domain/orders/order-ownership.js"
import { OrderRegistry } from "../../../src/domain/orders/order-registry.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../../../src/strategies/legacy-position-reducer/domain/legacy-position.js"
import { allocateOrderCommitments } from "../../../src/domain/orders/allocate-order-commitments.js"
import { createLegacyPositionReducerActionAuthorizer } from "../../../src/strategies/legacy-position-reducer/use-cases/create-action-authorizer.js"
import { createLegacyPositionReducerOrderSubmitter } from "../../../src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js"
import { makeOrderEventWorkflow } from "../../../src/use-cases/order-event-workflow.js"
import { createLegacyPositionReducerStopWorkflow } from "../../../src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js"
import { createLegacyPositionReducerOrderEventAdapter, handleLegacyPositionReducerOrderStatus } from "../../../src/strategies/legacy-position-reducer/index.js"
import { runRecoverySellerApplicationScenario } from "./runners/run-application-scenario.js"
import { runRecoverySellerDomainScenario } from "./runners/run-domain-scenario.js"
import { recoverySellerBuyAccountingScenarios } from "./registry/index.js"

const isDirectTestExecution = process.env.NODE_TEST_CONTEXT !== undefined &&
  resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)
const test = (...args) => {
  if (isDirectTestExecution) {
    nodeTest(...args)
  }
}




const baseAsset = new Asset({
  id: "binance:ZRO",
  code: "ZRO",
})
const quoteAsset = new Asset({
  id: "binance:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset,
  quoteAsset,
})
const alternateQuoteAsset = new Asset({
  id: "binance:FDUSD",
  code: "FDUSD",
})
const alternateMarket = new Market({
  venue: "binance",
  symbol: "ZROFDUSD",
  baseAsset,
  quoteAsset: alternateQuoteAsset,
})

const buyPolicyMarketMetadata = {
  market: {
    id: "binance:ZROUSDT",
    symbol: "ZROUSDT",
  },
  orderType: "LIMIT_MAKER",
  tradingRules: {
    constraints: [
      ["PRICE_INCREMENT", "0.001"],
      ["QUANTITY_INCREMENT", "0.01"],
      ["MIN_QUANTITY", "0.01"],
      ["MIN_NOTIONAL", "5"],
      ["MAX_QUANTITY", "100"],
      ["MAX_NOTIONAL", "1000"],
      ["MIN_PRICE", "0.001"],
      ["MAX_PRICE", "100"],
    ].map(([type, amount]) => ({
      type,
      status: "SUPPORTED",
      value: { amount },
    })),
  },
}


function createBuyPolicyOverrides({ overrides, defaultPairConfig }) {
  const hasOverride = (key) => Object.hasOwn(overrides, key)
  const pairConfigOverrides = overrides.pairConfig ?? {}
  return {
    marketPrice: hasOverride("marketPrice") ? overrides.marketPrice : {
      symbol: "ZROUSDT",
      price: "2",
    },
    marketMetadata: hasOverride("marketMetadata") ? overrides.marketMetadata : buyPolicyMarketMetadata,
    strategyStopped: hasOverride("strategyStopped") ? overrides.strategyStopped : false,
    marketPaused: hasOverride("marketPaused") ? overrides.marketPaused : false,
    reconciliationComplete: hasOverride("reconciliationComplete") ? overrides.reconciliationComplete : true,
    pairConfig: hasOverride("pairConfig") && (overrides.pairConfig === null || overrides.pairConfig === undefined)
      ? overrides.pairConfig
      : {
        ...defaultPairConfig,
        ...pairConfigOverrides,
        fees: {
          ...defaultPairConfig.fees,
          ...pairConfigOverrides.fees,
        },
      },
  }
}

function evaluateBuyPolicyCase({ overrides = {} }) {
  const defaultPairConfig = {
    orderQuantity: "5",
    priceStepPercent: "0.05",
    investmentLimit: "100",
    fees: {
      makerRate: "0",
      takerRate: "0.001",
    },
  }
  const result = evaluateLegacyPositionReducerBuyDecision({
    stopState: createLegacyPositionReducerStopState(),
    activeOrders: [],
    cycleState: createLegacyPositionReducerCycleState({
      cycleId: "rs-policy-cycle",
      positionId: "rs-policy-position",
    }),
    cumulativeNetSellProceeds: "0",
    pendingBuyCommitment: "0",
    ...overrides,
    ...createBuyPolicyOverrides({
      overrides,
      defaultPairConfig,
    }),
  })
  const { action } = result
  const { orderIdentity } = result.decision
  return {
    outcome: result.decision.outcome,
    reasonCode: result.decision.reasonCode ?? null,
    action: action ? {
      side: action.side,
      purpose: action.purpose,
      cycleId: action.cycleId,
      positionId: action.positionId,
      type: action.type,
      price: action.price,
      quantity: action.quantity,
      notional: action.notional,
      quoteFeeRate: action.quoteFeeRate,
      reason: action.reason,
    } : null,
    stopStatus: result.stopState.status,
    orderIdentity: orderIdentity ? {
      clientOrderId: orderIdentity.clientOrderId,
      brokerOrderId: orderIdentity.brokerOrderId ?? null,
    } : null,
  }
}

function evaluateBuyPolicyScenario({ input }) {
  return {
    cases: input.cases.map((scenarioCase) => ({
      id: scenarioCase.id,
      ...evaluateBuyPolicyCase({
        overrides: scenarioCase.overrides,
      }),
    })),
  }
}

const submitterMarketMetadata = {
  market,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
  tradingRules: new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.001",
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: quoteAsset,
        }),
      },
    ],
  }),
}

function createSubmitterSharedState() {
  return {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    updateQueue: Promise.resolve(),
  }
}

function createOperationalStateStore() {
  const records = []
  return {
    records,
    append: async (fact) => {
      records.push(fact)
      return {
        ok: true,
        data: {
          durable: true,
          record: fact,
        },
      }
    },
    readAll: async () => ({
      ok: true,
      data: {
        records: [...records],
      },
    }),
  }
}

function createBudgetAuthorizer({ activeOrders }) {
  let stopLatchCount = 0
  const ownershipByClientOrderId = new Map(activeOrders.map((order) => [
    order.clientOrderId,
    { strategyId: order.strategyId ?? StrategyId.COIN_GRABBER },
  ]))
  const state = {
    registry: {
      getActiveOrders: () => activeOrders,
      getOwnership: ({ clientOrderId }) => ownershipByClientOrderId.get(clientOrderId),
    },
  }
  const authorize = createLegacyPositionReducerActionAuthorizer({
    state,
    legacyPositionReducerPairs: {
      ZROUSDT: { investmentLimit: "100" },
    },
    legacyPositionReducerStopWorkflow: {
      latch: async () => {
        stopLatchCount += 1
        return {
          ok: true,
          data: { durable: true },
        }
      },
    },
    getPortfolio: () => ({
      positions: [],
      getPosition: () => undefined,
    }),
    getAccountSnapshot: () => ({
      balances: [],
      getFreeBalance: ({ assetId }) => ({
        amount: assetId === "USDT" ? "100" : "0",
      }),
      getPortfolioBaseQuantityBaseline: () => "0",
      getAdditionalTrackedBaseQuantityBaseline: () => "0",
      getQuoteCashFlowBaseline: () => "0",
      getCommittedQuoteBalanceBaseline: () => "0",
      getCommittedBaseBalanceBaseline: () => "0",
    }),
    getAdditionalTrackedBaseQuantity: () => [],
    getAdditionalTrackedQuoteCashFlow: () => [],
    allocateOrderCommitments,
  })
  return {
    authorize,
    getStopLatchCount: () => stopLatchCount,
  }
}

function createRSBudgetPolicyOverrides() {
  return {
    pairConfig: {
      orderQuantity: "5",
      priceStepPercent: "0.05",
      investmentLimit: "19.994",
      fees: {
        makerRate: "0",
        takerRate: "0.001",
      },
    },
    recoveryPosition: {
      positionId: "rs-policy-position",
      quantity: "5",
      spent: "10",
    },
    lastBuyPrice: "2",
  }
}

function createCGBudgetCommitment() {
  return {
    clientOrderId: "cg-same-market-buy",
    strategyId: StrategyId.COIN_GRABBER,
    market: {
      id: "ZROUSDT",
      symbol: "ZROUSDT",
      baseAsset: { id: "ZRO" },
      quoteAsset: { id: "USDT" },
    },
    side: "BUY",
    remainingQuantity: { amount: "9.1" },
    limitPrice: { amount: "10" },
  }
}

function createRSBudgetAuthorizationRequest() {
  return {
    action: {
      side: "BUY",
      quantity: "1",
      price: "10",
      positionId: "rs-position-1",
    },
    snapshot: {
      planInput: {
        recoveryQuantity: "0",
        verifiedUnreservedLegacyQuantity: "0",
        recoveryCostBasis: "0",
      },
      cumulativeNetSellProceeds: "0",
    },
    input: {
      symbol: "ZROUSDT",
      marketMetadata: {
        market: {
          id: "ZROUSDT",
          baseAsset: { id: "ZRO" },
          quoteAsset: { id: "USDT" },
        },
      },
    },
  }
}

async function runBuyBudgetIsolationScenario({ input }) {
  const rsBudget = evaluateBuyPolicyCase({
    overrides: createRSBudgetPolicyOverrides(),
  })
  const runtime = createBudgetAuthorizer({
    activeOrders: [createCGBudgetCommitment()],
  })
  const allocation = await runtime.authorize(createRSBudgetAuthorizationRequest())
  return {
    otherStrategyInvestment: input.otherStrategyInvestment,
    rsPairBudgetOutcome: rsBudget.outcome,
    rsPairBudgetReason: rsBudget.reasonCode,
    sharedAccountAllocation: {
      ok: allocation.ok,
      allowed: allocation.data?.allowed ?? false,
      skipped: allocation.data?.skipped ?? false,
      reason: allocation.data?.reason ?? null,
    },
    stopLatchCount: runtime.getStopLatchCount(),
  }
}

function createUnknownBuySubmitterCallbacks({ stopResult, durableFacts, unresolved }) {
  return {
    onDurableSubmissionIntent: async (fact) => {
      durableFacts.push(fact)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onDurableSubmissionOutcome: async (fact) => {
      durableFacts.push(fact)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onUnresolvedSubmission: async ({ order, outcome }) => {
      unresolved.push({
        order,
        outcome,
      })
      return stopResult.data.latch({
        explanation: `RS BUY submission is unresolved: ${outcome}`,
        orderIdentity: {
          clientOrderId: order.clientOrderId,
        },
      })
    },
    onOrderValidationFailure: async ({ order, error }) => stopResult.data.latch({
      explanation: `RS BUY order validation failed: ${error?.message ?? "unknown validation failure"}`,
      orderIdentity: {
        clientOrderId: order.clientOrderId,
      },
    }),
  }
}

async function createUnknownBuySubmitterContext() {
  const sharedState = createSubmitterSharedState()
  const workflow = createLegacyPositionReducerAccountingWorkflow({ sharedState })
  const operationalStateStore = createOperationalStateStore()
  const stopResult = await createLegacyPositionReducerStopWorkflow({ operationalStateStore })
  const durableFacts = []
  const unresolved = []
  let brokerCallCount = 0
  const submit = createLegacyPositionReducerOrderSubmitter({
    canSubmit: () => ({ allowed: true }),
    broker: {
      providerInstanceId: "binance-testnet-primary",
      providerType: "binance",
      accountId: "harvester-testnet",
      placeOrder: async () => {
        brokerCallCount += 1
        throw new Error("broker acknowledgement timed out")
      },
    },
    legacyPositionReducerAccountingWorkflow: workflow,
    ...createUnknownBuySubmitterCallbacks({
      stopResult,
      durableFacts,
      unresolved,
    }),
  })
  return {
    workflow,
    stopResult,
    submit,
    durableFacts,
    unresolved,
    getBrokerCallCount: () => brokerCallCount,
  }
}
async function runUnknownBuySubmissionScenario() {
  const runtime = await createUnknownBuySubmitterContext()
  const result = await runtime.submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "BUY_TRANCHE_ELIGIBLE",
    },
    action: {
      side: "BUY",
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-1",
      positionId: "rs-position-1",
      type: "LIMIT_MAKER",
      price: "1.999",
      quantity: "5",
    },
    marketMetadata: submitterMarketMetadata,
  })
  const [activeOrder] = runtime.workflow.getActiveOrders()
  return {
    brokerCallCount: runtime.getBrokerCallCount(),
    resultOk: result.ok,
    unresolvedCount: runtime.unresolved.length,
    durableFactCount: runtime.durableFacts.length,
    activeOrderStatus: activeOrder?.status ?? null,
    stopStatus: runtime.stopResult.data.getStopState().status,
  }
}

function createCommissions({ fillInput }) {
  const commissions = []
  const baseAmounts = fillInput.baseCommissions ?? [fillInput.baseCommission].filter(Boolean)
  const quoteAmounts = fillInput.quoteCommissions ?? [fillInput.quoteCommission].filter(Boolean)
  for (const amount of baseAmounts) {
    commissions.push(new Commission({
      amount: new Money({
        amount,
        asset: baseAsset,
      }),
    }))
  }
  for (const amount of quoteAmounts) {
    commissions.push(new Commission({
      amount: new Money({
        amount,
        asset: quoteAsset,
      }),
    }))
  }
  if (fillInput.thirdAssetCommission) {
    const feeAsset = new Asset({
      id: "binance:BNB",
      code: "BNB",
    })
    commissions.push(new Commission({
      amount: new Money({
        amount: fillInput.thirdAssetCommission,
        asset: feeAsset,
      }),
      ...(fillInput.thirdAssetQuoteValue === undefined ? {} : {
        quoteValue: new Money({
          amount: fillInput.thirdAssetQuoteValue,
          asset: quoteAsset,
        }),
      }),
    }))
  }
  return commissions
}

function createExistingCGPositionPortfolio() {
  const existingCGBuyFill = new Fill({
    tradeId: "existing-cg-position-fill",
    brokerOrderId: "existing-cg-broker-order",
    clientOrderId: "existing-cg-client-order",
    market,
    side: "BUY",
    price: new Money({
      amount: "2",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "3",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "6",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  return new Portfolio().applyFill({
    fill: existingCGBuyFill,
    positionId: "existing-cg-position",
    strategyId: StrategyId.COIN_GRABBER,
  }).portfolio
}

function createScenarioInitialPortfolio({ input, order }) {
  let portfolio = input.initialCGPosition === true
    ? createExistingCGPositionPortfolio()
    : new Portfolio()
  if (input.seedFillInput) {
    const seedFill = createScenarioFill({
      fillInput: input.seedFillInput,
      order,
    })
    const { portfolio: seededPortfolio } = portfolio.applyFill({
      fill: seedFill,
      positionId: input.seedPositionId ?? "existing-foreign-position",
      strategyId: input.seedStrategyId ?? StrategyId.LEGACY_POSITION_REDUCER,
    })
    portfolio = seededPortfolio
  }
  return portfolio
}

function createScenarioLegacyPositions({ input }) {
  if (input.includeLegacyBasis !== true) {
    return []
  }
  return [{
    market,
    position: createLegacyPosition({
      invested: input.legacyInvested ?? "50",
      quantity: input.legacyQuantity ?? "10",
    }),
    accounting: createLegacyPositionAccounting(),
  }]
}

function createScenarioOrder({ input }) {
  return new CanonicalOrder({
    clientOrderId: "rs-buy-scenario-order",
    brokerOrderId: "broker-rs-buy-scenario",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: input.limitPrice ?? "20",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: input.originalQuantity ?? "5.01",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 100,
    acknowledgedAt: 101,
    updatedAt: 101,
  })
}

function createScenarioOwnerships({ input, positionId, cycleId }) {
  if (input.owned === false) {
    return []
  }
  return [createOrderOwnership({
    ownership: {
      strategyId: input.strategyId ?? StrategyId.LEGACY_POSITION_REDUCER,
      positionId,
      purpose: "RECOVERY_BUY",
      cycleId,
    },
    clientOrderId: "rs-buy-scenario-order",
    brokerOrderId: "broker-rs-buy-scenario",
  })]
}

function createScenarioWorkflow({ input }) {
  const positionId = input.positionId ?? "rs-buy-scenario-position"
  const cycleId = input.cycleId ?? "rs-buy-scenario-cycle"
  const order = createScenarioOrder({ input })
  const initialPortfolio = createScenarioInitialPortfolio({
    input,
    order,
  })
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    initialPortfolio,
    initialOrderRegistry: new OrderRegistry({
      orders: [order],
      ownerships: createScenarioOwnerships({
        input,
        positionId,
        cycleId,
      }),
    }),
    initialLegacyPositions: createScenarioLegacyPositions({ input }),
  })
  return {
    workflow,
    order,
    positionId,
    cycleId,
    initialPortfolio,
  }
}

function createScenarioFill({ fillInput, order }) {
  const fillMarket = fillInput.marketSymbol === "ZROFDUSD" ? alternateMarket : order.market
  return new Fill({
    tradeId: fillInput.tradeId,
    brokerOrderId: fillInput.brokerOrderId ?? order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    market: fillMarket,
    side: fillInput.side ?? "BUY",
    price: new Money({
      amount: fillInput.price ?? "2",
      asset: fillMarket.quoteAsset,
    }),
    quantity: new Quantity({
      amount: fillInput.quantity,
      asset: fillMarket.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: fillInput.quoteQuantity,
      asset: fillMarket.quoteAsset,
    }),
    commissions: createCommissions({ fillInput }),
    commissionStatus: fillInput.commissionStatus ?? "COMPLETE",
  })
}

async function applyConflictingFillVariants({ workflow, firstFill, order, positionId }) {
  const variants = [
    {
      id: "changed-quantity",
      fillInput: {
        tradeId: firstFill.tradeId,
        price: "10",
        quantity: "1.5",
        quoteQuantity: "15",
      },
    },
    {
      id: "changed-price",
      fillInput: {
        tradeId: firstFill.tradeId,
        price: "5.01",
        quantity: "1",
        quoteQuantity: "5.01",
      },
    },
    {
      id: "changed-commission",
      fillInput: {
        tradeId: firstFill.tradeId,
        price: "10",
        quantity: "1",
        quoteQuantity: "10",
        baseCommission: "0.001",
      },
    },
  ]
  const cases = []
  for (const variant of variants) {
    const fill = createScenarioFill({
      fillInput: variant.fillInput,
      order,
    })
    const result = await workflow.applyBuyFill({ fill })
    const portfolio = workflow.getPortfolio()
    const position = portfolio.getPosition({ positionId })
    cases.push({
      id: variant.id,
      ok: result.ok,
      applied: result.data?.applied === true,
      appliedFillIds: portfolio.appliedFillIds.length,
      position: position
        ? {
            quantity: position.baseQuantity.amount,
            spent: position.spent.amount,
          }
        : null,
    })
  }
  return { cases }
}

async function applyScenarioFills({ workflow, fills }) {
  const results = []
  for (const fill of fills) {
    const result = await workflow.applyBuyFill({ fill })
    results.push({
      ok: result.ok,
      applied: result.data?.applied === true,
    })
  }
  return results
}

async function replayScenarioFill({ workflow, fills, input }) {
  if (input.replayFirstFill !== true || !fills[0]) {
    return undefined
  }
  return workflow.applyBuyFill({ fill: fills[0] })
}

async function applyScenarioConflict({ workflow, fills, order, input, positionId }) {
  if (input.conflictFirstFill !== true) {
    return undefined
  }
  return applyConflictingFillVariants({
    workflow,
    firstFill: fills[0],
    order,
    positionId,
  })
}

async function runInitialBuyScenario({ input }) {
  const policy = evaluateBuyPolicyCase({
    overrides: input.policyOverrides,
  })
  const accounting = await runBuyScenario({ input })
  return {
    policy,
    accounting,
  }
}

async function runBuyFeeRecordScenario({ input }) {
  const zeroCommission = await runBuyScenario({
    input: input.zeroCommission,
  })
  const multipleFeeRecords = await runBuyScenario({
    input: input.multipleFeeRecords,
  })
  return {
    zeroCommission,
    multipleFeeRecords,
  }
}

function createScenarioFills({ input, order }) {
  return input.fills.map((fillInput) => createScenarioFill({
    fillInput,
    order,
  }))
}

function createBuyScenarioResult({
  workflow,
  positionId,
  cycleId,
  input,
  replay,
  conflict,
  results,
}) {
  const portfolio = workflow.getPortfolio()
  const position = portfolio.getPosition({ positionId })
  const legacyPosition = input.includeLegacyBasis === true
    ? workflow.getLegacyPosition({ marketId: market.id })
    : undefined
  return {
    appliedFillIds: portfolio.appliedFillIds.length,
    position: position
      ? {
          quantity: position.baseQuantity.amount,
          spent: position.spent.amount,
        }
      : null,
    executionQuantity: workflow.getBuyExecutionQuantity({ cycleId }) ?? null,
    executionVwap: workflow.getBuyExecutionVwap({ cycleId }) ?? null,
    ...(input.assertStrategyOwnership === true ? {
      positionStrategyId: position?.strategyId ?? null,
    } : {}),
    ...(input.includePositionOwnerships === true ? {
      positions: portfolio.positions.map((item) => ({
        positionId: item.positionId,
        strategyId: item.strategyId,
        quantity: item.baseQuantity.amount,
        spent: item.spent.amount,
      })).sort((...positions) => positions[0].positionId.localeCompare(positions[1].positionId)),
    } : {}),
    ...(legacyPosition ? {
      legacyPosition: {
        invested: legacyPosition.invested,
        originalQuantity: legacyPosition.originalQuantity,
        averageCost: legacyPosition.averageCost,
        remainingQuantity: legacyPosition.remainingQuantity,
      },
    } : {}),
    ...(replay ? {
      replay: {
        ok: replay.ok,
        applied: replay.data?.applied === true,
        duplicate: replay.data?.duplicate === true,
      },
    } : {}),
    ...(conflict ? { conflict } : {}),
    ...(results.some((result) => !result.ok) ? { results } : {}),
  }
}

async function runBuyScenario({ input }) {
  const { workflow, order, positionId, cycleId } = createScenarioWorkflow({ input })
  const fills = createScenarioFills({
    input,
    order,
  })
  const results = await applyScenarioFills({
    workflow,
    fills,
  })
  const replay = await replayScenarioFill({
    workflow,
    fills,
    input,
  })
  const conflict = await applyScenarioConflict({
    workflow,
    fills,
    order,
    input,
    positionId,
  })
  return createBuyScenarioResult({
    workflow,
    positionId,
    cycleId,
    input,
    replay,
    conflict,
    results,
  })
}

async function runBuyOwnershipRejectionScenario({ input }) {
  const cases = []
  for (const scenarioCase of input.cases) {
    const { workflow, order, initialPortfolio } = createScenarioWorkflow({
      input: scenarioCase,
    })
    const fill = createScenarioFill({
      fillInput: scenarioCase.fillInput,
      order,
    })
    const result = await workflow.applyBuyFill({ fill })
    const portfolio = workflow.getPortfolio()
    cases.push({
      id: scenarioCase.id,
      accepted: result.ok === true,
      appliedFillIdsBefore: initialPortfolio.appliedFillIds.length,
      appliedFillIdsAfter: portfolio.appliedFillIds.length,
      positionIdsBefore: initialPortfolio.positions.map((position) => position.positionId),
      positionIdsAfter: portfolio.positions.map((position) => position.positionId),
    })
  }
  return { cases }
}

function isInvalidCanonicalBuyFillRejected({ quantityAmount }) {
  try {
    new Fill({
      tradeId: "invalid-buy-fill",
      brokerOrderId: "broker-invalid-buy-fill",
      clientOrderId: "rs-buy-scenario-order",
      market,
      side: "BUY",
      price: new Money({
        amount: "10",
        asset: quoteAsset,
      }),
      quantity: new Quantity({
        amount: quantityAmount,
        asset: baseAsset,
      }),
      quoteQuantity: new Money({
        amount: "10",
        asset: quoteAsset,
      }),
      commissions: [],
      commissionStatus: "COMPLETE",
    })
    return false
  } catch {
    return true
  }
}

function isNegativeBuyCommissionRejected() {
  try {
    new Commission({
      amount: new Money({
        amount: "-0.001",
        asset: baseAsset,
      }),
    })
    return false
  } catch {
    return true
  }
}

function createInvalidBuyFillConstructionResults() {
  return {
    zeroQuantityRejected: isInvalidCanonicalBuyFillRejected({
      quantityAmount: "0",
    }),
    negativeQuantityRejected: isInvalidCanonicalBuyFillRejected({
      quantityAmount: "-1",
    }),
    negativeCommissionRejected: isNegativeBuyCommissionRejected(),
  }
}

async function applyExcessiveBaseCommissionFill() {
  const { workflow, order } = createScenarioWorkflow({
    input: {
      originalQuantity: "1",
    },
  })
  const fill = createScenarioFill({
    fillInput: {
      tradeId: "excessive-base-commission",
      price: "10",
      quantity: "1",
      quoteQuantity: "10",
      baseCommission: "1.001",
    },
    order,
  })
  const result = await workflow.applyBuyFill({ fill })
  return {
    rejected: result.ok !== true,
    appliedFillIds: workflow.getPortfolio().appliedFillIds.length,
    positionCount: workflow.getPortfolio().positions.length,
  }
}

async function runInvalidBuyFillScenario() {
  const construction = createInvalidBuyFillConstructionResults()
  const excessiveCommission = await applyExcessiveBaseCommissionFill()
  return {
    ...construction,
    excessiveBaseCommissionRejected: excessiveCommission.rejected,
    appliedFillIds: excessiveCommission.appliedFillIds,
    positionCount: excessiveCommission.positionCount,
  }
}

function createRSOrderEventRegistry() {
  const pendingOrder = new CanonicalOrder({
    clientOrderId: "rs-order-event-buy",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "20",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "PENDING",
    createdAt: 100,
    updatedAt: 100,
  })
  return OrderRegistry.empty().registerPending({
    order: pendingOrder,
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-event-position",
      purpose: "RECOVERY_BUY",
      cycleId: "rs-event-cycle",
    },
  }).registry
}

function createRSOrderEventState({ registry }) {
  return {
    registry,
    reconciledTerminalOrderClientIds: new Set(),
    unrequestedTerminalOrderClientIds: new Set(),
    completedOrderTransitions: new Set(),
    shutdownRecoveryReplanSymbols: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    replacementIntents: new Set(),
    deferredEvaluations: new Set(),
    trailingBuy: new Map(),
    buyReferenceOverrides: new Map(),
    lastBuyPrices: new Map(),
    buyExecutionTotals: new Map(),
    sellExecutionTotals: new Map(),
    processedFillsByOrder: new Map(),
  }
}

function createRSOrderEventWorkflowOptions({
  state,
  terminalFills,
  pauseCalls,
  onBrokerCall,
  onAccounting,
}) {
  return {
    state,
    broker: {
      getFills: async () => {
        onBrokerCall()
        return toResult({ data: terminalFills })
      },
    },
    eventPublisher: {
      publish: () => toResult({ data: { accepted: true } }),
    },
    updateTradingAccounting: async () => toResult({
      data: {
        applied: true,
      },
    }),
    strategyOrderEventAdapters: {
      [StrategyId.LEGACY_POSITION_REDUCER]: createLegacyPositionReducerOrderEventAdapter({
        updateLegacyPositionReducerAccounting: onAccounting,
      }),
    },
    updateLegacyPositionReducerAccounting: onAccounting,
    handleStrategyOrderStatus: handleLegacyPositionReducerOrderStatus,
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: () => {},
    pause: async (input) => pauseCalls.push(input),
    requireProviderProvenance: false,
    pairs: {
      [market.symbol]: {
        keepQuantity: "0",
        minProfit: "0.01",
        externalOrdersPolicy: "ignore",
      },
    },
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    resolveRecoveryManagedCancellation: () => false,
    cancelAndReconcileRecoverySells: async () => toResult({ data: {} }),
    evaluateLatestTransition: async () => toResult({ data: {} }),
    getReconciledBuyExecutionPrice: () => "10",
    isStopping: () => false,
    assertReconciledSellExecution: () => {},
    completeRecoveryCycle: async () => toResult({ data: {} }),
    publishRecoveryCycleNotCompleted: () => {},
  }
}

function createRSOrderEventHarness({ terminalFills = [] } = {}) {
  const state = createRSOrderEventState({
    registry: createRSOrderEventRegistry(),
  })
  const pauseCalls = []
  let accountingWorkflow
  let brokerCallCount = 0
  const workflow = makeOrderEventWorkflow(createRSOrderEventWorkflowOptions({
    state,
    terminalFills,
    pauseCalls,
    onBrokerCall: () => {
      brokerCallCount += 1
    },
    onAccounting: async ({ fill }) => {
      accountingWorkflow = createLegacyPositionReducerAccountingWorkflow({
        initialPortfolio: new Portfolio(),
        initialOrderRegistry: state.registry,
      })
      return accountingWorkflow.applyBuyFill({ fill })
    },
  }))
  return {
    state,
    workflow,
    pauseCalls,
    getAccountingWorkflow: () => accountingWorkflow,
    getBrokerCallCount: () => brokerCallCount,
  }
}

function createRSOrderEventOrder({ status, executedQuantity, updatedAt }) {
  return new CanonicalOrder({
    clientOrderId: "rs-order-event-buy",
    brokerOrderId: "broker-rs-order-event-buy",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "20",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: baseAsset,
    }),
    status,
    createdAt: 100,
    acknowledgedAt: 101,
    updatedAt,
    completedAt: status === "FILLED" ? updatedAt : undefined,
  })
}

function createRSOrderEventFill({ quantity, quoteQuantity }) {
  return new Fill({
    tradeId: "rs-order-event-buy-fill",
    brokerOrderId: "broker-rs-order-event-buy",
    clientOrderId: "rs-order-event-buy",
    market,
    side: "BUY",
    price: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createRSOrderEventEvents({ scenarioCase, fill }) {
  if (scenarioCase.id === "ack-before-fill") {
    return [
      {
        eventType: "executionReport",
        executionType: "NEW",
        executedOrder: createRSOrderEventOrder({
          status: "OPEN",
          executedQuantity: "0",
          updatedAt: 101,
        }),
      },
      {
        eventType: "executionReport",
        executionType: "TRADE",
        executedOrder: createRSOrderEventOrder({
          status: "PARTIALLY_FILLED",
          executedQuantity: scenarioCase.quantity,
          updatedAt: 102,
        }),
        fill,
      },
    ]
  }
  if (scenarioCase.id === "fill-before-ack") {
    return [{
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: createRSOrderEventOrder({
        status: "PARTIALLY_FILLED",
        executedQuantity: scenarioCase.quantity,
        updatedAt: 102,
      }),
      fill,
    }]
  }
  if (scenarioCase.id === "immediate-terminal-ack") {
    return [{
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: createRSOrderEventOrder({
        status: "FILLED",
        executedQuantity: scenarioCase.quantity,
        updatedAt: 102,
      }),
    }]
  }
  throw new Error(`Unsupported RS BUY event-order case: ${scenarioCase.id}`)
}

async function runRSOrderEventCase({ scenarioCase }) {
  const fill = createRSOrderEventFill(scenarioCase)
  const terminalFills = scenarioCase.id === "immediate-terminal-ack" ? [fill] : []
  const harness = createRSOrderEventHarness({ terminalFills })
  const events = createRSOrderEventEvents({
    scenarioCase,
    fill,
  })
  const results = []
  for (const event of events) {
    results.push(await harness.workflow.processUserDataEventTransition({ event }))
  }
  return createRSOrderEventResult({
    scenarioCase,
    harness,
    results,
  })
}

function createRSOrderEventResult({ scenarioCase, harness, results }) {
  const accounting = harness.getAccountingWorkflow()
  const portfolio = accounting?.getPortfolio()
  const position = portfolio?.getPosition({
    positionId: "rs-event-position",
  })
  const order = harness.state.registry.getOrder({
    clientOrderId: "rs-order-event-buy",
  })
  return {
    id: scenarioCase.id,
    resultOk: results.every((result) => result.ok === true),
    eventCount: results.length,
    orderStatus: order?.status ?? null,
    orderBrokerOrderId: order?.brokerOrderId ?? null,
    brokerCallCount: harness.getBrokerCallCount(),
    pauseCount: harness.pauseCalls.length,
    appliedFillIds: portfolio?.appliedFillIds.length ?? 0,
    position: position
      ? {
          quantity: position.baseQuantity.amount,
          spent: position.spent.amount,
        }
      : null,
    executionQuantity: accounting?.getBuyExecutionQuantity({
      cycleId: "rs-event-cycle",
    }) ?? null,
    executionVwap: accounting?.getBuyExecutionVwap({
      cycleId: "rs-event-cycle",
    }) ?? null,
  }
}

async function runBuyOrderEventOrderingScenario({ input }) {
  const cases = []
  for (const scenarioCase of input.cases) {
    cases.push(await runRSOrderEventCase({ scenarioCase }))
  }
  return { cases }
}

export const recoverySellerBuyApplicationHandlers = {
  "apply-recovery-buy-scenario": runBuyScenario,
  "apply-recovery-buy-fee-record-scenarios": runBuyFeeRecordScenario,
  "evaluate-initial-buy-and-accounting-scenario": runInitialBuyScenario,
  "reject-invalid-buy-fill-ownership": runBuyOwnershipRejectionScenario,
  "validate-rejected-buy-fill-values": runInvalidBuyFillScenario,
  "process-recovery-buy-order-event-orderings": runBuyOrderEventOrderingScenario,
  "submit-recovery-buy-with-unknown-outcome": runUnknownBuySubmissionScenario,
  "evaluate-recovery-buy-budget-isolation": runBuyBudgetIsolationScenario,
}
export const recoverySellerBuyDomainHandlers = {
  "evaluate-recovery-buy-policy-scenario": evaluateBuyPolicyScenario,
}

for (const scenario of recoverySellerBuyAccountingScenarios.filter((item) => item.status !== "BLOCKED")) {
  test(scenario.test.title, async () => {
    const result = scenario.layer === "DOMAIN"
      ? await runRecoverySellerDomainScenario({
          scenario,
          handlers: recoverySellerBuyDomainHandlers,
        })
      : await runRecoverySellerApplicationScenario({
          scenario,
          handlers: recoverySellerBuyApplicationHandlers,
        })
    assert.deepEqual(result.results[0], scenario.then,
      `${scenario.id} must match its independent BUY accounting oracle.`)
  })
}

export const legacyPositionReducerBuyApplicationHandlers = recoverySellerBuyApplicationHandlers
export const legacyPositionReducerBuyDomainHandlers = recoverySellerBuyDomainHandlers
