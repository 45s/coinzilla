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
import { toResult } from "@coinzilla/utils"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../../src/domain/orders/order-registry.js"
import { createOrderOwnership } from "../../../../src/domain/orders/order-ownership.js"
import { StrategyId } from "../../../../src/domain/strategies/strategy-ids.js"
import { createRecoverySellerAccountingWorkflow } from "../../../../src/use-cases/create-recovery-seller-accounting-workflow.js"
import { recordOrderSubmissionIntent } from "../../../../src/use-cases/record-order-submission-intent.js"
import { recordOrderSubmissionOutcome } from "../../../../src/use-cases/record-order-submission-outcome.js"

const POSITION_ID = "rs-position-linea-1"
const CYCLE_ID = "rs-cycle-linea-1"
const CLIENT_ORDER_ID = "rs-linea-scenario-buy-743878"
const BROKER_ORDER_ID = "743878"
const PROVIDER_IDENTITY = Object.freeze({
  providerInstanceId: "rs-scenario-success",
  providerType: "binance",
  accountId: "offline-rs-account",
})

const EXPECTED_SUCCESS = Object.freeze({
  durableIntentCount: 1,
  durableAcknowledgementCount: 1,
  durableFillCount: 1,
  fillAppendBeforePortfolioCommit: true,
  applied: true,
  duplicateApplied: false,
  conflictingDeliveryRejected: true,
  portfolioUnchangedAfterConflict: true,
  netBase: "6993",
  spentQuote: "11.494",
  commissionAmount: "7",
  commissionAsset: "LINEA",
  strategyId: "RS_recoverySeller",
  positionId: POSITION_ID,
  cycleId: CYCLE_ID,
})

const EXPECTED_FAILURE = Object.freeze({
  durableFillCount: 0,
  applied: false,
  positionExists: false,
  portfolioUnchanged: true,
})

function createMarket() {
  const baseAsset = new Asset({
    id: "asset:LINEA",
    code: "LINEA",
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT",
  })
  return new Market({
    venue: "binance",
    symbol: "LINEAUSDT",
    baseAsset,
    quoteAsset,
  })
}

function createInMemoryStore({ workflowRef, persistenceFailure }) {
  const records = []
  let positionAtFillAppend
  return {
    records,
    positionAtFillAppend: () => positionAtFillAppend,
    async append({ factType, data }) {
      if (factType === "EXECUTION_FILL_APPLIED") {
        positionAtFillAppend = workflowRef.workflow?.getPortfolio().getPosition({
          positionId: POSITION_ID,
        })
        if (persistenceFailure) {
          return toResult({
            error: new Error("scenario execution-fill durable append failed"),
          })
        }
      }
      const record = Object.freeze({
        factType,
        data,
        sequence: records.length + 1,
      })
      records.push(record)
      return toResult({
        data: {
          durable: true,
          record,
        },
      })
    },
    async readAll() {
      return toResult({
        data: {
          records: [...records],
        },
      })
    },
  }
}

function createOrders({ market }) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.RECOVERY_SELLER,
      positionId: POSITION_ID,
      purpose: "RECOVERY_BUY",
      cycleId: CYCLE_ID,
    },
    clientOrderId: CLIENT_ORDER_ID,
  })
  const limitPrice = new Money({
    amount: "0.001642",
    asset: market.quoteAsset,
  })
  const originalQuantity = new Quantity({
    amount: "7000",
    asset: market.baseAsset,
  })
  const pendingOrder = new CanonicalOrder({
    clientOrderId: CLIENT_ORDER_ID,
    ...PROVIDER_IDENTITY,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice,
    originalQuantity,
    executedQuantity: new Quantity({
      amount: "0",
      asset: market.baseAsset,
    }),
    status: "PENDING",
    createdAt: 1795866524000,
    updatedAt: 1795866524000,
  })
  const acknowledgedOrder = new CanonicalOrder({
    clientOrderId: CLIENT_ORDER_ID,
    brokerOrderId: BROKER_ORDER_ID,
    ...PROVIDER_IDENTITY,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice,
    originalQuantity,
    executedQuantity: new Quantity({
      amount: "0",
      asset: market.baseAsset,
    }),
    status: "OPEN",
    createdAt: 1795866524000,
    acknowledgedAt: 1795866524100,
    updatedAt: 1795866524100,
  })
  return {
    ownership,
    pendingOrder,
    acknowledgedOrder,
    limitPrice,
    originalQuantity,
  }
}

function createCanonicalBuyFill({ market, orders }) {
  return new Fill({
    tradeId: "1773",
    brokerOrderId: BROKER_ORDER_ID,
    clientOrderId: CLIENT_ORDER_ID,
    ...PROVIDER_IDENTITY,
    market,
    side: "BUY",
    price: orders.limitPrice,
    quantity: orders.originalQuantity,
    quoteQuantity: new Money({
      amount: "11.494",
      asset: market.quoteAsset,
    }),
    liquidityRole: "TAKER",
    executedAt: Date.parse("2026-11-28T11:48:44.282Z"),
    commissions: [new Commission({
      amount: new Money({
        amount: "7",
        asset: market.baseAsset,
      }),
    })],
    commissionStatus: "COMPLETE",
  })
}

function createConflictingFill({ fill, market }) {
  return new Fill({
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: fill.clientOrderId,
    providerInstanceId: fill.providerInstanceId,
    providerType: fill.providerType,
    accountId: fill.accountId,
    market,
    side: "BUY",
    price: fill.price,
    quantity: new Quantity({
      amount: "6999",
      asset: market.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "11.492358",
      asset: market.quoteAsset,
    }),
    liquidityRole: fill.liquidityRole,
    executedAt: fill.executedAt,
    commissions: fill.commissions,
    commissionStatus: "COMPLETE",
  })
}

async function createProductionBuyFillFixture({ persistenceFailure = false } = {}) {
  const market = createMarket()
  const workflowRef = { workflow: null }
  const store = createInMemoryStore({
    workflowRef,
    persistenceFailure,
  })
  const workflow = createRecoverySellerAccountingWorkflow({
    initialPortfolio: new Portfolio({ positions: [] }),
    initialOrderRegistry: new OrderRegistry(),
    onOperationalStateExecutionFill: (fact) => store.append({
      factType: "EXECUTION_FILL_APPLIED",
      data: fact,
    }),
  })
  workflowRef.workflow = workflow
  const orders = createOrders({ market })
  const intent = await recordOrderSubmissionIntent({
    operationalStateStore: store,
    order: orders.pendingOrder,
    purpose: "RECOVERY_BUY",
    ownership: orders.ownership,
  })
  if (!intent.ok) {
    throw intent.errors?.[0] ?? new Error("BUY intent persistence failed")
  }
  const acknowledgement = await recordOrderSubmissionOutcome({
    operationalStateStore: store,
    order: orders.acknowledgedOrder,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_BUY",
    ownership: orders.ownership,
  })
  if (!acknowledgement.ok) {
    throw acknowledgement.errors?.[0] ?? new Error("BUY acknowledgement persistence failed")
  }
  const callbacks = workflow.getExecutionCallbacks()
  callbacks.onPendingOrder({
    order: orders.pendingOrder,
    ownership: orders.ownership,
  })
  callbacks.onAcknowledgedOrder({
    order: orders.acknowledgedOrder,
  })
  return {
    market,
    orders,
    store,
    workflow,
    fill: createCanonicalBuyFill({
      market,
      orders,
    }),
  }
}

function assertInputMatchesFixture({ input, fixture }) {
  const expected = {
    market: fixture.market.symbol,
    grossBase: fixture.fill.quantity.amount,
    baseCommission: fixture.fill.commissions[0].amount.amount,
    netBase: "6993",
    actualQuoteCost: fixture.fill.quoteQuantity.amount,
    strategyId: StrategyId.RECOVERY_SELLER,
    positionId: POSITION_ID,
    cycleId: CYCLE_ID,
  }
  for (const [key, value] of Object.entries(expected)) {
    if (input[key] !== value) {
      throw new Error(`BUY scenario input ${key} does not match its canonical Fill fixture`)
    }
  }
}

async function executeSuccessfulBuyFill({ input }) {
  const fixture = await createProductionBuyFillFixture()
  assertInputMatchesFixture({
    input,
    fixture,
  })
  const first = await fixture.workflow.applyBuyFill({
    fill: fixture.fill,
  })
  const duplicate = await fixture.workflow.applyBuyFill({
    fill: fixture.fill,
  })
  const portfolioBeforeConflict = fixture.workflow.getPortfolio()
  const conflict = await fixture.workflow.applyBuyFill({
    fill: createConflictingFill({
      fill: fixture.fill,
      market: fixture.market,
    }),
  })
  const position = fixture.workflow.getPortfolio().getPosition({
    positionId: POSITION_ID,
  })
  const readback = await fixture.store.readAll()
  const { records } = readback.data
  const intents = records.filter(({ factType }) => factType === "ORDER_SUBMISSION_INTENT")
  const acknowledgements = records.filter(({ factType }) =>
    factType === "ORDER_SUBMISSION_OUTCOME")
  const fills = records.filter(({ factType }) => factType === "EXECUTION_FILL_APPLIED")
  const [fillFact] = fills
  return {
    durableIntentCount: intents.length,
    durableAcknowledgementCount: acknowledgements.length,
    durableFillCount: fills.length,
    fillAppendBeforePortfolioCommit:
      fixture.store.positionAtFillAppend() === undefined,
    applied: first.ok && first.data.applied,
    duplicateApplied: duplicate.ok && duplicate.data.applied,
    conflictingDeliveryRejected: !conflict.ok,
    portfolioUnchangedAfterConflict:
      fixture.workflow.getPortfolio() === portfolioBeforeConflict,
    netBase: position.baseQuantity.amount,
    spentQuote: position.spent.amount,
    commissionAmount: fillFact.data.commissions[0].amount,
    commissionAsset: fillFact.data.commissions[0].assetCode,
    strategyId: intents[0].data.strategyId,
    positionId: intents[0].data.positionId,
    cycleId: intents[0].data.cycleId,
  }
}

async function executeFailedBuyFill({ input }) {
  const fixture = await createProductionBuyFillFixture({
    persistenceFailure: true,
  })
  assertInputMatchesFixture({
    input,
    fixture,
  })
  const initialPortfolio = fixture.workflow.getPortfolio()
  const result = await fixture.workflow.applyBuyFill({
    fill: fixture.fill,
  })
  const readback = await fixture.store.readAll()
  const fills = readback.data.records.filter(({ factType }) =>
    factType === "EXECUTION_FILL_APPLIED")
  return {
    durableFillCount: fills.length,
    applied: result.ok && result.data.applied,
    positionExists: Boolean(fixture.workflow.getPortfolio().getPosition({
      positionId: POSITION_ID,
    })),
    portfolioUnchanged: fixture.workflow.getPortfolio() === initialPortfolio,
  }
}

function resolveProductionBuyFillInput({ definition, input }) {
  return {
    ...definition.given.input,
    ...(input ?? {}),
  }
}

export async function executeProductionBuyFillScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const scenarioInput = resolveProductionBuyFillInput({ definition, input })
  const actual = scenarioInput.persistenceFailure === true
    ? await executeFailedBuyFill({ input: scenarioInput })
    : await executeSuccessfulBuyFill({ input: scenarioInput })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const expected = scenarioInput.persistenceFailure === true
    ? EXPECTED_FAILURE
    : EXPECTED_SUCCESS
  const assertions = Object.entries(expected).map(([name, value]) =>
    Object.freeze({
      name,
      passed: isDeepStrictEqual(actual[name], value),
      actual: actual[name],
      expected: value,
    }))
  return Object.freeze({
    runId,
    strategyId: "RS",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input: scenarioInput,
    output: actual,
    expected,
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze([
      Object.freeze({
        id: "submission-intent",
        kind: "production-application",
        label: "Persist the canonical RS BUY submission intent",
        source: "recordOrderSubmissionIntent",
      }),
      Object.freeze({
        id: "submission-acknowledgement",
        kind: "production-application",
        label: "Persist the canonical broker acknowledgement",
        source: "recordOrderSubmissionOutcome",
      }),
      Object.freeze({
        id: "buy-fill",
        kind: "production-application",
        label: "Apply the canonical BUY Fill only after the durable append succeeds",
        source: "createRecoverySellerAccountingWorkflow.applyBuyFill",
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-application-workflow",
  })
}
