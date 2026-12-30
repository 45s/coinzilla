import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  Balance,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import {
  addDecimal,
  compareDecimal,
  multiplyDecimal,
  subtractDecimal,
  SystemCustomError,
  toResult,
} from "@coinzilla/utils"
import { normalizeFinancialConfiguration } from "../../../src/shared/domain/financial-configuration.js"
import { validateScenarioInput as validateInput } from "../../../src/application/scenario-runner/validate-scenario-input.js"
import { AccountSnapshot } from "../../../src/domain/account/account-snapshot.js"
import { allocateOrderCommitments } from "../../../src/domain/orders/allocate-order-commitments.js"
import { createOrderOwnership } from "../../../src/domain/orders/order-ownership.js"
import { OrderRegistry } from "../../../src/domain/orders/order-registry.js"
import { createMixedSellFillAllocation } from "../../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js"
import {
  createMixedSellFillReconciliation,
  stageMixedSellFillAllocation,
} from "../../../src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js"
import { Portfolio } from "../../../src/domain/portfolio/portfolio.js"
import { StrategyId } from "../../../src/shared/domain/strategy-ids.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../../src/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterOrderEventAdapters } from "../../../src/bootstrap/create-harvester-order-event-adapters.js"
import { TRADING_ENVIRONMENTS } from "../../../src/domain/trading-environment.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
} from "../../../src/strategies/legacy-position-reducer/domain/legacy-position.js"
import { createLegacyPositionReducerRuntimeDispatch } from "../../../src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js"
import { resolveHarvesterOptions } from "../../../src/bootstrap/config/resolve-harvester-options.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../../../src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js"
import { createLegacyPositionReducerActionAuthorizer } from "../../../src/strategies/legacy-position-reducer/use-cases/create-action-authorizer.js"
import { createLegacyPositionReducerOrderSubmitter } from "../../../src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js"
import { createLegacyPositionReducerStopWorkflow } from "../../../src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js"
import { latchLegacyPositionReducerSubmissionFailure } from "../../../src/strategies/legacy-position-reducer/use-cases/latch-submission-failure.js"
import { handleLegacyPositionReducerOrderStatus } from "../../../src/strategies/legacy-position-reducer/index.js"
import { makeOrderEventWorkflow } from "../../../src/use-cases/order-event-workflow.js"
import { recordOrderSubmissionIntent } from "../../../src/use-cases/record-order-submission-intent.js"
import { recordOrderSubmissionOutcome } from "../../../src/use-cases/record-order-submission-outcome.js"
import { legacyPositionReducerScenarioRegistry } from "./registry/index.js"

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()

const SCENARIO_CLIENT_ORDER_ID_FNV_OFFSET_BASIS = 2_166_136_261
const SCENARIO_CLIENT_ORDER_ID_FNV_PRIME = 16_777_619
const SCENARIO_CLIENT_ORDER_ID_PREFIX_LENGTH = 8
const SCENARIO_CLIENT_ORDER_ID_SEQUENCE_LENGTH = 24

function assertRuntimeScenarioConfig({ input }) {
  if (input.symbol !== `${input.baseAssetCode}${input.quoteAssetCode}`) {
    throw new TypeError("Scenario symbol must match its base and quote asset codes")
  }
  normalizeFinancialConfiguration({
    investmentLimit: input.investmentLimit,
    orderQuantity: input.orderQuantity,
    fees: {
      makerRate: input.makerRate,
      takerRate: input.takerRate,
    },
  })
  const numericFields = [
    ["sellQuantity", false], ["keepQuantity", true], ["minProfit", true],
    ["priceStepPercent", false], ["pricePrecision", true], ["quantityPrecision", true],
    ["legacyInvested", false], ["legacyQuantity", false],
  ]
  for (const [field, allowZero] of numericFields) {
    const value = input[field]
    if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
      throw new RangeError(`Scenario configuration field ${field} must be ${allowZero ? "non-negative" : "greater than zero"}`)
    }
  }
  if (!Number.isInteger(input.pricePrecision) || !Number.isInteger(input.quantityPrecision) ||
      input.pricePrecision > 12 || input.quantityPrecision > 12) {
    throw new RangeError("Scenario market precision must be an integer between 0 and 12")
  }
}

function createRuntimeScenarioAppConfig({ input }) {
  const pair = {
    enabled: true,
    tradingEnvironment: TRADING_ENVIRONMENTS.BOTH,
    enableVolatilityProtection: input.enableVolatilityProtection,
    externalOrdersPolicy: input.externalOrdersPolicy,
    investmentLimit: input.investmentLimit,
    orderQuantity: input.orderQuantity,
    fees: {
      makerRate: input.makerRate,
      takerRate: input.takerRate,
    },
    sellQuantity: input.sellQuantity,
    keepQuantity: input.keepQuantity,
    minProfit: input.minProfit,
    priceStepPercent: input.priceStepPercent,
    pricePrecision: input.pricePrecision,
    quantityPrecision: input.quantityPrecision,
    legacyPosition: {
      invested: input.legacyInvested,
      quantity: input.legacyQuantity,
    },
  }
  return {
    strategies: {
      CG_coinGrabber: {
        enabled: true,
        settings: {
          conservative: { enabled: true },
          aggressive: { enabled: false },
        },
        pairs: {},
      },
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          [input.symbol]: pair,
        },
      },
    },
  }
}

async function resolveRuntimeScenarioConfiguration({ input }) {
  assertRuntimeScenarioConfig({ input })
  const resolved = await resolveHarvesterOptions({
    appConfig: createRuntimeScenarioAppConfig({ input }),
    env: {
      NODE_ENV: "test",
      TRADING_MODE: "testnet",
    },
    executionRoutes: [{
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol: input.symbol,
    }],
    eventPublisher: {
      publish: () => ({ ok: true }),
    },
    logger: {},
  })
  const { legacyPositionReducerPairs } = resolved
  const pairConfig = legacyPositionReducerPairs[input.symbol]
  if (!pairConfig) {
    throw new Error(`Validated Legacy Position Reducer configuration is unavailable for ${input.symbol}`)
  }
  return {
    legacyPositionReducerPairs,
    pairConfig,
  }
}

function validateScenarioInput({ schema, defaults, input }) {
  if (input !== undefined && (!input || typeof input !== "object" || Array.isArray(input))) {
    throw new TypeError("Scenario input overrides must be a JSON object")
  }
  const effectiveInput = {
    ...defaults,
    ...(input ?? {}),
  }
  const validation = validateInput({
    schema,
    input: effectiveInput,
  })
  if (!validation.valid) {
    throw new TypeError(validation.errors.join("; "))
  }
  return Object.freeze(effectiveInput)
}


function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}


function createRuntimeScenarioStore({
  failStopPersistence = false,
  failSubmissionIntentPersistence = false,
  failSubmissionOutcomePersistence = false,
  failTerminalReconciliationPersistence = false,
} = {}) {
  const records = []
  const appendAttempts = new Map()
  return {
    append: async (fact) => {
      appendAttempts.set(fact.factType, (appendAttempts.get(fact.factType) ?? 0) + 1)
      if (failTerminalReconciliationPersistence &&
          fact.factType === "RECOVERY_SELLER_MIXED_SELL_RECONCILED") {
        return toResult({
          error: new Error("Simulated terminal SELL reconciliation persistence failure"),
        })
      }
      if (failSubmissionOutcomePersistence && fact.factType === "ORDER_SUBMISSION_OUTCOME") {
        return {
          ok: false,
          errors: [new Error("Simulated SELL submission-outcome persistence failure")],
        }
      }
      if (failSubmissionIntentPersistence && fact.factType === "ORDER_SUBMISSION_INTENT") {
        return {
          ok: false,
          errors: [new SystemCustomError("Simulated SELL submission-intent persistence failure", {
            code: "DURABLE_FACTS_APPEND_FAILED",
            context: { retrySafe: true },
          })],
        }
      }
      if (failStopPersistence && fact.factType === "SAFETY_BLOCKER_RAISED") {
        return toResult({
          error: new Error("Simulated account STOP persistence failure"),
        })
      }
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
    getRecords: () => [...records],
    getAppendAttemptCount: (factType) => appendAttempts.get(factType) ?? 0,
  }
}

function createRuntimeScenarioMarket({ venue, symbol, baseAssetCode, quoteAssetCode }) {
  const baseAsset = new Asset({
    id: `${venue}:${baseAssetCode}`,
    code: baseAssetCode,
  })
  const quoteAsset = new Asset({
    id: `${venue}:${quoteAssetCode}`,
    code: quoteAssetCode,
  })
  const market = new Market({
    venue,
    symbol,
    baseAsset,
    quoteAsset,
  })
  return {
    baseAsset,
    quoteAsset,
    market,
  }
}

function createRuntimeScenarioMarketMetadata({ market, baseAsset, quoteAsset, input }) {
  return {
    market,
    orderType: "LIMIT_MAKER",
    supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
    source: "validated-scenario-market-metadata",
    unvalidatedConstraints: input.dynamicPriceBoundsEnabled
      ? [{
          type: "DYNAMIC_PRICE_BAND",
          scope: "SYMBOL",
        }]
      : [],
    orderPriceBounds: input.dynamicPriceBoundsEnabled
      ? {
          status: "SUPPORTED",
          minPrice: input.dynamicPriceMin,
          maxPrice: input.dynamicPriceMax,
          observedAt: 1,
          source: "SIMULATED_REFERENCE_DATA",
        }
      : { status: "NOT_APPLICABLE" },
    tradingRules: new TradingRules({
      market,
      constraints: [
        {
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: new Money({
            amount: input.priceIncrement,
            asset: quoteAsset,
          }),
        },
        {
          type: "QUANTITY_INCREMENT",
          status: "SUPPORTED",
          value: new Quantity({
            amount: input.quantityIncrement,
            asset: baseAsset,
          }),
        },
        {
          type: "MIN_QUANTITY",
          status: "SUPPORTED",
          value: new Quantity({
            amount: input.minQuantity,
            asset: baseAsset,
          }),
        },
        {
          type: "MIN_NOTIONAL",
          status: "SUPPORTED",
          value: new Money({
            amount: input.minNotional,
            asset: quoteAsset,
          }),
        },
      ],
    }),
  }
}

function createRuntimeScenarioAccountSnapshot({
  baseAsset,
  quoteAsset,
  buyQuantity,
  legacyQuantity,
  buyQuoteQuantity,
  quoteBalanceFree,
}) {
  const totalBaseQuantity = addDecimal({
    left: buyQuantity,
    right: legacyQuantity,
  })
  return new AccountSnapshot({
    balances: [
      new Balance({
        free: new Quantity({
          amount: totalBaseQuantity,
          asset: baseAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: baseAsset,
        }),
      }),
      new Balance({
        free: new Quantity({
          amount: quoteBalanceFree,
          asset: quoteAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: quoteAsset,
        }),
      }),
    ],
    sourceTime: 1,
    quoteCashFlowBaseline: [{
      assetId: quoteAsset.id,
      amount: subtractDecimal({
        left: "0",
        right: buyQuoteQuantity,
      }),
    }],
    portfolioBaseQuantityBaseline: [{
      assetId: baseAsset.id,
      amount: buyQuantity,
    }],
    additionalTrackedBaseQuantityBaseline: [{
      assetId: baseAsset.id,
      amount: legacyQuantity,
    }],
  })
}

function createRuntimeScenarioBuyOrder({
  market,
  baseAsset,
  quoteAsset,
  buyQuantity,
  buyPrice,
}) {
  const buyOrder = new CanonicalOrder({
    clientOrderId: "rs-scenario-buy-1",
    brokerOrderId: "rs-scenario-broker-buy-1",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: buyPrice,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: buyQuantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: buyQuantity,
      asset: baseAsset,
    }),
    status: "FILLED",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 2,
    completedAt: 2,
  })
  const ownership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "rs-scenario-position-1",
      purpose: "RECOVERY_BUY",
      cycleId: "rs-scenario-cycle-1",
    },
    clientOrderId: buyOrder.clientOrderId,
    brokerOrderId: buyOrder.brokerOrderId,
  })
  return {
    buyOrder,
    ownership,
  }
}

function createRuntimeScenarioBuyFill({
  market,
  baseAsset,
  quoteAsset,
  buyOrder,
  buyQuantity,
  buyPrice,
  buyQuoteQuantity,
  buyCommissionAmount = "0",
  buyCommissionAsset = "BASE",
}) {
  const commissionAsset = buyCommissionAsset === "QUOTE" ? quoteAsset : baseAsset
  const commissions = compareDecimal({
    left: buyCommissionAmount,
    right: "0",
  }) > 0
    ? [new Commission({
      amount: new Money({
        amount: buyCommissionAmount,
        asset: commissionAsset,
      }),
    })]
    : []
  return new Fill({
    tradeId: "rs-scenario-buy-fill-1",
    brokerOrderId: buyOrder.brokerOrderId,
    clientOrderId: buyOrder.clientOrderId,
    market,
    side: "BUY",
    price: new Money({
      amount: buyPrice,
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: buyQuantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: buyQuoteQuantity,
      asset: quoteAsset,
    }),
    commissions,
    commissionStatus: "COMPLETE",
  })
}

function createRuntimeScenarioReconciliationRecorder({ operationalStateStore }) {
  return async ({
    terminalOrder,
    ownership: cycleOwnership,
    canonicalFills,
    eligible,
    accountingApplied,
  }) => operationalStateStore.append({
    factId: `rs-mixed-sell-reconciled-${terminalOrder.clientOrderId}`,
    factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
    data: {
      marketId: terminalOrder.market.id,
      cycleId: cycleOwnership.cycleId,
      positionId: cycleOwnership.positionId,
      clientOrderId: terminalOrder.clientOrderId,
      brokerOrderId: terminalOrder.brokerOrderId,
      terminalOrderStatus: terminalOrder.status,
      fillIds: canonicalFills.map((fillItem) => fillItem.id),
      profitabilityEligible: eligible,
      accountingApplied,
    },
  })
}

function createRuntimeScenarioWorkflowOptions({
  market,
  buyOrder,
  ownership,
  legacyInvested,
  legacyQuantity,
  operationalStateStore,
}) {
  return {
    initialPortfolio: new Portfolio(),
    initialOrderRegistry: new OrderRegistry({
      orders: [buyOrder],
      ownerships: [ownership],
    }),
    initialLegacyPositions: [{
      market,
      position: createLegacyPosition({
        invested: legacyInvested,
        quantity: legacyQuantity,
      }),
      accounting: createLegacyPositionAccounting(),
    }],
    createCycleId: () => "rs-scenario-cycle-2",
    onOperationalStateLegacyPositionReducerMixedSellReconciled:
      createRuntimeScenarioReconciliationRecorder({ operationalStateStore }),
  }
}

function calculateRuntimeScenarioBuyCommission({
  buyQuantity,
  buyQuoteQuantity,
  buyCommissionRate,
  buyCommissionAsset,
}) {
  const commissionBasis = buyCommissionAsset === "QUOTE"
    ? buyQuoteQuantity
    : buyQuantity
  const amount = multiplyDecimal({
    left: commissionBasis,
    right: buyCommissionRate,
  })
  return {
    amount,
    netQuantity: buyCommissionAsset === "QUOTE"
      ? buyQuantity
      : subtractDecimal({
        left: buyQuantity,
        right: amount,
      }),
  }
}

function createRuntimeScenarioBuyAmounts({
  pairConfig,
  initialBuyPrice,
  buyCommissionRate,
  buyCommissionAsset,
}) {
  const buyQuantity = String(pairConfig.orderQuantity)
  const buyQuoteQuantity = multiplyDecimal({
    left: initialBuyPrice,
    right: buyQuantity,
  })
  const {
    amount: buyCommissionAmount,
    netQuantity: netBuyQuantity,
  } = calculateRuntimeScenarioBuyCommission({
    buyQuantity,
    buyQuoteQuantity,
    buyCommissionRate,
    buyCommissionAsset,
  })
  return {
    buyQuantity,
    buyPrice: initialBuyPrice,
    buyQuoteQuantity,
    buyCommissionAmount,
    buyCommissionAsset,
    netBuyQuantity,
    legacyInvested: String(pairConfig.legacyPosition.invested),
    legacyQuantity: String(pairConfig.legacyPosition.quantity),
  }
}

function createRuntimeScenarioAccountingWorkflow({
  market,
  baseAsset,
  quoteAsset,
  buyQuantity,
  buyPrice,
  legacyInvested,
  legacyQuantity,
  operationalStateStore,
}) {
  const { buyOrder, ownership } = createRuntimeScenarioBuyOrder({
    market,
    baseAsset,
    quoteAsset,
    buyQuantity,
    buyPrice,
  })
  const workflow = createLegacyPositionReducerAccountingWorkflow(
    createRuntimeScenarioWorkflowOptions({
      market,
      buyOrder,
      ownership,
      legacyInvested,
      legacyQuantity,
      operationalStateStore,
    }),
  )
  return {
    buyOrder,
    workflow,
  }
}

async function createRuntimeScenarioWorkflow({
  market,
  baseAsset,
  quoteAsset,
  pairConfig,
  initialBuyPrice,
  buyCommissionRate = "0",
  buyCommissionAsset = "BASE",
  operationalStateStore,
}) {
  const amounts = createRuntimeScenarioBuyAmounts({
    pairConfig,
    initialBuyPrice,
    buyCommissionRate,
    buyCommissionAsset,
  })
  const { buyOrder, workflow } = createRuntimeScenarioAccountingWorkflow({
    market,
    baseAsset,
    quoteAsset,
    ...amounts,
    operationalStateStore,
  })
  const fill = createRuntimeScenarioBuyFill({
    market,
    baseAsset,
    quoteAsset,
    buyOrder,
    buyQuantity: amounts.buyQuantity,
    buyPrice: amounts.buyPrice,
    buyQuoteQuantity: amounts.buyQuoteQuantity,
    buyCommissionAmount: amounts.buyCommissionAmount,
    buyCommissionAsset: amounts.buyCommissionAsset,
  })
  const applied = await workflow.applyBuyFill({ fill })
  if (applied?.ok !== true) {
    throw applied?.errors?.[0] ?? new Error("Simulation seed BUY Fill could not be applied to the production LPR accounting workflow")
  }
  return {
    workflow,
    fill,
    buyQuantity: amounts.buyQuantity,
    netBuyQuantity: amounts.netBuyQuantity,
    buyQuoteQuantity: amounts.buyQuoteQuantity,
    legacyQuantity: amounts.legacyQuantity,
  }
}

async function createRuntimeScenarioStopWorkflow({ operationalStateStore }) {
  const result = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })
  if (result?.ok !== true) {
    throw result?.errors?.[0] ?? new Error("Simulation STOP workflow could not initialize")
  }
  return result.data
}

function createRuntimeScenarioRejectionResult({
  state,
  order,
  rejectSellSubmission,
  rejectSellSubmissionOnce,
}) {
  if (rejectSellSubmissionOnce &&
      order.side === "SELL" &&
      state.rejectedSellSubmissionCount === 0) {
    state.rejectedSellSubmissionCount += 1
    return {
      ok: false,
      errors: [Object.assign(
        new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
        { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
      )],
    }
  }
  if (rejectSellSubmission && order.side === "SELL") {
    return {
      ok: false,
      errors: [new Error("Simulated exchange rejection of Legacy Position Reducer SELL")],
    }
  }
  return undefined
}

function createRuntimeScenarioAcknowledgedOrder({
  order,
  market,
  baseAsset,
  quoteAsset,
  scenarioId,
}) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: `sim-${order.clientOrderId}`,
    providerInstanceId: "scenario-runner-simulation",
    providerType: "simulation",
    accountId: `scenario-${scenarioId}`,
    market,
    side: order.side,
    type: order.type,
    limitPrice: new Money({
      amount: order.price,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: order.quantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 2,
  })
}

function createRuntimeScenarioPlaceOrderHandler({
  state,
  market,
  baseAsset,
  quoteAsset,
  scenarioId,
  rejectSellSubmission,
  rejectSellSubmissionOnce,
  throwSellSubmission,
}) {
  return async ({ order }) => {
    state.submissionCallCount += 1
    state.submittedClientOrderIds.push(order.clientOrderId)
    const rejection = createRuntimeScenarioRejectionResult({
      state,
      order,
      rejectSellSubmission,
      rejectSellSubmissionOnce,
    })
    if (rejection) {
      return rejection
    }
    if (throwSellSubmission && order.side === "SELL") {
      throw new Error("Simulated broker transport failure after SELL placement attempt")
    }
    return {
      ok: true,
      data: createRuntimeScenarioAcknowledgedOrder({
        order,
        market,
        baseAsset,
        quoteAsset,
        scenarioId,
      }),
    }
  }
}

function createRuntimeScenarioBroker({
  market,
  baseAsset,
  quoteAsset,
  scenarioId,
  rejectSellSubmission = false,
  rejectSellSubmissionOnce = false,
  throwSellSubmission = false,
  orderPriceBounds,
}) {
  const state = {
    submissionCallCount: 0,
    rejectedSellSubmissionCount: 0,
    submittedClientOrderIds: [],
    priceBoundsCallCount: 0,
  }
  return {
    getSubmissionCallCount: () => state.submissionCallCount,
    getSubmittedClientOrderIds: () => [...state.submittedClientOrderIds],
    getPriceBoundsCallCount: () => state.priceBoundsCallCount,
    broker: {
      providerInstanceId: "scenario-runner-simulation",
      providerType: "simulation",
      accountId: `scenario-${scenarioId}`,
      getOrderPriceBounds: async ({ symbol, side }) => {
        state.priceBoundsCallCount += 1
        if (symbol !== market.symbol || side !== "SELL") {
          return toResult({
            error: new TypeError("Scenario broker received an unexpected order-price bounds request"),
          })
        }
        return toResult({ data: orderPriceBounds })
      },
      placeOrder: createRuntimeScenarioPlaceOrderHandler({
        state,
        market,
        baseAsset,
        quoteAsset,
        scenarioId,
        rejectSellSubmission,
        rejectSellSubmissionOnce,
        throwSellSubmission,
      }),
    },
  }
}

function createRuntimeScenarioClientOrderIdGenerator({ scenarioId }) {
  // Stable scenario-scoped IDs keep independent DSR and HSR runs comparable.
  let hash = SCENARIO_CLIENT_ORDER_ID_FNV_OFFSET_BASIS
  for (const character of scenarioId) {
    hash = Math.imul(hash ^ character.charCodeAt(0), SCENARIO_CLIENT_ORDER_ID_FNV_PRIME)
  }
  let sequence = 0
  const prefix = (hash >>> 0).toString(16).padStart(SCENARIO_CLIENT_ORDER_ID_PREFIX_LENGTH, "0")
  return () => `${prefix}${(++sequence).toString(16).padStart(SCENARIO_CLIENT_ORDER_ID_SEQUENCE_LENGTH, "0")}`
}

function createRuntimeScenarioFilterRefreshHandler({ filterRefreshCalls } = {}) {
  return async ({ order, error }) => {
    if (error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED") {
      filterRefreshCalls.push({
        symbol: order.market.symbol,
        reasonCode: error.code,
        force: true,
      })
    }
    return {
      ok: true,
      data: { refreshed: true },
    }
  }
}

function createRuntimeScenarioSellReservationHandler({ workflow, scenarioId } = {}) {
  return async ({ order, ownership, durableIntent, sellPlan }) => {
    if (scenarioId === "RS-RUNTIME-SELL-RESERVATION-FAILURE-001" ||
        scenarioId === "RS-007-004") {
      return toResult({
        error: new Error("Simulated sole-SELL reservation callback failure"),
      })
    }
    const reserved = await workflow.reserveSellCycle({
      order,
      ownership,
      durableIntent,
      sellPlan,
    })
    if (reserved?.ok !== true) {
      return reserved
    }
    return {
      ok: true,
      data: {
        durable: true,
        reservation: reserved.data,
      },
    }
  }
}

function createRuntimeScenarioSubmissionIntentRecorder({ operationalStateStore, scenarioId } = {}) {
  let callbackCount = 0
  let validationFailureCount = 0
  let failureClass = null
  let retrySafe = false
  const record = async (input) => {
    callbackCount += 1
    const ownership = scenarioId === "RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001"
      ? {
          ...input.ownership,
          strategyId: StrategyId.COIN_GRABBER,
        }
      : input.ownership
    const result = await recordOrderSubmissionIntent({
      operationalStateStore,
      ...input,
      ownership,
      validateStrategySubmissionOwnership,
    })
    if (result?.ok !== true) {
      failureClass = result.errors?.[0]?.failureClass ?? null
      retrySafe = result.errors?.[0]?.retrySafe === true
      if (failureClass === "VALIDATION") {
        validationFailureCount += 1
      }
    }
    return result
  }
  return {
    record,
    getCallbackCount: () => callbackCount,
    getValidationFailureCount: () => validationFailureCount,
    getFailureClass: () => failureClass,
    getRetrySafe: () => retrySafe,
  }
}

function createRuntimeScenarioSubmitter({
  broker,
  workflow,
  stopWorkflow,
  operationalStateStore,
  scenarioId,
  filterRefreshCalls,
}) {
  const submissionTrace = []
  const intentRecorder = createRuntimeScenarioSubmissionIntentRecorder({
    operationalStateStore,
    scenarioId,
  })
  const submitter = createLegacyPositionReducerOrderSubmitter({
    broker,
    logger: {
      warn: (entry) => submissionTrace.push(entry),
    },
    promoteLprSellOrderTraceToWarn: true,
    legacyPositionReducerAccountingWorkflow: workflow,
    onDurableSubmissionIntent: intentRecorder.record,
    onDurableSubmissionOutcome: (input) => recordOrderSubmissionOutcome({
      operationalStateStore,
      ...input,
      validateStrategySubmissionOwnership,
    }),
    onUnresolvedSubmission: (input) => latchLegacyPositionReducerSubmissionFailure({
      legacyPositionReducerStopWorkflow: stopWorkflow,
      ...input,
    }),
    onOrderValidationFailure: createRuntimeScenarioFilterRefreshHandler({
      filterRefreshCalls,
    }),
    canSubmit: () => true,
    createClientOrderId: createRuntimeScenarioClientOrderIdGenerator({ scenarioId }),
    onSellReserved: createRuntimeScenarioSellReservationHandler({
      workflow,
      scenarioId,
    }),
  })
  return {
    submitter,
    getSubmissionTrace: () => [...submissionTrace],
    getSubmissionIntentCallbackCount: intentRecorder.getCallbackCount,
    getSubmissionIntentValidationFailureCount: intentRecorder.getValidationFailureCount,
    getSubmissionIntentFailureClass: intentRecorder.getFailureClass,
    getSubmissionIntentRetrySafe: intentRecorder.getRetrySafe,
  }
}

function createRuntimeScenarioSubmissionPort({
  broker,
  workflow,
  stopWorkflow,
  operationalStateStore,
  scenarioId,
}) {
  const filterRefreshCalls = []
  return {
    ...createRuntimeScenarioSubmitter({
      broker,
      workflow,
      stopWorkflow,
      operationalStateStore,
      scenarioId,
      filterRefreshCalls,
    }),
    getFilterRefreshCalls: () => [...filterRefreshCalls],
  }
}

function createRuntimeScenarioAuthorizer({
  workflow,
  stopWorkflow,
  accountSnapshot,
  legacyPositionReducerPairs,
}) {
  const state = {
    get registry() {
      return workflow.getOrderRegistry()
    },
  }
  return createLegacyPositionReducerActionAuthorizer({
    state,
    legacyPositionReducerPairs,
    legacyPositionReducerStopWorkflow: stopWorkflow,
    getPortfolio: () => workflow.getPortfolio(),
    getAccountSnapshot: () => accountSnapshot,
    getAdditionalTrackedBaseQuantity: (input) =>
      workflow.getAdditionalTrackedBaseQuantity(input),
    getAdditionalTrackedQuoteCashFlow: () =>
      workflow.getAdditionalTrackedQuoteCashFlow(),
    allocateOrderCommitments,
  })
}

async function createRuntimeScenarioState({
  market,
  baseAsset,
  quoteAsset,
  pairConfig,
  effectiveInput,
  scenarioId,
}) {
  const operationalStateStore = createRuntimeScenarioStore({
    failStopPersistence: scenarioId === "RS-RUNTIME-SELL-STOP-PERSISTENCE-FAILURE-001" ||
      scenarioId === "RS-RUNTIME-SELL-OUTCOME-AND-STOP-PERSISTENCE-FAILURE-001",
    failSubmissionIntentPersistence: scenarioId === "RS-RUNTIME-SELL-INTENT-PERSISTENCE-FAILURE-001" ||
      scenarioId === "RS-007-002",
    failSubmissionOutcomePersistence: scenarioId === "RS-RUNTIME-SELL-OUTCOME-PERSISTENCE-FAILURE-001" ||
      scenarioId === "RS-RUNTIME-SELL-OUTCOME-AND-STOP-PERSISTENCE-FAILURE-001" ||
      scenarioId === "RS-007-003",
    failTerminalReconciliationPersistence:
      scenarioId === "RS-RUNTIME-SELL-TERMINAL-RECONCILIATION-PERSISTENCE-FAILURE-001",
  })
  const marketMetadata = createRuntimeScenarioMarketMetadata({
    market,
    baseAsset,
    quoteAsset,
    input: effectiveInput,
  })
  const seed = await createRuntimeScenarioWorkflow({
    market,
    baseAsset,
    quoteAsset,
    pairConfig,
    initialBuyPrice: effectiveInput.initialBuyPrice,
    buyCommissionRate: effectiveInput.buyCommissionRate ?? "0",
    buyCommissionAsset: effectiveInput.buyCommissionAsset ?? "BASE",
    operationalStateStore,
  })
  const accountSnapshot = createRuntimeScenarioAccountSnapshot({
    baseAsset,
    quoteAsset,
    buyQuantity: seed.netBuyQuantity,
    legacyQuantity: seed.legacyQuantity,
    buyQuoteQuantity: seed.buyQuoteQuantity,
    quoteBalanceFree: effectiveInput.quoteBalanceFree,
  })
  return {
    operationalStateStore,
    marketMetadata,
    seed,
    accountSnapshot,
  }
}

function createRuntimeScenarioBrokerForExecution({
  scenarioId,
  market,
  baseAsset,
  quoteAsset,
  marketMetadata,
}) {
  return createRuntimeScenarioBroker({
    market,
    baseAsset,
    quoteAsset,
    scenarioId,
    orderPriceBounds: marketMetadata.orderPriceBounds,
    rejectSellSubmission: scenarioId === "RS-RUNTIME-SELL-REJECTION-001",
    rejectSellSubmissionOnce: scenarioId === "RS-RUNTIME-SELL-DEFINITE-FILTER-REJECTION-001",
    throwSellSubmission: scenarioId === "RS-RUNTIME-SELL-BROKER-EXCEPTION-001" ||
      scenarioId === "RS-007-001",
  })
}

function createRuntimeScenarioSubmissionAndDispatchPorts({
  scenarioId,
  legacyPositionReducerPairs,
  seed,
  accountSnapshot,
  operationalStateStore,
  marketMetadata,
  stopWorkflow,
  broker,
} = {}) {
  const submissionPort = createRuntimeScenarioSubmissionPort({
    broker,
    workflow: seed.workflow,
    stopWorkflow,
    operationalStateStore,
    scenarioId,
  })
  const authorize = createRuntimeScenarioAuthorizer({
    workflow: seed.workflow,
    stopWorkflow,
    accountSnapshot,
    legacyPositionReducerPairs,
  })
  const dispatch = createLegacyPositionReducerRuntimeDispatch({
    legacyPositionReducerWorkflow: seed.workflow,
    legacyPositionReducerStopWorkflow: stopWorkflow,
    legacyPositionReducerPairs,
    getLegacyPositionReducerMarketMetadata: async () => marketMetadata,
    getAccountSnapshot: async () => accountSnapshot,
  })
  return {
    submitter: submissionPort.submitter,
    authorize,
    dispatch,
    getFilterRefreshCalls: submissionPort.getFilterRefreshCalls,
    getSubmissionTrace: submissionPort.getSubmissionTrace,
    getSubmissionIntentCallbackCount: submissionPort.getSubmissionIntentCallbackCount,
    getSubmissionIntentValidationFailureCount: submissionPort.getSubmissionIntentValidationFailureCount,
    getSubmissionIntentFailureClass: submissionPort.getSubmissionIntentFailureClass,
    getSubmissionIntentRetrySafe: submissionPort.getSubmissionIntentRetrySafe,
  }
}

async function createRuntimeScenarioExecutionPorts({
  scenarioId,
  market,
  baseAsset,
  quoteAsset,
  legacyPositionReducerPairs,
  seed,
  accountSnapshot,
  operationalStateStore,
  marketMetadata,
}) {
  const stopWorkflow = await createRuntimeScenarioStopWorkflow({
    operationalStateStore,
  })
  const brokerPorts = createRuntimeScenarioBrokerForExecution({
    scenarioId,
    market,
    baseAsset,
    quoteAsset,
    marketMetadata,
  })
  const submissionAndDispatchPorts = createRuntimeScenarioSubmissionAndDispatchPorts({
    scenarioId,
    legacyPositionReducerPairs,
    seed,
    accountSnapshot,
    operationalStateStore,
    marketMetadata,
    stopWorkflow,
    broker: brokerPorts.broker,
  })
  return {
    stopWorkflow,
    ...brokerPorts,
    ...submissionAndDispatchPorts,
  }
}

async function createRuntimeScenarioContext({ scenarioId, effectiveInput }) {
  const { legacyPositionReducerPairs, pairConfig } = await resolveRuntimeScenarioConfiguration({
    input: effectiveInput,
  })
  const { baseAsset, quoteAsset, market } = createRuntimeScenarioMarket({
    venue: effectiveInput.venue,
    symbol: effectiveInput.symbol,
    baseAssetCode: effectiveInput.baseAssetCode,
    quoteAssetCode: effectiveInput.quoteAssetCode,
  })
  const state = await createRuntimeScenarioState({
    market,
    baseAsset,
    quoteAsset,
    pairConfig,
    effectiveInput,
    scenarioId,
  })
  const ports = await createRuntimeScenarioExecutionPorts({
    scenarioId,
    market,
    baseAsset,
    quoteAsset,
    legacyPositionReducerPairs,
    ...state,
  })
  return {
    market,
    baseAsset,
    quoteAsset,
    pairConfig,
    legacyPositionReducerPairs,
    ...state,
    ...ports,
  }
}

function assertRuntimeScenarioDispatchResult({
  dispatchResult,
  expectRejection,
  expectBlocked,
}) {
  if (dispatchResult?.ok === true || expectRejection || expectBlocked) {
    return
  }
  throw dispatchResult?.errors?.[0] ??
    new Error("Production Legacy Position Reducer runtime evaluation failed")
}

function createRuntimeScenarioDispatchOutcome({ dispatchResult, submittedAction }) {
  const rejectionHandled = dispatchResult?.ok === true &&
    dispatchResult.data?.rejected === true
  return {
    data: dispatchResult?.data ?? {},
    errors: (dispatchResult?.errors ?? []).map((error) => ({
      code: error?.code ?? null,
      message: error?.message ?? String(error),
    })),
    submittedAction,
    submissionRejected: dispatchResult?.ok !== true || rejectionHandled,
    rejectionHandled,
  }
}

async function executeRuntimeScenarioDispatch({
  runtime,
  effectiveInput,
  marketPrice = effectiveInput.marketPrice,
  expectRejection = false,
  expectBlocked = false,
}) {
  let submittedAction
  const dispatchResult = await runtime.dispatch({
    symbol: runtime.market.symbol,
    state: {
      prices: new Map([[runtime.market.symbol, {
        symbol: runtime.market.symbol,
        price: marketPrice,
      }]]),
      paused: new Set(),
      durablePausedMarkets: new Set(),
      operatorPausedMarkets: new Set(),
    },
    isMarketPriceFresh: () => true,
    isStopping: () => false,
    hasBlockingOpenOrdersForSymbol: () => false,
    authorizeLegacyPositionReducerAction: runtime.authorize,
    submitLegacyPositionReducerOrder: async (submission) => {
      const { action } = submission
      submittedAction = action
      return runtime.submitter(submission)
    },
  })
  assertRuntimeScenarioDispatchResult({
    dispatchResult,
    expectRejection,
    expectBlocked,
  })
  return createRuntimeScenarioDispatchOutcome({
    dispatchResult,
    submittedAction,
  })
}

function createRuntimeScenarioPartialSellOrder({ runtime, openOrder, partialQuantity }) {
  return new CanonicalOrder({
    clientOrderId: openOrder.clientOrderId,
    brokerOrderId: openOrder.brokerOrderId,
    providerInstanceId: openOrder.providerInstanceId,
    providerType: openOrder.providerType,
    accountId: openOrder.accountId,
    market: openOrder.market,
    side: openOrder.side,
    type: openOrder.type,
    limitPrice: openOrder.limitPrice,
    originalQuantity: openOrder.originalQuantity,
    executedQuantity: new Quantity({
      amount: partialQuantity,
      asset: runtime.baseAsset,
    }),
    status: "CANCELED",
    createdAt: openOrder.createdAt,
    acknowledgedAt: openOrder.acknowledgedAt,
    updatedAt: openOrder.updatedAt + 1,
    completedAt: openOrder.updatedAt + 2,
  })
}

function createRuntimeScenarioFilledSellOrder({ runtime, openOrder }) {
  return new CanonicalOrder({
    clientOrderId: openOrder.clientOrderId,
    brokerOrderId: openOrder.brokerOrderId,
    providerInstanceId: openOrder.providerInstanceId,
    providerType: openOrder.providerType,
    accountId: openOrder.accountId,
    market: openOrder.market,
    side: openOrder.side,
    type: openOrder.type,
    limitPrice: openOrder.limitPrice,
    originalQuantity: openOrder.originalQuantity,
    executedQuantity: new Quantity({
      amount: openOrder.originalQuantity.amount,
      asset: runtime.baseAsset,
    }),
    status: "FILLED",
    createdAt: openOrder.createdAt,
    acknowledgedAt: openOrder.acknowledgedAt,
    updatedAt: openOrder.updatedAt + 1,
    completedAt: openOrder.updatedAt + 2,
  })
}

function createRuntimeScenarioPartialSellFill({ runtime, terminalOrder, partialQuantity, sellPrice }) {
  const quoteQuantity = multiplyDecimal({
    left: partialQuantity,
    right: sellPrice,
  })
  return new Fill({
    tradeId: "rs-scenario-partial-sell-fill-1",
    brokerOrderId: terminalOrder.brokerOrderId,
    clientOrderId: terminalOrder.clientOrderId,
    market: runtime.market,
    side: "SELL",
    price: new Money({
      amount: sellPrice,
      asset: runtime.quoteAsset,
    }),
    quantity: new Quantity({
      amount: partialQuantity,
      asset: runtime.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: runtime.quoteAsset,
    }),
    executedAt: terminalOrder.completedAt,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createRuntimeScenarioFilledSellFill({ runtime, terminalOrder }) {
  const executedQuantity = terminalOrder.executedQuantity.amount
  const sellPrice = terminalOrder.limitPrice.amount
  const quoteQuantity = multiplyDecimal({
    left: executedQuantity,
    right: sellPrice,
  })
  const totalCostBasis = addDecimal({
    left: runtime.seed.buyQuoteQuantity,
    right: String(runtime.pairConfig.legacyPosition.invested),
  })
  const remainingQuoteProceeds = compareDecimal({
    left: totalCostBasis,
    right: "0.02",
  }) > 0
    ? "0.01"
    : multiplyDecimal({
        left: totalCostBasis,
        right: "0.5",
      })
  const quoteCommissionAmount = compareDecimal({
    left: quoteQuantity,
    right: remainingQuoteProceeds,
  }) > 0
    ? subtractDecimal({
        left: quoteQuantity,
        right: remainingQuoteProceeds,
      })
    : "0"
  return new Fill({
    tradeId: "rs-scenario-filled-sell-fill-1",
    brokerOrderId: terminalOrder.brokerOrderId,
    clientOrderId: terminalOrder.clientOrderId,
    market: runtime.market,
    side: "SELL",
    price: new Money({
      amount: sellPrice,
      asset: runtime.quoteAsset,
    }),
    quantity: new Quantity({
      amount: executedQuantity,
      asset: runtime.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: runtime.quoteAsset,
    }),
    executedAt: terminalOrder.completedAt,
    commissions: [
      new Commission({
        amount: new Money({
          amount: quoteCommissionAmount,
          asset: runtime.quoteAsset,
        }),
      }),
    ],
    commissionStatus: "COMPLETE",
  })
}

function createRuntimeScenarioTerminalSellResult({
  runtime,
  terminalOrder,
  result,
  eventResult,
  stagedSellFills,
  pauses,
}) {
  const cycleState = runtime.seed.workflow.getCycleStateForMarket({
    marketId: runtime.market.id,
  })
  return {
    clientOrderId: terminalOrder.clientOrderId,
    orderStatus: terminalOrder.status,
    executedQuantity: terminalOrder.executedQuantity.amount,
    profitabilityEligible: result?.data?.profitability?.eligible === true,
    terminalReconciliationFailed: result?.ok === false,
    terminalReconciliationError: result?.errors?.[0]?.message ?? null,
    terminalReconciled: result?.ok === true && cycleState?.terminalReconciled === true,
    eventWorkflowFailedClosed: eventResult?.ok === false,
    marketPaused: pauses.some((pause) => pause.symbol === runtime.market.symbol),
    pauseReasons: pauses.map((pause) => pause.reason),
    stopFactAppended: runtime.operationalStateStore.getRecords().some((fact) =>
      fact.factType === "SAFETY_BLOCKER_RAISED" && fact.data?.scope === "ACCOUNT"),
    stopPersistenceFailed: pauses.some((pause) =>
      pause.error?.message?.includes("global STOP could not be confirmed")),
    buyAdmissionBlocked: runtime.stopWorkflow.isBuyAdmissionBlocked(),
    sellAdmissionBlocked: runtime.stopWorkflow.isSellAdmissionBlocked(),
    postFailureBuyAdmissionBlocked: false,
    postFailureSellAdmissionBlocked: false,
    postFailureSubmittedOrderCount: 0,
    postFailureActionSubmitted: false,
    eventFillStaged: stagedSellFills.length === 1,
    stagedSellFillCount: stagedSellFills.length,
    cycleState,
  }
}

function createRuntimeScenarioEventState({ orderRegistry }) {
  return {
    registry: orderRegistry,
    unrequestedTerminalOrderClientIds: new Set(),
    reconciledTerminalOrderClientIds: new Set(),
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

function createRuntimeScenarioMixedSellReconciler({
  runtime,
  state,
  setTerminalAccountingResult,
  fullCycle = false,
}) {
  return async ({ order: reconciledOrder, canonicalFills }) => {
    const currentOpenOrder = state.registry.getOrder({
      clientOrderId: reconciledOrder.clientOrderId,
    })
    let reconciliation = createMixedSellFillReconciliation({
      order: currentOpenOrder,
      orderRegistry: state.registry,
    })
    const allocations = canonicalFills.map((canonicalFill) =>
      createMixedSellFillAllocation({
        fill: canonicalFill,
        orderRegistry: state.registry,
        recoveryQuantity: fullCycle ? runtime.seed.buyQuantity : "2.49",
        legacyQuantity: fullCycle ? runtime.seed.legacyQuantity : "0.01",
      }))
    for (const allocation of allocations) {
      ({ reconciliation } = stageMixedSellFillAllocation({
        reconciliation,
        allocation,
      }))
    }
    const result = await runtime.seed.workflow.reconcileTerminalMixedSell({
      reconciliation,
      terminalOrder: reconciledOrder,
      canonicalFills,
      canonicalFillAllocations: allocations,
      minProfit: "0.2",
    })
    setTerminalAccountingResult(result)
    return result
  }
}

function createRuntimeScenarioEventBroker({ fill }) {
  return {
    getFills: async () => toResult({
      data: [fill],
    }),
  }
}

function createRuntimeScenarioEventPublisher() {
  return {
    publish: () => toResult({
      data: {
        accepted: true,
      },
    }),
  }
}

function createRuntimeScenarioEventAccountingPorts({ stagedSellFills }) {
  return {
    updateTradingAccounting: async () => toResult({
      data: {
        applied: true,
        duplicate: false,
      },
    }),
    updateLegacyPositionReducerAccounting: async () => toResult({
      data: {
        applied: true,
        duplicate: false,
      },
    }),
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: ({ fill: stagedFill }) => stagedSellFills.push(stagedFill),
  }
}

function createRuntimeScenarioEventControlPorts({ pauses }) {
  return {
    pause: async (input) => pauses.push(input),
    resolveRecoveryManagedCancellation: () => false,
    cancelAndReconcileRecoverySells: async () => toResult({
      data: {},
    }),
    evaluateLatestTransition: async () => toResult({
      data: {},
    }),
    getReconciledBuyExecutionPrice: () => "2",
    assertReconciledSellExecution: () => {},
    completeRecoveryCycle: async () => toResult({
      data: {
        eligible: true,
        freeQuantity: "0",
        realizedNetProfit: "0",
      },
    }),
    publishRecoveryCycleNotCompleted: () => {},
    isStopping: () => false,
    onUnownedExternalOrderObserved: () => {},
  }
}

function createRuntimeScenarioEventSafetyPorts({ runtime, reconcileLegacyPositionReducerMixedSell }) {
  return {
    reconcileLegacyPositionReducerMixedSell,
    latchLegacyPositionReducerStop: async ({ order, reason, error }) => runtime.stopWorkflow.latch({
      explanation: `REASON: Scenario Runner terminal reconciliation failed: ${reason}: ${error?.message ?? "unknown"}. LPR remains stopped until the terminal record is reconciled.`,
      orderIdentity: {
        clientOrderId: order.clientOrderId,
        ...(order.brokerOrderId ? { brokerOrderId: order.brokerOrderId } : {}),
      },
    }),
  }
}

function createRuntimeScenarioOrderEventWorkflow({
  runtime,
  eventState,
  fill,
  stagedSellFills,
  pauses,
  reconcileLegacyPositionReducerMixedSell,
}) {
  const dependencies = {
    ...createRuntimeScenarioEventAccountingPorts({
      stagedSellFills,
    }),
    ...createRuntimeScenarioEventControlPorts({
      pauses,
    }),
    ...createRuntimeScenarioEventSafetyPorts({
      runtime,
      reconcileLegacyPositionReducerMixedSell,
    }),
  }
  const strategyAdapters = createHarvesterOrderEventAdapters({
    state: eventState,
    dependencies,
    recordBuyExecutionFill: dependencies.recordBuyExecutionFill,
    recordSellExecutionFill: dependencies.recordSellExecutionFill,
    latchLegacyPositionReducerStop: dependencies.latchLegacyPositionReducerStop,
  })
  return makeOrderEventWorkflow({
    state: eventState,
    broker: createRuntimeScenarioEventBroker({ fill }),
    pairs: {
      [runtime.market.symbol]: runtime.pairConfig,
    },
    eventPublisher: createRuntimeScenarioEventPublisher(),
    ...dependencies,
    strategyOrderEventAdapters: strategyAdapters.byStrategyId,
    defaultOrderEventAdapter: strategyAdapters.defaultOrderEventAdapter,
    handleStrategyOrderStatus: handleLegacyPositionReducerOrderStatus,
    reconcileMixedSell: dependencies.reconcileLegacyPositionReducerMixedSell,
    latchStrategyStop: dependencies.latchLegacyPositionReducerStop,
  })
}
function isExpectedTerminalReconciliationPersistenceFailure({
  eventResult,
  terminalAccountingResult,
  stopPersisted,
  expectedStopPersisted,
  expectedTerminalReconciliationFailure,
}) {
  return expectedTerminalReconciliationFailure &&
    eventResult?.ok === false &&
    terminalAccountingResult?.ok === false &&
    stopPersisted === expectedStopPersisted
}

function isExpectedTerminalSellStop({ eventResult, terminalAccountingResult, stopPersisted, expectedStopPersisted }) {
  return eventResult?.ok === false &&
    terminalAccountingResult?.ok === true &&
    stopPersisted === expectedStopPersisted
}

function assertRuntimeScenarioTerminalSellReconciled({
  eventResult,
  terminalAccountingResult,
  runtime,
  expectedStopPersisted = true,
  expectedTerminalReconciliationFailure = false,
}) {
  const stopPersisted = runtime.operationalStateStore.getRecords().some((fact) =>
    fact.factType === "SAFETY_BLOCKER_RAISED" && fact.data?.scope === "ACCOUNT")
  if (isExpectedTerminalReconciliationPersistenceFailure({
    eventResult,
    terminalAccountingResult,
    stopPersisted,
    expectedStopPersisted,
    expectedTerminalReconciliationFailure,
  })) {
    return
  }
  if (isExpectedTerminalSellStop({
    eventResult,
    terminalAccountingResult,
    stopPersisted,
    expectedStopPersisted,
  })) {
    return
  }
  throw eventResult?.errors?.[0] ??
    terminalAccountingResult?.errors?.[0] ??
    new Error("Production Legacy Position Reducer terminal SELL did not fail closed with the expected account STOP persistence outcome")
}

function resolveSubmittedRuntimeSellOrder({ runtime, execution }) {
  const [submittedOrder] = execution.data.submittedOrders ?? []
  if (!submittedOrder) {
    throw new Error("Terminal SELL scenario requires the production runtime to acknowledge its SELL order")
  }
  const orderRegistry = runtime.seed.workflow.getOrderRegistry()
  const openOrder = orderRegistry.getOrder({
    clientOrderId: submittedOrder.clientOrderId,
  })
  if (!openOrder) {
    throw new Error("Terminal SELL scenario cannot find its acknowledged canonical SELL order")
  }
  return {
    orderRegistry,
    openOrder,
  }
}

async function processRuntimeScenarioTerminalSellEvent({ eventWorkflow, terminalOrder, fill }) {
  return eventWorkflow.processUserDataEventTransition({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: terminalOrder,
      fill,
    },
  })
}

async function reconcileRuntimeScenarioTerminalSell({
  runtime,
  orderRegistry,
  terminalOrder,
  fill,
  fullCycle = false,
  expectedStopPersisted = true,
  expectedTerminalReconciliationFailure = false,
}) {
  const stagedSellFills = []
  const pauses = []
  let terminalAccountingResult
  const eventState = createRuntimeScenarioEventState({
    orderRegistry,
  })
  const reconcileLegacyPositionReducerMixedSell = createRuntimeScenarioMixedSellReconciler({
    runtime,
    state: eventState,
    fullCycle,
    setTerminalAccountingResult: (result) => {
      terminalAccountingResult = result
    },
  })
  const eventWorkflow = createRuntimeScenarioOrderEventWorkflow({
    runtime,
    eventState,
    fill,
    stagedSellFills,
    pauses,
    reconcileLegacyPositionReducerMixedSell,
  })
  const eventResult = await processRuntimeScenarioTerminalSellEvent({
    eventWorkflow,
    terminalOrder,
    fill,
  })
  assertRuntimeScenarioTerminalSellReconciled({
    eventResult,
    terminalAccountingResult,
    runtime,
    expectedStopPersisted,
    expectedTerminalReconciliationFailure,
  })
  return createRuntimeScenarioTerminalSellResult({
    runtime,
    terminalOrder,
    result: terminalAccountingResult,
    eventResult,
    stagedSellFills,
    pauses,
  })
}

async function reconcileRuntimeScenarioPartialSell({
      runtime,
      execution,
    }) {
  const { orderRegistry, openOrder } = resolveSubmittedRuntimeSellOrder({
    runtime,
    execution,
  })
  const partialQuantity = "2.5"
  const terminalOrder = createRuntimeScenarioPartialSellOrder({
    runtime,
    openOrder,
    partialQuantity,
  })
  const fill = createRuntimeScenarioPartialSellFill({
    runtime,
    terminalOrder,
    partialQuantity,
    sellPrice: openOrder.limitPrice.amount,
  })
  return reconcileRuntimeScenarioTerminalSell({
    runtime,
    orderRegistry,
    terminalOrder,
    fill,
  })
}

async function reconcileRuntimeScenarioFilledSell({
  runtime,
  execution,
  stopPersistenceFailure = false,
  terminalReconciliationPersistenceFailure = false,
}) {
  const { orderRegistry, openOrder } = resolveSubmittedRuntimeSellOrder({
    runtime,
    execution,
  })
  const terminalOrder = createRuntimeScenarioFilledSellOrder({
    runtime,
    openOrder,
  })
  const fill = createRuntimeScenarioFilledSellFill({
    runtime,
    terminalOrder,
  })
  return reconcileRuntimeScenarioTerminalSell({
    runtime,
    orderRegistry,
    terminalOrder,
    fill,
    fullCycle: true,
    expectedStopPersisted: !stopPersistenceFailure,
    expectedTerminalReconciliationFailure: terminalReconciliationPersistenceFailure,
  })
}
function toScenarioOrder({ order }) {
  return {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    side: order.side,
    type: order.type,
    price: order.limitPrice.amount,
    quantity: order.originalQuantity.amount,
    status: order.status,
  }
}

function createRuntimeScenarioSubmittedAction({ submittedAction }) {
  if (!submittedAction) {
    return null
  }
  return {
    side: submittedAction.side,
    purpose: submittedAction.purpose,
    quantity: submittedAction.quantity,
    price: submittedAction.price,
    cycleId: submittedAction.cycleId,
    positionId: submittedAction.positionId,
  }
}

function createRuntimeScenarioSubmissionFailureReasonFacts({
  buyAdmissionBlockReason,
  submissionTrace,
} = {}) {
  const stopReason = buyAdmissionBlockReason ?? ""
  const submissionTraceReasons = (submissionTrace ?? []).flatMap(({
    reason,
    explanation,
    error,
  }) => [
    reason,
    explanation,
    error?.message,
  ].filter((value) => typeof value === "string"))
  const includesPersistenceFailureDetail = stopReason.includes("Simulated SELL submission-intent persistence failure") ||
    submissionTraceReasons.some((reason) => reason.includes("Simulated SELL submission-intent persistence failure"))
  const includesValidationFailureDetail = stopReason.includes("must not contain an LPR cycleId") ||
    submissionTraceReasons.some((reason) => reason.includes("must not contain an LPR cycleId"))
  const includesUnknownOutcomeDetail = stopReason.includes("SELL_SUBMISSION_REQUIRES_RECONCILIATION") ||
    stopReason.includes("outcome UNKNOWN") ||
    stopReason.includes("outcome (UNKNOWN)") ||
    submissionTraceReasons.some((reason) =>
      reason.includes("SELL_SUBMISSION_REQUIRES_RECONCILIATION") ||
      reason.includes("outcome UNKNOWN") ||
      reason.includes("outcome (UNKNOWN)"))
  return {
    submissionFailureReasonHasHumanReadablePrefix: stopReason.startsWith("REASON: "),
    submissionFailureReasonIncludesFailureDetail: includesPersistenceFailureDetail,
    submissionFailureReasonIncludesValidationDetail: includesValidationFailureDetail,
    submissionFailureReasonIncludesUnknownOutcome: includesUnknownOutcomeDetail,
    submissionFailureReasonValid: stopReason.startsWith("REASON: ") &&
      (includesPersistenceFailureDetail || includesValidationFailureDetail || includesUnknownOutcomeDetail),
  }
}

function createRuntimeScenarioSubmissionFailureState({ runtime } = {}) {
  const buyAdmissionBlockReason = runtime.stopWorkflow.getBuyAdmissionBlockReason()
  const submissionTrace = runtime.getSubmissionTrace?.() ?? []
  return {
    buyAdmissionBlockReason,
    submissionTrace,
    ...createRuntimeScenarioSubmissionFailureReasonFacts({
      buyAdmissionBlockReason,
      submissionTrace,
    }),
  }
}

function createRuntimeScenarioOutput({
  runtime,
  data,
  submittedAction,
  submissionRejected = false,
  terminalSell = null,
  stopAdmissionChecks = null,
  submissionRecovery = null,
}) {
  const action = createRuntimeScenarioSubmittedAction({ submittedAction })
  const submittedOrders = (data.submittedOrders ?? []).map((order) => toScenarioOrder({
    order,
  }))
  const reservation = action
    ? runtime.seed.workflow.getReservedSellCycle({
        cycleId: action.cycleId,
      })
    : undefined
  const reservedSellCycle = reservation ? {
    clientOrderId: reservation.clientOrderId,
    cycleId: reservation.cycleId,
  } : null
  const submissionFailureState = createRuntimeScenarioSubmissionFailureState({
    runtime,
  })
  return {
    decision: data.decision ?? null,
    action,
    submitted: data.submitted === true,
    submissionRejected,
    submissionIntentAppendAttemptCount: runtime.operationalStateStore.getAppendAttemptCount("ORDER_SUBMISSION_INTENT"),
    submissionIntentRetryCount: Math.max(0, runtime.operationalStateStore.getAppendAttemptCount("ORDER_SUBMISSION_INTENT") - 1),
    submissionIntentCallbackCount: runtime.getSubmissionIntentCallbackCount(),
    submissionIntentValidationFailureCount: runtime.getSubmissionIntentValidationFailureCount(),
    submissionIntentFailureClass: runtime.getSubmissionIntentFailureClass(),
    submissionIntentRetrySafe: runtime.getSubmissionIntentRetrySafe(),
    stopFactAppended: runtime.operationalStateStore.getRecords().some((fact) =>
      fact.factType === "SAFETY_BLOCKER_RAISED"),
    buyAdmissionBlocked: runtime.stopWorkflow.isBuyAdmissionBlocked(),
    sellAdmissionBlocked: runtime.stopWorkflow.isSellAdmissionBlocked(),
    brokerSubmissionCallCount: runtime.getSubmissionCallCount(),
    priceBoundsCallCount: runtime.getPriceBoundsCallCount(),
    terminalSell,
    stopAdmissionChecks,
    submissionRecovery,
    filterRefreshCalls: runtime.getFilterRefreshCalls?.() ?? [],
    submittedOrders,
    reservedSellCycle,
    ...submissionFailureState,
    simulationFacts: runtime.operationalStateStore.getRecords().map((fact) => ({
      factId: fact.factId,
      factType: fact.factType,
      data: fact.data,
    })),
  }
}

function createRuntimeScenarioStopAdmissionBusinessState({ actual, expected }) {
  if (!expected) {
    return null
  }
  return Object.fromEntries(Object.keys(expected).map((key) => [
    key,
    actual?.[key],
  ]))
}

function createRuntimeScenarioSubmissionOutcomeBusinessFacts({
  output,
  hasSubmissionIntent,
  hasSubmissionOutcome,
}) {
  return {
    submissionOutcomePersistenceFailed: hasSubmissionIntent && !hasSubmissionOutcome,
    submissionOutcomeUnknown: output.simulationFacts.some((fact) =>
      fact.factType === "ORDER_SUBMISSION_OUTCOME" && fact.data?.outcome === "UNKNOWN"),
    submissionReservationFailure: hasSubmissionIntent && !hasSubmissionOutcome &&
      output.brokerSubmissionCallCount === 0 && output.reservedSellCycle === null,
  }
}

function createRuntimeScenarioDefiniteRejectionInitialBusinessFacts({ recovery }) {
  return {
    initialSubmissionRejected: recovery?.initialSubmissionRejected,
    initialRejectionHandled: recovery?.initialRejectionHandled,
    initialRejectionReasonCode: recovery?.initialRejectionReasonCode,
    initialErrorCode: recovery?.initialErrorCode,
    initialErrorMessage: recovery?.initialErrorMessage,
    initialSubmittedActionSide: recovery?.initialSubmittedActionSide,
    initialRejectionOutcomePersisted: recovery?.initialRejectionOutcomePersisted,
    initialSellPrice: recovery?.initialSellPrice,
    initialSellQuantity: recovery?.initialSellQuantity,
    reservationReleasedAfterRejection: recovery?.reservationReleasedAfterRejection,
  }
}

function createRuntimeScenarioDefiniteRejectionRetryBusinessFacts({
  recovery,
  retrySell,
}) {
  return {
    retryUsedNewClientOrderId: recovery?.retryUsedNewClientOrderId,
    retrySubmitted: recovery?.retrySubmitted,
    retrySellPrice: retrySell?.price,
    retrySellQuantity: retrySell?.quantity,
    retryMarketPrice: recovery?.retryMarketPrice,
    retryPreservedProfitableSellPrice: recovery?.retryPreservedProfitableSellPrice,
    retryPreservedPlannedSellQuantity: recovery?.retryPreservedPlannedSellQuantity,
    retryMarketPriceBelowProfitableSellFloor:
      recovery?.retryMarketPriceBelowProfitableSellFloor,
  }
}

function createRuntimeScenarioDefiniteRejectionBusinessFacts({ output }) {
  const recovery = output.submissionRecovery
  const retrySell = output.submittedOrders.find(({ side }) => side === "SELL")
  return {
    ...createRuntimeScenarioDefiniteRejectionInitialBusinessFacts({
      recovery,
    }),
    ...createRuntimeScenarioDefiniteRejectionRetryBusinessFacts({
      recovery,
      retrySell,
    }),
    filterRefreshCount: output.filterRefreshCalls.length,
    filterRefreshSymbols: output.filterRefreshCalls.map(({ symbol }) => symbol),
  }
}

function createRuntimeScenarioSubmissionIntentBusinessFacts({
  output,
  hasSubmissionIntent,
} = {}) {
  return {
    submissionIntentPersistenceFailed: !hasSubmissionIntent &&
      output.submissionIntentAppendAttemptCount > 0,
    submissionIntentValidationFailed: output.submissionIntentValidationFailureCount > 0,
    submissionIntentAppendAttemptCount: output.submissionIntentAppendAttemptCount,
    submissionIntentRetryCount: output.submissionIntentRetryCount,
    submissionIntentCallbackCount: output.submissionIntentCallbackCount,
    submissionIntentValidationFailureCount: output.submissionIntentValidationFailureCount,
    submissionIntentFailureClass: output.submissionIntentFailureClass,
    submissionIntentRetrySafe: output.submissionIntentRetrySafe,
    buyAdmissionBlockReason: output.buyAdmissionBlockReason,
    submissionFailureReasonHasHumanReadablePrefix: output.submissionFailureReasonHasHumanReadablePrefix,
    submissionFailureReasonIncludesFailureDetail: output.submissionFailureReasonIncludesFailureDetail,
    submissionFailureReasonIncludesValidationDetail: output.submissionFailureReasonIncludesValidationDetail,
    submissionFailureReasonIncludesUnknownOutcome: output.submissionFailureReasonIncludesUnknownOutcome,
    submissionFailureReasonValid: output.submissionFailureReasonValid,
  }
}

function createRuntimeScenarioSubmissionBusinessFacts({ output } = {}) {
  const hasSubmissionIntent = output.simulationFacts.some((fact) =>
    fact.factType === "ORDER_SUBMISSION_INTENT")
  const hasSubmissionOutcome = output.simulationFacts.some((fact) =>
    fact.factType === "ORDER_SUBMISSION_OUTCOME")
  const reservationClientOrderId = output.terminalSell?.clientOrderId ??
    output.reservedSellCycle?.clientOrderId
  return {
    decisionOutcome: output.decision?.outcome,
    actionSide: output.action?.side,
    actionQuantity: output.action?.quantity,
    submittedOrderCount: output.submittedOrders.length,
    reservationMatchesSubmittedOrder: reservationClientOrderId ===
      output.submittedOrders[0]?.clientOrderId,
    ...createRuntimeScenarioSubmissionIntentBusinessFacts({
      output,
      hasSubmissionIntent,
    }),
    ...createRuntimeScenarioSubmissionOutcomeBusinessFacts({
      output,
      hasSubmissionIntent,
      hasSubmissionOutcome,
    }),
    submissionRejected: output.submissionRejected,
    reservationRetained: output.reservedSellCycle !== null,
    reservationReleased: output.reservedSellCycle === null,
    brokerSubmissionCallCount: output.brokerSubmissionCallCount,
    priceBoundsCallCount: output.priceBoundsCallCount,
    stopFactAppended: output.stopFactAppended,
    buyAdmissionBlocked: output.terminalSell?.buyAdmissionBlocked ?? output.buyAdmissionBlocked,
    sellAdmissionBlocked: output.terminalSell?.sellAdmissionBlocked ?? output.sellAdmissionBlocked,
    ...createRuntimeScenarioDefiniteRejectionBusinessFacts({ output }),
  }
}

function createRuntimeScenarioTerminalOrderBusinessFacts({ terminalSell }) {
  return {
    terminalOrderStatus: terminalSell?.orderStatus,
    terminalCycleStatus: terminalSell?.cycleState?.status,
    terminalReconciled: terminalSell?.cycleState?.terminalReconciled ??
      terminalSell?.terminalReconciled,
    profitabilityEligible: terminalSell?.cycleState?.profitabilityEligible ??
      terminalSell?.profitabilityEligible,
    stagedSellFillCount: terminalSell?.stagedSellFillCount,
  }
}

function createRuntimeScenarioTerminalSafetyBusinessFacts({ terminalSell }) {
  return {
    eventWorkflowFailedClosed: terminalSell?.eventWorkflowFailedClosed,
    marketPaused: terminalSell?.marketPaused,
    terminalReconciliationFailed: terminalSell?.terminalReconciliationFailed,
    stopPersistenceFailed: terminalSell?.stopPersistenceFailed,
  }
}

function createRuntimeScenarioTerminalStateBusinessFacts({ terminalSell }) {
  return {
    ...createRuntimeScenarioTerminalOrderBusinessFacts({ terminalSell }),
    ...createRuntimeScenarioTerminalSafetyBusinessFacts({ terminalSell }),
  }
}

function createRuntimeScenarioPostFailureBusinessFacts({ terminalSell }) {
  return {
    postFailureBuyAdmissionBlocked: terminalSell?.postFailureBuyAdmissionBlocked,
    postFailureSellAdmissionBlocked: terminalSell?.postFailureSellAdmissionBlocked,
    postFailureSubmittedOrderCount: terminalSell?.postFailureSubmittedOrderCount,
    postFailureActionSubmitted: terminalSell?.postFailureActionSubmitted,
    retryAttemptBlocked: terminalSell?.retryAttemptBlocked,
    followUpBrokerSubmissionCallCount: terminalSell?.followUpBrokerSubmissionCallCount,
    originalReservationIdentityPreserved: terminalSell?.originalReservationIdentityPreserved,
  }
}

function createRuntimeScenarioTerminalBusinessFacts({ output: { terminalSell } }) {
  return {
    ...createRuntimeScenarioTerminalStateBusinessFacts({ terminalSell }),
    ...createRuntimeScenarioPostFailureBusinessFacts({ terminalSell }),
  }
}

function createRuntimeScenarioBusinessState({ scenario, output, assertions }) {
  const businessFacts = {
    scenarioId: scenario.id,
    productionAssertionsPass: assertions.every((assertion) => assertion.passed),
    orders: output.submittedOrders.map(({ side, price, quantity }) => ({
      side,
      price,
      quantity,
    })),
    buySubmissionCallCount: output.submittedOrders.filter(({ side }) => side === "BUY").length,
    sellSubmissionCallCount: output.submittedOrders.filter(({ side }) => side === "SELL").length,
    userDataQueueDrained: output.userDataQueueDrained,
    stopAdmissionChecks: createRuntimeScenarioStopAdmissionBusinessState({
      actual: output.stopAdmissionChecks,
      expected: scenario.then.stopAdmissionChecks,
    }),
    ...createRuntimeScenarioSubmissionBusinessFacts({ output }),
    ...createRuntimeScenarioTerminalBusinessFacts({ output }),
  }
  const businessState = {}
  for (const key of Object.keys(scenario.then)) {
    if (!Object.hasOwn(businessFacts, key)) {
      throw new TypeError(
        `Runtime scenario ${scenario.id} has no actual business-state projection for Then field "${key}".`,
      )
    }
    businessState[key] = businessFacts[key]
  }
  return Object.freeze(businessState)
}

function createDefiniteFilterRejectionInitialAssertions({ recovery, expected }) {
  return [
    createAssertion({
      name: "the first SELL submission is a definite exchange-filter rejection",
      actual: recovery.initialSubmissionRejected,
      expected: expected.initialSubmissionRejected,
    }),
    createAssertion({
      name: "the definite rejection is handled without entering unresolved STOP",
      actual: recovery.initialRejectionHandled,
      expected: expected.initialRejectionHandled,
    }),
    createAssertion({
      name: "the normalized rejection reason is preserved",
      actual: recovery.initialRejectionReasonCode,
      expected: expected.initialRejectionReasonCode,
    }),
    createAssertion({
      name: "the initial attempted action is the expected LPR SELL",
      actual: recovery.initialSubmittedActionSide,
      expected: expected.initialSubmittedActionSide,
    }),
    createAssertion({
      name: "the initial Binance filter rejection is preserved in diagnostics",
      actual: recovery.initialErrorMessage,
      expected: expected.initialErrorMessage,
    }),
    createAssertion({
      name: "the definite REJECTED submission outcome is durably recorded",
      actual: recovery.initialRejectionOutcomePersisted,
      expected: expected.initialRejectionOutcomePersisted,
    }),
    createAssertion({
      name: "the exact unacknowledged SELL reservation is released",
      actual: recovery.reservationReleasedAfterRejection,
      expected: expected.reservationReleasedAfterRejection,
    }),
    createAssertion({
      name: "the later evaluation uses a fresh client order identity",
      actual: recovery.retryUsedNewClientOrderId,
      expected: expected.retryUsedNewClientOrderId,
    }),
    createAssertion({
      name: "the later eligible evaluation submits the SELL",
      actual: recovery.retrySubmitted,
      expected: expected.retrySubmitted,
    }),
  ]
}

function createDefiniteFilterRejectionRetryAssertions({ output, recovery, expected }) {
  return [
    createAssertion({
      name: "the retried SELL preserves the independently calculated profitable price",
      actual: recovery.retryPreservedProfitableSellPrice,
      expected: expected.retryPreservedProfitableSellPrice,
    }),
    createAssertion({
      name: "the retried SELL preserves the exact planned quantity",
      actual: recovery.retryPreservedPlannedSellQuantity,
      expected: expected.retryPreservedPlannedSellQuantity,
    }),
    createAssertion({
      name: "the retry preserves the original market price instead of moving it to the SELL limit",
      actual: recovery.retryMarketPrice,
      expected: expected.retryMarketPrice,
    }),
    createAssertion({
      name: "the retry submits while market price remains below the profitable SELL floor",
      actual: recovery.retryMarketPriceBelowProfitableSellFloor,
      expected: expected.retryMarketPriceBelowProfitableSellFloor,
    }),
    createAssertion({
      name: "the definite rejection refreshes the rejected symbol's filters exactly once",
      actual: output.filterRefreshCalls.length,
      expected: expected.filterRefreshCount,
    }),
    createAssertion({
      name: "the filter refresh is scoped to the rejected symbol",
      actual: output.filterRefreshCalls.map(({ symbol }) => symbol),
      expected: expected.filterRefreshSymbols,
    }),
    createAssertion({
      name: "the retry creates exactly one acknowledged SELL",
      actual: output.submittedOrders.filter(({ side }) => side === "SELL").length,
      expected: expected.submittedOrderCount,
    }),
    createAssertion({
      name: "the broker sees one rejected attempt and one fresh accepted attempt",
      actual: output.brokerSubmissionCallCount,
      expected: expected.brokerSubmissionCallCount,
    }),
  ]
}

function createDefiniteFilterRejectionSafetyAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "a definite pre-acceptance filter rejection does not latch account STOP",
      actual: output.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "BUY admission remains available because no STOP was required",
      actual: output.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "SELL admission remains available after the fresh SELL acknowledgement",
      actual: output.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
  ]
}

function createDefiniteFilterRejectionRecoveryAssertions({ output, expected }) {
  const recovery = output.submissionRecovery ?? {}
  return [
    ...createDefiniteFilterRejectionInitialAssertions({
      recovery,
      expected,
    }),
    ...createDefiniteFilterRejectionRetryAssertions({
      output,
      recovery,
      expected,
    }),
    ...createDefiniteFilterRejectionSafetyAssertions({
      output,
      expected,
    }),
  ]
}

function createRejectedSellAssertions({
      output,
      expected,
    }) {
  return [
    createAssertion({
      name: "production SELL submitter observes the simulated broker rejection",
      actual: output.submissionRejected,
      expected: true,
    }),
    createAssertion({
      name: "rejected SELL does not fabricate an acknowledged order",
      actual: output.submittedOrders.length,
      expected: expected.submittedOrderCount,
    }),
    createAssertion({
      name: "production STOP workflow appends an account-scope blocker to the run-local store",
      actual: output.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "the rejected SELL reservation remains retained pending reconciliation",
      actual: output.reservedSellCycle !== null,
      expected: expected.reservationRetained,
    }),
  ]
}

function createSubmittedSellAssertions({
      output,
      expected,
    }) {
  return [
    createAssertion({
      name: "production LPR transition selects a SELL action",
      actual: output.decision?.outcome,
      expected: expected.decisionOutcome,
    }),
    createAssertion({
      name: "SELL action includes the configured recovery quantity and authorized legacy slice",
      actual: output.action?.side,
      expected: expected.actionSide,
    }),
    createAssertion({
      name: "SELL quantity preserves the canonical recovery and legacy quantities",
      actual: output.action?.quantity,
      expected: expected.actionQuantity,
    }),
    createAssertion({
      name: "simulation broker acknowledges exactly one order",
      actual: output.submittedOrders.length,
      expected: expected.submittedOrderCount,
    }),
    createAssertion({
      name: "sole SELL cycle reservation belongs to the acknowledged order",
      actual: output.reservedSellCycle?.clientOrderId === output.submittedOrders[0]?.clientOrderId,
      expected: expected.reservationMatchesSubmittedOrder,
    }),
  ]
}

function createPartialSellSafetyAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "production order-event workflow fails closed after terminal SELL",
      actual: output.terminalSell?.eventWorkflowFailedClosed,
      expected: expected.eventWorkflowFailedClosed,
    }),
    createAssertion({
      name: "run-local STOP fact persistence matches the scenario outcome",
      actual: output.terminalSell?.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "production order-event workflow pauses the affected market after terminal SELL STOP",
      actual: output.terminalSell?.marketPaused,
      expected: expected.marketPaused,
    }),
    createAssertion({
      name: "LPR BUY admission remains blocked after terminal SELL STOP",
      actual: output.terminalSell?.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "LPR SELL admission remains closed only while STOP persistence is unverified",
      actual: output.terminalSell?.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
    createAssertion({
      name: "the BUY admission gate remains blocked after terminal SELL STOP",
      actual: output.terminalSell?.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "terminal SELL releases the terminal order reservation after fill reconciliation",
      actual: output.reservedSellCycle === null,
      expected: expected.reservationReleased,
    }),
  ]
}

function createStopPersistenceFailureAssertions({ output, expected }) {
  if (expected.stopPersistenceFailed !== true) {
    return []
  }
  return [
    createAssertion({
      name: "the terminal workflow reports that durable account STOP could not be confirmed",
      actual: output.terminalSell?.stopPersistenceFailed,
      expected: true,
    }),
    createAssertion({
      name: "the production runtime keeps LPR BUY admission blocked after STOP persistence fails",
      actual: output.terminalSell?.postFailureBuyAdmissionBlocked,
      expected: expected.postFailureBuyAdmissionBlocked,
    }),
    createAssertion({
      name: "the production runtime keeps LPR SELL admission blocked after STOP persistence fails",
      actual: output.terminalSell?.postFailureSellAdmissionBlocked,
      expected: expected.postFailureSellAdmissionBlocked,
    }),
    createAssertion({
      name: "the production runtime submits no follow-up order after STOP persistence fails",
      actual: output.terminalSell?.postFailureSubmittedOrderCount,
      expected: 0,
    }),
    createAssertion({
      name: "the production runtime creates no follow-up order action",
      actual: output.terminalSell?.postFailureActionSubmitted,
      expected: false,
    }),
  ]
}

function createRuntimeScenarioSellSubmissionAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "production runtime selects the authorized SELL action",
      actual: output.decision?.outcome,
      expected: expected.decisionOutcome,
    }),
    createAssertion({
      name: "SELL action uses the approved side and quantity",
      actual: {
        side: output.action?.side,
        quantity: output.action?.quantity,
      },
      expected: {
        side: expected.actionSide,
        quantity: expected.actionQuantity,
      },
    }),
    createAssertion({
      name: "simulation broker acknowledges exactly one order",
      actual: output.submittedOrders.length,
      expected: expected.submittedOrderCount,
    }),
  ]
}

function createTerminalReconciliationPersistenceEvidenceAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "canonical SELL fill is staged once for reconciliation",
      actual: output.terminalSell?.stagedSellFillCount,
      expected: expected.stagedSellFillCount,
    }),
    createAssertion({
      name: "sole-SELL reservation remains held until reconciliation commits",
      actual: output.reservedSellCycle?.clientOrderId === output.terminalSell?.clientOrderId,
      expected: expected.reservationRetained,
    }),
    createAssertion({
      name: "terminal reconciliation exposes a durable persistence error",
      actual: typeof output.terminalSell?.terminalReconciliationError === "string" &&
        output.terminalSell.terminalReconciliationError.length > 0,
      expected: true,
    }),
  ]
}

function createTerminalReconciliationPersistenceFailureAssertions({ output, expected }) {
  return [
    ...createRuntimeScenarioSellSubmissionAssertions({
      output,
      expected,
    }),
    createAssertion({
      name: "terminal broker result remains FILLED after reconciliation persistence fails",
      actual: output.terminalSell?.orderStatus,
      expected: expected.terminalOrderStatus,
    }),
    createAssertion({
      name: "terminal reconciliation persistence failure is surfaced",
      actual: output.terminalSell?.terminalReconciliationFailed,
      expected: expected.terminalReconciliationFailed,
    }),
    createAssertion({
      name: "failed durable reconciliation is not reported as committed",
      actual: output.terminalSell?.terminalReconciled,
      expected: expected.terminalReconciled,
    }),
    createAssertion({
      name: "production order-event workflow fails closed after reconciliation persistence failure",
      actual: output.terminalSell?.eventWorkflowFailedClosed,
      expected: expected.eventWorkflowFailedClosed,
    }),
    createAssertion({
      name: "terminal reconciliation persistence failure latches an account STOP",
      actual: output.terminalSell?.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "terminal reconciliation persistence failure pauses the affected market",
      actual: output.terminalSell?.marketPaused,
      expected: expected.marketPaused,
    }),
    createAssertion({
      name: "LPR BUY admission remains blocked after terminal reconciliation persistence fails",
      actual: output.terminalSell?.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "durable LPR STOP leaves the first recovery SELL gate available",
      actual: output.terminalSell?.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
    createAssertion({
      name: "BUY admission remains blocked after terminal reconciliation persistence fails",
      actual: output.terminalSell?.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    ...createTerminalReconciliationPersistenceEvidenceAssertions({
      output,
      expected,
    }),
  ]
}

function createTerminalSellOrderIdentityAssertion({ output, expected }) {
  return createAssertion({
    name: "terminal SELL reconciliation references the same order acknowledged by the broker",
    actual: output.terminalSell?.clientOrderId === output.submittedOrders[0]?.clientOrderId,
    expected: expected.reservationMatchesSubmittedOrder,
  })
}

function createPartialSellAssertions({
      output,
      expected,
    }) {
  const assertions = expected.terminalReconciliationFailed === true
    ? createTerminalReconciliationPersistenceFailureAssertions({
      output,
      expected,
    })
    : createStandardPartialSellAssertions({
      output,
      expected,
    })
  return [
    createTerminalSellOrderIdentityAssertion({
      output,
      expected,
    }),
    ...assertions,
  ]
}

function createStandardPartialSellAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "production LPR transition selects a SELL action",
      actual: output.decision?.outcome,
      expected: expected.decisionOutcome,
    }),
    createAssertion({
      name: "SELL action includes the configured recovery quantity and authorized legacy slice",
      actual: output.action?.side,
      expected: expected.actionSide,
    }),
    createAssertion({
      name: "SELL quantity preserves the canonical recovery and legacy quantities",
      actual: output.action?.quantity,
      expected: expected.actionQuantity,
    }),
    createAssertion({
      name: "simulation broker acknowledges exactly one order",
      actual: output.submittedOrders.length,
      expected: expected.submittedOrderCount,
    }),
    createAssertion({
      name: "terminal SELL preserves the broker terminal status",
      actual: output.terminalSell?.orderStatus,
      expected: expected.terminalOrderStatus,
    }),
    createAssertion({
      name: "terminal SELL leaves the cycle unresolved",
      actual: output.terminalSell?.cycleState?.status,
      expected: expected.terminalCycleStatus,
    }),
    createAssertion({
      name: "terminal SELL is completely reconciled",
      actual: output.terminalSell?.cycleState?.terminalReconciled,
      expected: expected.terminalReconciled,
    }),
    createAssertion({
      name: "production order-event workflow stages the canonical SELL fill",
      actual: output.terminalSell?.stagedSellFillCount,
      expected: 1,
    }),
    createAssertion({
      name: "terminal SELL preserves its profitability result without closing an unresolved cycle",
      actual: output.terminalSell?.cycleState?.profitabilityEligible,
      expected: expected.profitabilityEligible,
    }),
    ...createPartialSellSafetyAssertions({
      output,
      expected,
    }),
    ...createStopPersistenceFailureAssertions({
      output,
      expected,
    }),
  ]
}

function createStopReasonAssertions({ output, expected }) {
  if (expected.stopFactAppended !== true) {
    return []
  }
  return [
    createAssertion({
      name: "every latched LPR account STOP exposes a human-readable REASON",
      actual: output.buyAdmissionBlockReason?.startsWith("REASON: ") === true,
      expected: true,
    }),
  ]
}

function createStopAdmissionAssertions({ output, expected }) {
  if (!expected.stopAdmissionChecks) {
    return []
  }
  return [
    createAssertion({
      name: "latched STOP permits an otherwise eligible first recovery SELL",
      actual: output.stopAdmissionChecks?.sellActionSide,
      expected: expected.stopAdmissionChecks.sellActionSide,
    }),
    createAssertion({
      name: "the STOP remains latched after the eligible SELL is submitted",
      actual: output.stopAdmissionChecks?.stopStateStatus,
      expected: expected.stopAdmissionChecks.stopStateStatus,
    }),
    createAssertion({
      name: "durable LPR STOP leaves SELL admission available",
      actual: output.stopAdmissionChecks?.sellAdmissionBlocked,
      expected: expected.stopAdmissionChecks.sellAdmissionBlocked,
    }),
    createAssertion({
      name: "the BUY policy remains gated while eligible SELLs are allowed",
      actual: output.stopAdmissionChecks?.buyAdmissionBlocked,
      expected: expected.stopAdmissionChecks.buyAdmissionBlocked,
    }),
  ]
}

function createSubmissionIntentValidationFailureAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "deterministic ownership validation is invoked exactly once",
      actual: output.submissionIntentCallbackCount,
      expected: expected.submissionIntentCallbackCount,
    }),
    createAssertion({
      name: "the invalid ownership is classified as validation",
      actual: output.submissionIntentFailureClass,
      expected: expected.submissionIntentFailureClass,
    }),
    createAssertion({
      name: "deterministic ownership validation is not marked retry-safe",
      actual: output.submissionIntentRetrySafe,
      expected: false,
    }),
    createAssertion({
      name: "the invalid ownership validation callback is counted exactly once",
      actual: output.submissionIntentValidationFailureCount,
      expected: expected.submissionIntentValidationFailureCount,
    }),
    createAssertion({
      name: "validation rejects before any durable intent append",
      actual: output.submissionIntentAppendAttemptCount,
      expected: expected.submissionIntentAppendAttemptCount,
    }),
    createAssertion({
      name: "deterministic validation failure is not retried",
      actual: output.submissionIntentRetryCount,
      expected: expected.submissionIntentRetryCount,
    }),
    createAssertion({
      name: "validation failure prevents broker placement and SELL reservation",
      actual: output.brokerSubmissionCallCount === 0 && output.reservedSellCycle === null,
      expected: true,
    }),
    createAssertion({
      name: "validation STOP and submission diagnostics expose a human-readable REASON and the actual ownership mismatch",
      actual: output.submissionFailureReasonHasHumanReadablePrefix &&
        output.submissionFailureReasonIncludesValidationDetail,
      expected: expected.submissionFailureReasonValid,
    }),
    createAssertion({
      name: "deterministic validation failure latches account STOP and blocks BUY admission",
      actual: output.stopFactAppended && output.buyAdmissionBlocked,
      expected: true,
    }),
    createAssertion({
      name: "durable STOP does not close the independent recovery SELL admission gate",
      actual: output.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
  ]
}

function createSubmissionIntentFailureIdentityAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "production SELL submitter reports failed durable intent before broker placement",
      actual: output.submissionRejected,
      expected: expected.submissionRejected,
    }),
    createAssertion({
      name: "simulated broker is never called when submission intent persistence fails",
      actual: output.brokerSubmissionCallCount,
      expected: expected.brokerSubmissionCallCount,
    }),
    createAssertion({
      name: "no broker acknowledgement is fabricated after intent persistence failure",
      actual: output.submittedOrders.length,
      expected: expected.submittedOrderCount,
    }),
    createAssertion({
      name: "a typed storage error returned by the append boundary remains classified as persistence",
      actual: output.submissionIntentFailureClass,
      expected: expected.submissionIntentFailureClass,
    }),
    createAssertion({
      name: "transient append failure is explicitly marked retry-safe but STOP prevents automatic retry",
      actual: output.submissionIntentRetrySafe,
      expected: expected.submissionIntentRetrySafe,
    }),
    createAssertion({
      name: "durable intent persistence failure is attempted exactly once and is never retried",
      actual: output.submissionIntentAppendAttemptCount,
      expected: expected.submissionIntentAppendAttemptCount,
    }),
    createAssertion({
      name: "durable intent persistence failure does not retry with a new or duplicate client-order identity",
      actual: output.submissionIntentRetryCount,
      expected: expected.submissionIntentRetryCount,
    }),
  ]
}

function createSubmissionIntentFailureStopAssertions({ output, expected }) {
  return [
    createAssertion({
      name: "the STOP exposes the actual persistence failure as a human-readable REASON",
      actual: output.buyAdmissionBlockReason?.startsWith("REASON: ") === true &&
        output.buyAdmissionBlockReason.includes("Simulated SELL submission-intent persistence failure"),
      expected: expected.submissionFailureReasonValid,
    }),
    createAssertion({
      name: "unresolved SELL submission latches the run-local account STOP",
      actual: output.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "SELL cycle reservation is not created before durable intent succeeds",
      actual: output.reservedSellCycle !== null,
      expected: expected.reservationRetained,
    }),
    createAssertion({
      name: "LPR BUY admission remains blocked after intent persistence failure",
      actual: output.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "durable LPR STOP leaves the first recovery SELL gate available after intent failure",
      actual: output.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
  ]
}

function createSubmissionIntentPersistenceFailureAssertions({
  output,
  expected,
} = {}) {
  return [
    ...createSubmissionIntentFailureIdentityAssertions({
      output,
      expected,
    }),
    ...createSubmissionIntentFailureStopAssertions({
      output,
      expected,
    }),
  ]
}

function createSubmissionOutcomePersistenceFailureAssertions({
      output,
      expected,
    }) {
  return [
    createAssertion({
      name: "production submitter fails closed when acknowledged outcome persistence fails",
      actual: output.submissionRejected,
      expected: expected.submissionRejected,
    }),
    createAssertion({
      name: "simulated broker is called exactly once before outcome persistence fails",
      actual: output.brokerSubmissionCallCount,
      expected: expected.brokerSubmissionCallCount,
    }),
    createAssertion({
      name: "durable submission intent exists before broker placement",
      actual: output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_INTENT"),
      expected: true,
    }),
    createAssertion({
      name: "failed submission outcome is not published as a durable fact",
      actual: output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_OUTCOME"),
      expected: false,
    }),
    createAssertion({
      name: "account STOP persistence matches the injected submission-outcome failure scenario",
      actual: output.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "sole-SELL reservation remains retained while broker outcome is unresolved",
      actual: output.reservedSellCycle !== null,
      expected: expected.reservationRetained,
    }),
    createAssertion({
      name: "LPR BUY admission remains blocked after outcome persistence failure",
      actual: output.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "durable LPR STOP leaves the first recovery SELL gate available after outcome failure",
      actual: output.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
  ]
}

function createBrokerPlacementExceptionAssertions({
      output,
      expected,
    }) {
  return [
    createAssertion({
      name: "broker placement exception is classified as an unresolved submission",
      actual: output.submissionRejected,
      expected: expected.submissionRejected,
    }),
    createAssertion({
      name: "simulated broker was called once before transport failure",
      actual: output.brokerSubmissionCallCount,
      expected: expected.brokerSubmissionCallCount,
    }),
    createAssertion({
      name: "durable intent exists before the broker transport exception",
      actual: output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_INTENT"),
      expected: true,
    }),
    createAssertion({
      name: "unknown broker outcome is durably classified as UNKNOWN",
      actual: output.simulationFacts.some((fact) =>
        fact.factType === "ORDER_SUBMISSION_OUTCOME" && fact.data?.outcome === "UNKNOWN"),
      expected: true,
    }),
    createAssertion({
      name: "account STOP is durably latched after unknown broker outcome",
      actual: output.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "sole-SELL reservation remains retained pending broker reconciliation",
      actual: output.reservedSellCycle !== null,
      expected: expected.reservationRetained,
    }),
    createAssertion({
      name: "LPR BUY admission remains blocked after broker transport failure",
      actual: output.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "durable LPR STOP leaves the first recovery SELL gate available after broker transport failure",
      actual: output.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
  ]
}

function createSubmissionReservationFailureAssertions({
      output,
      expected,
    }) {
  return [
    createAssertion({
      name: "sole-SELL reservation callback failure is surfaced without successful submission",
      actual: output.submissionRejected,
      expected: expected.submissionRejected,
    }),
    createAssertion({
      name: "durable SELL intent is recorded before reservation callback",
      actual: output.simulationFacts.some((fact) => fact.factType === "ORDER_SUBMISSION_INTENT"),
      expected: true,
    }),
    createAssertion({
      name: "broker is never invoked when sole-SELL reservation fails",
      actual: output.brokerSubmissionCallCount,
      expected: expected.brokerSubmissionCallCount,
    }),
    createAssertion({
      name: "failed reservation callback does not create a SELL cycle reservation",
      actual: output.reservedSellCycle !== null,
      expected: expected.reservationRetained,
    }),
    createAssertion({
      name: "reservation failure latches account STOP",
      actual: output.stopFactAppended,
      expected: expected.stopFactAppended,
    }),
    createAssertion({
      name: "LPR BUY admission remains blocked after reservation failure",
      actual: output.buyAdmissionBlocked,
      expected: expected.buyAdmissionBlocked,
    }),
    createAssertion({
      name: "durable LPR STOP leaves the first recovery SELL gate available after reservation failure",
      actual: output.sellAdmissionBlocked,
      expected: expected.sellAdmissionBlocked,
    }),
  ]
}

function createRetryAttemptAssertions({ output, expected }) {
  if (expected.retryAttemptBlocked !== true) {
    return []
  }
  return [
    createAssertion({
      name: "a repeated runtime evaluation is blocked while the original SELL outcome is unresolved",
      actual: output.terminalSell?.retryAttemptBlocked,
      expected: true,
    }),
    createAssertion({
      name: "the repeated evaluation does not make a second broker placement call",
      actual: output.terminalSell?.followUpBrokerSubmissionCallCount,
      expected: expected.followUpBrokerSubmissionCallCount,
    }),
    createAssertion({
      name: "the original SELL reservation identity remains unchanged after the blocked retry",
      actual: output.terminalSell?.originalReservationIdentityPreserved,
      expected: true,
    }),
  ]
}

function createPrimaryRuntimeScenarioAssertions({ output, expected } = {}) {
  if (expected.submissionReservationFailure === true) {
    return createSubmissionReservationFailureAssertions({
      output,
      expected,
    })
  }
  if (expected.submissionOutcomeUnknown === true) {
    return createBrokerPlacementExceptionAssertions({
      output,
      expected,
    })
  }
  if (expected.submissionOutcomePersistenceFailed === true) {
    return createSubmissionOutcomePersistenceFailureAssertions({
      output,
      expected,
    })
  }
  if (expected.submissionIntentValidationFailed === true) {
    return createSubmissionIntentValidationFailureAssertions({
      output,
      expected,
    })
  }
  if (expected.submissionIntentPersistenceFailed === true) {
    return createSubmissionIntentPersistenceFailureAssertions({
      output,
      expected,
    })
  }
  if (expected.initialRejectionHandled === true) {
    return createDefiniteFilterRejectionRecoveryAssertions({
      output,
      expected,
    })
  }
  if (expected.submissionRejected === true) {
    return createRejectedSellAssertions({
      output,
      expected,
    })
  }
  if (expected.terminalOrderStatus) {
    return createPartialSellAssertions({
      output,
      expected,
    })
  }
  return createSubmittedSellAssertions({
    output,
    expected,
  })
}

function createRuntimeScenarioAssertions({ output, expected } = {}) {
  return [
    ...createPrimaryRuntimeScenarioAssertions({
      output,
      expected,
    }),
    ...createRetryAttemptAssertions({
      output,
      expected,
    }),
    ...createStopAdmissionAssertions({
      output,
      expected,
    }),
    ...createStopReasonAssertions({
      output,
      expected,
    }),
  ]
}

function createRuntimeScenarioEvaluationTrace({
      runtime,
      effectiveInput,
      output,
    }) {
  return {
    id: "runtime-1",
    kind: "production-runtime",
    label: "Evaluate production Legacy Position Reducer runtime transition",
    inputs: {
      symbol: runtime.market.symbol,
      marketPrice: effectiveInput.marketPrice,
      config: runtime.pairConfig,
      marketMetadata: {
        source: runtime.marketMetadata.source,
        orderType: runtime.marketMetadata.orderType,
        tradingRules: runtime.marketMetadata.tradingRules.constraints.map((rule) => ({
          type: rule.type,
          status: rule.status,
          amount: rule.value.amount,
        })),
      },
    },
    outputs: output.decision,
    source: "createLegacyPositionReducerRuntimeDispatch",
  }
}

function createRuntimeScenarioFillTraceStep({ runtime }) {
  return {
    id: "fill-1",
    kind: "accounting",
    label: "Seed canonical recovery BUY Fill into production accounting workflow",
    inputs: {
      tradeId: runtime.seed.fill.tradeId,
      quantity: runtime.seed.fill.quantity.amount,
      price: runtime.seed.fill.price.amount,
      quoteQuantity: runtime.seed.fill.quoteQuantity.amount,
    },
    outputs: {
      recoveryBuyApplied: true,
      recoveryPositionId: "rs-scenario-position-1",
    },
    source: "createLegacyPositionReducerAccountingWorkflow.applyBuyFill",
  }
}

function createRuntimeScenarioStopTraceStep({ output }) {
  return {
    id: "stop-1",
    kind: "safety-stop",
    label: "Production STOP workflow latches an account blocker after unresolved SELL submission",
    outputs: {
      stopFactAppended: output.stopFactAppended,
      reservedSellCycle: output.reservedSellCycle,
    },
    source: "createLegacyPositionReducerStopWorkflow.latch",
  }
}

function createRuntimeScenarioTerminalTraceStep({ output }) {
  return {
    id: "terminal-1",
    kind: "order-lifecycle",
    label: "Reconcile a terminal SELL through production order-event and accounting workflows",
    inputs: {
      orderStatus: output.terminalSell.orderStatus,
      executedQuantity: output.terminalSell.executedQuantity,
    },
    outputs: {
      cycleStatus: output.terminalSell.cycleState?.status,
      terminalReconciled: output.terminalSell.cycleState?.terminalReconciled,
      profitabilityEligible: output.terminalSell.profitabilityEligible,
      eventFillStaged: output.terminalSell.eventFillStaged,
      eventWorkflowFailedClosed: output.terminalSell.eventWorkflowFailedClosed,
      stopPersistenceFailed: output.terminalSell.stopPersistenceFailed,
      buyAdmissionBlocked: output.terminalSell.buyAdmissionBlocked,
      sellAdmissionBlocked: output.terminalSell.sellAdmissionBlocked,
      marketPaused: output.terminalSell.marketPaused,
      pauseReasons: output.terminalSell.pauseReasons,
    },
    source: "makeOrderEventWorkflow.processUserDataEventTransition → createLegacyPositionReducerAccountingWorkflow.reconcileTerminalMixedSell",
  }
}

function createRuntimeScenarioRetryTraceStep({ output }) {
  return {
    id: "retry-1",
    kind: "safety-stop",
    label: "Repeat the production evaluation while the original SELL outcome is unresolved",
    outputs: {
      retryAttemptBlocked: output.terminalSell.retryAttemptBlocked,
      followUpBrokerSubmissionCallCount: output.terminalSell.followUpBrokerSubmissionCallCount,
      originalReservationIdentityPreserved: output.terminalSell.originalReservationIdentityPreserved,
    },
    source: "createLegacyPositionReducerRuntimeDispatch",
  }
}

function createRuntimeScenarioStopAdmissionTraceStep({ output }) {
  return {
    id: "stop-admission-1",
    kind: "safety-stop",
    label: "Verify STOP remains active while an eligible first recovery SELL is submitted",
    outputs: output.stopAdmissionChecks,
    source: "createLegacyPositionReducerRuntimeEvaluator",
  }
}

function createRuntimeScenarioSubmissionTraceStep({ output }) {
  return {
    id: "submission-trace-1",
    kind: "diagnostic",
    label: "Capture complete LPR order-submission and dynamic price-bound decisions",
    outputs: output.submissionTrace,
    source: "createLegacyPositionReducerOrderSubmitter",
  }
}

function createRuntimeScenarioTrace({ runtime, effectiveInput, output, assertions }) {
  const steps = [
    {
      id: "input-1",
      kind: "input",
      label: `Simulated ${runtime.market.symbol} market price`,
      inputs: effectiveInput,
      source: "deterministic-simulation-fixture",
    },
    createRuntimeScenarioFillTraceStep({ runtime }),
    createRuntimeScenarioEvaluationTrace({
      runtime,
      effectiveInput,
      output,
    }),
    {
      id: "broker-1",
      kind: "simulated-broker",
      label: "Attempt the production SELL intent through the run-local simulated broker",
      inputs: output.action,
      outputs: {
        submittedOrders: output.submittedOrders,
        brokerSubmissionCallCount: output.brokerSubmissionCallCount,
      },
      source: "createLegacyPositionReducerOrderSubmitter",
    },
  ]
  if (output.submissionRecovery) {
    steps.push({
      id: "definite-rejection-recovery-1",
      kind: "order-lifecycle",
      label: "Release the exact never-accepted SELL reservation and retry only with a fresh client order ID",
      outputs: output.submissionRecovery,
      source: "createLegacyPositionReducerOrderSubmitter → createLegacyPositionReducerAccountingWorkflow",
    })
  }
  if (output.submissionRejected && !output.submissionRecovery) {
    steps.push(createRuntimeScenarioStopTraceStep({ output }))
  }
  if (output.terminalSell?.orderStatus) {
    steps.push(createRuntimeScenarioTerminalTraceStep({ output }))
  }
  if (output.terminalSell?.retryAttemptBlocked !== undefined) {
    steps.push(createRuntimeScenarioRetryTraceStep({ output }))
  }
  if (output.stopAdmissionChecks) {
    steps.push(createRuntimeScenarioStopAdmissionTraceStep({ output }))
  }
  if (output.submissionTrace.length > 0) {
    steps.push(createRuntimeScenarioSubmissionTraceStep({ output }))
  }
  steps.push({
    id: "assertions-1",
    kind: "assertion",
    label: "Compare production execution with scenario expectations",
    outputs: assertions,
  })
  return steps
}

function resolveRuntimeScenarioInput({ scenarioId, input, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const scenario = legacyPositionReducerScenarioRegistry.find((item) =>
    item.id === scenarioId && ["LPR-RUNTIME", "RS-RUNTIME", "RS-007"].includes(item.family))
  if (!scenario) {
    throw new TypeError(`Unsupported production Legacy Position Reducer runtime scenario: ${scenarioId}`)
  }
  const effectiveInput = validateScenarioInput({
    schema: scenario.inputSchema,
    defaults: scenario.input,
    input,
  })
  if (compareDecimal({
    left: effectiveInput.marketPrice,
    right: "0",
  }) <= 0) {
    throw new RangeError("Scenario marketPrice must be greater than zero")
  }
  return {
    scenario,
    effectiveInput,
  }
}

function isRuntimeScenarioExpectedSubmissionFailure({ scenarioId }) {
  return [
    "RS-RUNTIME-SELL-REJECTION-001",
    "RS-RUNTIME-SELL-INTENT-PERSISTENCE-FAILURE-001",
    "RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001",
    "RS-007-002",
    "RS-RUNTIME-SELL-OUTCOME-PERSISTENCE-FAILURE-001",
    "RS-007-003",
    "RS-RUNTIME-SELL-OUTCOME-AND-STOP-PERSISTENCE-FAILURE-001",
    "RS-RUNTIME-SELL-BROKER-EXCEPTION-001",
    "RS-007-001",
    "RS-RUNTIME-SELL-RESERVATION-FAILURE-001",
    "RS-007-004",
  ].includes(scenarioId)
}

function createRuntimeScenarioDefiniteRejectionInitialFacts({
  initial,
  initialReservation,
  initialClientOrderId,
  initialSimulationFacts,
}) {
  const initialRejectionOutcomeFacts = initialSimulationFacts
    .filter((fact) => fact.factType === "ORDER_SUBMISSION_OUTCOME")
    .map((fact) => ({
      clientOrderId: fact.data?.clientOrderId,
      outcome: fact.data?.outcome,
    }))
  return {
    initialSubmissionRejected: initial.submissionRejected,
    initialRejectionHandled: initial.rejectionHandled,
    initialRejectionReasonCode: initial.data.reasonCode ?? initial.errors[0]?.code ?? null,
    initialErrorCode: initial.data.reasonCode ?? initial.errors[0]?.code ?? null,
    initialErrorMessage: initial.data.errorMessage ?? initial.errors[0]?.message ?? null,
    initialSubmittedActionSide: initial.submittedAction?.side ?? null,
    initialRejectionOutcomePersisted: initialRejectionOutcomeFacts.some((fact) =>
      fact.clientOrderId === initialClientOrderId && fact.outcome === "REJECTED"),
    initialRejectionOutcomeFacts,
    initialSellPrice: initial.submittedAction?.price,
    initialSellQuantity: initial.submittedAction?.quantity,
    reservationReleasedAfterRejection: initialReservation === undefined,
  }
}

function createRuntimeScenarioDefiniteRejectionRetryFacts({
  initial,
  retry,
  initialClientOrderIds,
  clientOrderIds,
  retryMarketPrice,
}) {
  const initialSellPrice = initial.submittedAction?.price
  const initialSellQuantity = initial.submittedAction?.quantity
  return {
    retryUsedNewClientOrderId: initialClientOrderIds.length > 0 &&
      clientOrderIds.length === initialClientOrderIds.length + 1 &&
      clientOrderIds.at(-1) !== initialClientOrderIds.at(-1),
    retrySubmitted: retry.data.submitted === true &&
      retry.submittedAction?.side === "SELL",
    retryMarketPrice,
    retrySellPrice: retry.submittedAction?.price,
    retrySellQuantity: retry.submittedAction?.quantity,
    retryPreservedProfitableSellPrice: initialSellPrice !== undefined &&
      retry.submittedAction?.price === initialSellPrice,
    retryPreservedPlannedSellQuantity: initialSellQuantity !== undefined &&
      retry.submittedAction?.quantity === initialSellQuantity,
    retryMarketPriceBelowProfitableSellFloor: retryMarketPrice !== undefined &&
      initialSellPrice !== undefined &&
      compareDecimal({ left: retryMarketPrice,
      right: initialSellPrice }) < 0,
  }
}

async function executeRuntimeScenarioDefiniteFilterRejectionRecovery({
  runtime,
  effectiveInput,
}) {
  const initial = await executeRuntimeScenarioDispatch({
    runtime,
    effectiveInput,
    expectRejection: true,
  })
  const { cycleId } = initial.submittedAction ?? {}
  const initialReservation = runtime.seed.workflow.getReservedSellCycle({ cycleId })
  const initialClientOrderIds = runtime.getSubmittedClientOrderIds()
  const initialClientOrderId = initialClientOrderIds.at(-1)
  const initialSimulationFacts = runtime.operationalStateStore.getRecords()
  const retryMarketPrice = effectiveInput.marketPrice
  const retry = await executeRuntimeScenarioDispatch({
    runtime,
    effectiveInput,
    marketPrice: retryMarketPrice,
  })
  const clientOrderIds = runtime.getSubmittedClientOrderIds()
  return {
    execution: retry,
    stopAdmissionChecks: null,
    submissionRecovery: {
      ...createRuntimeScenarioDefiniteRejectionInitialFacts({
        initial,
        initialReservation,
        initialClientOrderId,
        initialSimulationFacts,
      }),
      ...createRuntimeScenarioDefiniteRejectionRetryFacts({
        initial,
        retry,
        initialClientOrderIds,
        clientOrderIds,
        retryMarketPrice,
      }),
    },
  }
}

async function executeRuntimeScenarioDefaultAdmission({ runtime, scenarioId, effectiveInput }) {
  const execution = await executeRuntimeScenarioDispatch({
    runtime,
    effectiveInput,
    expectRejection: isRuntimeScenarioExpectedSubmissionFailure({
      scenarioId,
    }),
  })
  return {
    execution,
    stopAdmissionChecks: null,
  }
}

async function executeRuntimeScenarioStopAdmission({ runtime, effectiveInput }) {
  const stopResult = await runtime.stopWorkflow.latch({
    explanation: "REASON: Scenario verifies that STOP blocks new BUY spending but permits an eligible first recovery SELL; BUY admission remains blocked until operator reconciliation.",
  })
  if (stopResult?.ok !== true || stopResult.data?.durable !== true) {
    throw stopResult?.errors?.[0] ??
      new Error("Scenario STOP could not be persisted in the run-local store")
  }
  const execution = await executeRuntimeScenarioDispatch({
    runtime,
    effectiveInput,
  })
  const stopAdmissionChecks = {
    sellActionSide: execution.submittedAction?.side ?? null,
    stopStateStatus: (await runtime.stopWorkflow.getState()).status,
    buyAdmissionBlocked: runtime.stopWorkflow.isBuyAdmissionBlocked(),
    sellAdmissionBlocked: runtime.stopWorkflow.isSellAdmissionBlocked(),
  }
  return {
    execution,
    stopAdmissionChecks,
  }
}

async function executeRuntimeScenarioAdmission({ runtime, scenarioId, effectiveInput }) {
  if (scenarioId === "RS-RUNTIME-SELL-DEFINITE-FILTER-REJECTION-001") {
    return executeRuntimeScenarioDefiniteFilterRejectionRecovery({
      runtime,
      effectiveInput,
    })
  }
  if (scenarioId !== "RS-RUNTIME-STOP-BLOCK-BUY-ALLOW-SELL-001") {
    return executeRuntimeScenarioDefaultAdmission({
      runtime,
      scenarioId,
      effectiveInput,
    })
  }
  return executeRuntimeScenarioStopAdmission({
    runtime,
    effectiveInput,
  })
}

async function executeRuntimeScenarioRetryAttempt({
      runtime,
      effectiveInput,
      execution,
    }) {
  const cycleId = execution.submittedAction?.cycleId
  const reservationBeforeRetry = runtime.seed.workflow.getReservedSellCycle({ cycleId })
  const followUp = await executeRuntimeScenarioDispatch({
    runtime,
    effectiveInput,
    expectBlocked: true,
  })
  const reservationAfterRetry = runtime.seed.workflow.getReservedSellCycle({ cycleId })
  return {
    retryAttemptBlocked: !followUp.submittedAction &&
      (followUp.data.submittedOrders?.length ?? 0) === 0,
    followUpBrokerSubmissionCallCount: runtime.getSubmissionCallCount(),
    originalReservationIdentityPreserved: Boolean(reservationBeforeRetry?.clientOrderId) &&
      reservationBeforeRetry.clientOrderId === reservationAfterRetry?.clientOrderId,
  }
}

async function executeRuntimeScenarioStopPersistenceFailure({
    runtime,
    effectiveInput,
    execution,
  }) {
  const terminalSell = await reconcileRuntimeScenarioFilledSell({
    runtime,
    execution,
    stopPersistenceFailure: true,
  })
  const followUp = await executeRuntimeScenarioDispatch({
    runtime,
    effectiveInput: {
      ...effectiveInput,
      marketPrice: "9",
    },
    expectBlocked: true,
  })
  return {
    ...terminalSell,
    postFailureBuyAdmissionBlocked: runtime.stopWorkflow.isBuyAdmissionBlocked(),
    postFailureSellAdmissionBlocked: runtime.stopWorkflow.isSellAdmissionBlocked(),
    postFailureSubmittedOrderCount: followUp.data.submittedOrders?.length ?? 0,
    postFailureActionSubmitted: Boolean(followUp.submittedAction),
  }
}

async function executeRuntimeScenarioTerminalSell({ runtime, scenarioId, effectiveInput, execution }) {
  if (scenarioId === "RS-007-001") {
    return executeRuntimeScenarioRetryAttempt({
      runtime,
      effectiveInput,
      execution,
    })
  }
  if (scenarioId === "RS-RUNTIME-SELL-PARTIAL-CANCEL-001") {
    return reconcileRuntimeScenarioPartialSell({
      runtime,
      execution,
    })
  }
  if (scenarioId === "RS-RUNTIME-SELL-FILLED-UNDER-TARGET-001") {
    return reconcileRuntimeScenarioFilledSell({
      runtime,
      execution,
    })
  }
  if (scenarioId === "RS-RUNTIME-SELL-TERMINAL-RECONCILIATION-PERSISTENCE-FAILURE-001") {
    return reconcileRuntimeScenarioFilledSell({
      runtime,
      execution,
      terminalReconciliationPersistenceFailure: true,
    })
  }
  if (scenarioId !== "RS-RUNTIME-SELL-STOP-PERSISTENCE-FAILURE-001") {
    return null
  }
  return executeRuntimeScenarioStopPersistenceFailure({
    runtime,
    effectiveInput,
    execution,
  })
}

async function executeRuntimeScenario({ scenarioId, effectiveInput, signal }) {
  const runtime = await createRuntimeScenarioContext({
    scenarioId,
    effectiveInput,
  })
  const {
    execution,
    stopAdmissionChecks,
    submissionRecovery,
  } = await executeRuntimeScenarioAdmission({
    runtime,
    scenarioId,
    effectiveInput,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const terminalSell = await executeRuntimeScenarioTerminalSell({
    runtime,
    scenarioId,
    effectiveInput,
    execution,
  })
  return {
    runtime,
    execution,
    terminalSell,
    stopAdmissionChecks,
    submissionRecovery,
  }
}

function createRuntimeScenarioResult({
  runId,
  scenario,
  effectiveInput,
  execution,
  runtime,
  terminalSell,
  stopAdmissionChecks,
  submissionRecovery,
}) {
  const output = createRuntimeScenarioOutput({
    runtime,
    data: execution.data,
    submittedAction: execution.submittedAction,
    submissionRejected: execution.submissionRejected,
    terminalSell,
    stopAdmissionChecks,
    submissionRecovery,
  })
  const expected = scenario.then
  const assertions = createRuntimeScenarioAssertions({
    output,
    expected,
  })
  const businessState = createRuntimeScenarioBusinessState({
    scenario,
    output,
    assertions,
  })
  const trace = createRuntimeScenarioTrace({
    runtime,
    effectiveInput,
    output,
    assertions,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: scenario.id,
    scenarioName: scenario.name,
    input: effectiveInput,
    output: Object.freeze(output),
    businessState,
    expected: Object.freeze(expected),
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze(trace.map((step) => Object.freeze(step))),
    diagnostics: Object.freeze([]),
    source: "production-runtime-evaluator",
  })
}

export async function executeLegacyPositionReducerRuntimeScenario({
  runId,
  scenarioId = "RS-RUNTIME-SELL-DISPATCH-001",
  input,
  signal,
}) {
  const { scenario, effectiveInput } = resolveRuntimeScenarioInput({
    scenarioId,
    input,
    signal,
  })
  const {
    runtime,
    execution,
    terminalSell,
    stopAdmissionChecks,
    submissionRecovery,
  } = await executeRuntimeScenario({
    runId,
    scenarioId,
    effectiveInput,
    signal,
  })
  return createRuntimeScenarioResult({
    runId,
    scenario,
    effectiveInput,
    execution,
    runtime,
    terminalSell,
    stopAdmissionChecks,
    submissionRecovery,
  })
}

// Historical runtime executor export retained for existing scenario consumers.
export const executeRecoverySellerRuntimeScenario = executeLegacyPositionReducerRuntimeScenario
