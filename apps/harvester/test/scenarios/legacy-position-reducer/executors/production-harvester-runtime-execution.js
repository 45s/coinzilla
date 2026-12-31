import { isDeepStrictEqual } from "node:util"
import {
  CanonicalOrder,
  Fill,
  Money,
  Quantity,
} from "../../../bootstrap/broker-test-support.js"
import { Commission } from "@coinzilla/entities"
import {
  addDecimal,
  compareDecimal,
  multiplyDecimal,
  percentageToRate,
  subtractDecimal,
} from "@coinzilla/utils"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { evaluateScenarioGraphGuard } from "../../../../src/application/scenario-runner/evaluate-scenario-graph-guard.js"

const GRAPH_MARKET_TICK_INTERVAL_MS = 1_000

function createBookTicker({ symbol, price, priceIncrement, timestamp }) {
  return {
    symbol,
    bestBidPrice: subtractDecimal({
      left: price,
      right: priceIncrement,
    }),
    bestBidQuantity: "1000",
    bestAskPrice: addDecimal({
      left: price,
      right: priceIncrement,
    }),
    bestAskQuantity: "1000",
    timestamp,
  }
}

export function evaluateLegacyPositionReducerProductionGraphGuard({
  guard,
  input,
  context,
}) {
  const scenarioContext = context?.scenarioContext
  const orders = scenarioContext
    ? projectLegacyPositionReducerGraphOrders({ scenarioContext })
    : []
  const buyOrder = findScenarioOrder({
    scenarioContext,
    side: "BUY",
  })
  const sellOrder = findScenarioOrder({
    scenarioContext,
    side: "SELL",
  })
  return evaluateScenarioGraphGuard({
    guard,
    input,
    businessState: {
      buyOrderStatus: buyOrder?.status ?? "NOT_SUBMITTED",
      sellOrderStatus: sellOrder?.status ?? "NOT_SUBMITTED",
      orders,
    },
  })
}

function summarizeScenarioOrderSubmissions({ scenarioContext }) {
  return scenarioContext.submissions.map((submission) => ({
    strategyId: submission.strategyId ?? null,
    side: submission.side,
    status: submission.acknowledgedOrder?.status ?? submission.status ?? "SUBMITTED",
    clientOrderId: submission.clientOrderId ?? submission.acknowledgedOrder?.clientOrderId ?? null,
  }))
}

const graphExecutionStateByScenarioContext = new WeakMap()

function getGraphExecutionState(scenarioContext) {
  let executionState = graphExecutionStateByScenarioContext.get(scenarioContext)
  if (!executionState) {
    executionState = {
      userDataEventStates: [],
      pendingLegacyPositionReducerSellFillIds: [],
    }
    graphExecutionStateByScenarioContext.set(scenarioContext, executionState)
  }
  return executionState
}

const RECOVERY_SELLER_TRACE_FIELDS = Object.freeze([
  "strategyId",
  "stage",
  "symbol",
  "marketEventId",
  "outcome",
  "reasonCode",
  "code",
  "side",
  "purpose",
  "submitted",
  "deferred",
  "submittedOrderCount",
  "marketPrice",
  "side",
  "originalPrice",
  "profitabilityFloor",
  "priceIncrement",
  "dynamicPriceConstraintPresent",
  "resolvedPrice",
  "bounds",
  "status",
  "pairConfig",
  "marketMetadata",
  "legacyPosition",
  "supportedOrderTypes",
  "supportedOrderTypesValid",
  "supportedOrderTypeCount",
  "tradingRules",
  "readiness",
  "stopState",
  "stopDecision",
  "previousDecision",
  "branch",
  "failure",
  "errorCodes",
  "buyDisposition",
  "activeOrderCount",
  "activeOrdersValid",
  "tradingRulesValid",
  "tradingRuleCount",
  "recoveryInventoryValidationFailed",
  "pendingBuyCommitment",
  "cumulativeNetSellProceeds",
  "lastBuyPrice",
  "sellEligibility",
  "buyAdmissionBlocked",
  "sellAdmissionBlocked",
  "buyDecision",
  "sellDecision",
  "decision",
  "action",
  "authorizationSummary",
  "submissionSummary",
  "gates",
  "plan",
  "result",
  "error",
  "order",
  "ownership",
  "clientOrderId",
  "brokerOrderId",
  "explanation",
  "cycleState",
  "recoveryPosition",
  "planInput",
  "portfolioPositions",
  "portfolioReaderAvailable",
  "canonicalPortfolioReaderAvailable",
  "portfolioStateShared",
  "canonicalPortfolioPositions",
  "marketId",
  "activeOrders",
  "marketPaused",
  "reconciliationComplete",
  "strategyStopped",
  "activeSell",
  "activeSellOwnership",
  "remainingLegacyReservationQuantity",
  "orderIntent",
])

function isLegacyPositionReducerTraceRecord(record) {
  return typeof record?.message === "string" &&
    record.message.startsWith("LPR_ORDER_TRACE ")
}

function createLegacyPositionReducerEvaluationTraceEntry({ level, record }) {
  const entry = {
    level,
    message: record.message,
  }
  for (const field of RECOVERY_SELLER_TRACE_FIELDS) {
    entry[field] = record[field] ?? null
  }
  return entry
}

function summarizeLegacyPositionReducerEvaluationTrace({ scenarioContext }) {
  return scenarioContext.loggerRecords
    .filter(({ record }) => isLegacyPositionReducerTraceRecord(record))
    .map(createLegacyPositionReducerEvaluationTraceEntry)
}
function summarizeLegacyPositionReducerRuntimeState({ harvester, scenarioContext }) {
  const recoveryBuySubmissions = scenarioContext.submissions.filter((submission) =>
    submission.strategyId === "legacy-position-reducer" && submission.side === "BUY")
  return {
    recoveryBuyOwnership: recoveryBuySubmissions.map((submission) => {
      const clientOrderId = submission.acknowledgedOrder?.clientOrderId ??
        submission.clientOrderId
      const brokerOrderId = submission.acknowledgedOrder?.brokerOrderId ??
        submission.brokerOrderId
      return {
        clientOrderId,
        brokerOrderId,
        ownership: harvester.getOrderOwnership({
          clientOrderId,
          brokerOrderId,
        }) ?? null,
      }
    }),
    portfolioPositions: harvester.portfolio.positions.map((position) => position.value),
    appliedFillIds: harvester.portfolio.appliedFillIds,
    userDataEventStates: getGraphExecutionState(scenarioContext).userDataEventStates,
  }
}
function findScenarioOrder({ brokerState, scenarioContext, side, strategyId }) {
  const orders = scenarioContext
    ? scenarioContext.submissions
      .filter((submission) =>
        submission.side === side &&
        (strategyId === undefined || submission.strategyId === strategyId))
      .map((submission) => submission.acknowledgedOrder)
      .filter(Boolean)
    : [...brokerState.canonicalOrdersByBrokerId.values()]
      .filter((order) => order.side === side)
  const activeOrders = orders.filter((order) =>
    ["OPEN", "PARTIALLY_FILLED"].includes(order.status))
  return activeOrders.at(-1) ?? orders.at(-1)
}

function setScenarioOrderOwnershipReader({ harvester, scenarioContext }) {
  if (typeof harvester.getOrderOwnership !== "function") {
    throw new Error("Production Harvester must expose read-only order ownership to the scenario broker.")
  }
  scenarioContext.setOrderOwnershipReader({
    readOwnership: harvester.getOrderOwnership,
  })
}
const RUNTIME_LOG_DIAGNOSTIC_FIELDS = Object.freeze([
  "message",
  "code",
  "reasonCode",
  "side",
  "originalPrice",
  "profitabilityFloor",
  "priceIncrement",
  "dynamicPriceConstraintPresent",
  "resolvedPrice",
  "bounds",
  "status",
  "explanation",
  "recoveryFailure",
  "failureCategory",
  "failureStage",
  "failureRetryable",
  "eventType",
  "executionType",
  "clientOrderId",
  "brokerOrderId",
  "registryMatchedByClientOrderId",
  "registryMatchedByBrokerOrderId",
])

function createRuntimeErrorDiagnostic(error) {
  return {
    name: error?.name ?? "Error",
    message: error?.message ?? String(error),
    stack: error?.stack ?? null,
  }
}

function readRuntimeLogDiagnosticField({ record, field }) {
  if (field === "error" || field === "cause") {
    return record[field]?.message ?? null
  }
  return record[field] ?? null
}

function createRuntimeLogDiagnostic(entry) {
  const record = typeof entry.record === "string"
    ? { message: entry.record }
    : entry.record ?? {}
  const fields = Object.fromEntries(RUNTIME_LOG_DIAGNOSTIC_FIELDS.map((field) => [
    field,
    readRuntimeLogDiagnosticField({
      record,
      field,
    }),
  ]))
  return {
    level: entry.level,
    ...fields,
    error: readRuntimeLogDiagnosticField({
      record,
      field: "error",
    }),
    cause: readRuntimeLogDiagnosticField({
      record,
      field: "cause",
    }),
    errors: (record.errors ?? []).map(createRuntimeErrorDiagnostic),
  }
}

function createRuntimeFailureDiagnostics({ scenarioContext, marketResult }) {
  return {
    marketResult,
    brokerSubmissions: scenarioContext.submissions.map((submission) => ({
      side: submission.side,
      price: submission.price,
      quantity: submission.quantity,
      clientOrderId: submission.acknowledgedOrder?.clientOrderId ?? null,
      brokerOrderId: submission.acknowledgedOrder?.brokerOrderId ?? null,
      status: submission.acknowledgedOrder?.status ?? null,
    })),
    operationalFacts: scenarioContext.store.getRecords().map((record) => ({
      factType: record.factType,
      data: record.data,
    })),
    blockedBrokerOperations: scenarioContext.getBlockedBrokerOperations(),
    errors: scenarioContext.loggerRecords
      .filter((entry) => ["error", "warn"].includes(entry.level))
      .map(createRuntimeLogDiagnostic),
  }
}

async function submitInitialBuy({ harvester, scenarioContext }) {
  const { emitBookTicker, emitPrice, market, input } = scenarioContext
  await harvester.startMarketData()
  await emitBookTicker(market.symbol, createBookTicker({
    symbol: market.symbol,
    price: input.initialBuyPrice,
    priceIncrement: input.priceIncrement,
    timestamp: scenarioContext.now(),
  }))
  const marketResult = await emitPrice(market.symbol, {
    symbol: market.symbol,
    price: input.initialBuyPrice,
    timestamp: scenarioContext.now(),
  })
  const buyOrder = findScenarioOrder({
    brokerState: scenarioContext.brokerState,
    side: "BUY",
  })
  if (!buyOrder) {
    throw new Error(
      `Production startHarvester() did not submit the expected Legacy Position Reducer BUY. ${JSON.stringify(createRuntimeFailureDiagnostics({
        scenarioContext,
        marketResult,
      }))}`,
    )
  }
  return buyOrder
}

function createFilledOrder({ order, now }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: order.originalQuantity,
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: now(),
    completedAt: now(),
  })
}

function createBuyFill({ order, quoteAsset, baseAsset, buyCommissionPercent = 0, buyCommissionAsset = "BASE" }) {
  const price = order.limitPrice.amount
  const quantity = order.originalQuantity.amount
  const quoteQuantity = multiplyDecimal({
    left: price,
    right: quantity,
  })
  const commissionAsset = buyCommissionAsset === "QUOTE" ? quoteAsset : baseAsset
  const commissionBasis = buyCommissionAsset === "QUOTE" ? quoteQuantity : quantity
  const commissionAmount = multiplyDecimal({
    left: commissionBasis,
    right: percentageToRate({
      percent: String(buyCommissionPercent),
    }),
  })
  const commissions = compareDecimal({
    left: commissionAmount,
    right: "0",
  }) > 0
    ? [new Commission({
      amount: new Money({
        amount: commissionAmount,
        asset: commissionAsset,
      }),
    })]
    : []
  return new Fill({
    tradeId: "hsr-recovery-seller-initial-buy-fill",
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: "BUY",
    price: new Money({
      amount: price,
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
    commissions,
    commissionStatus: "COMPLETE",
  })
}


function createGraphExecutedOrder({ order, executedQuantity, status, now }) {
  const completedAt = status === "FILLED" || status === "CANCELED" || status === "EXPIRED"
    ? now()
    : undefined
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: order.originalQuantity.asset,
    }),
    status,
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: now(),
    ...(completedAt === undefined ? {} : { completedAt }),
  })
}

function updateScenarioSubmission({ scenarioContext, order, executedOrder }) {
  const index = scenarioContext.submissions.findIndex((submission) =>
    submission.acknowledgedOrder?.brokerOrderId === order.brokerOrderId)
  if (index === -1) {
    throw new Error(`Production graph order "${order.brokerOrderId}" has no broker submission record.`)
  }
  scenarioContext.submissions[index] = Object.freeze({
    ...scenarioContext.submissions[index],
    acknowledgedOrder: executedOrder,
  })
  scenarioContext.brokerState.canonicalOrdersByBrokerId.set(
    executedOrder.brokerOrderId,
    executedOrder,
  )
}

function resolveGraphFillQuantity({ order, event, isPartial }) {
  const executedQuantity = order.executedQuantity.amount
  const remainingQuantity = subtractDecimal({
    left: order.originalQuantity.amount,
    right: executedQuantity,
  })
  const fillQuantity = event.quantity === undefined && !isPartial
    ? remainingQuantity
    : String(event.quantity ?? "")
  if (!fillQuantity || compareDecimal({
    left: fillQuantity,
    right: "0",
  }) <= 0) {
    throw new TypeError(`Production graph ${event.type} requires a positive fill quantity.`)
  }
  const remainingComparison = compareDecimal({
    left: fillQuantity,
    right: remainingQuantity,
  })
  if (remainingComparison > 0 || (isPartial && remainingComparison >= 0) ||
      (!isPartial && remainingComparison !== 0)) {
    throw new RangeError(
      `Production graph ${event.type} quantity must ${isPartial ? "be less than" : "equal"} the remaining order quantity.`,
    )
  }
  return {
    fillQuantity,
    executedQuantity: addDecimal({
      left: executedQuantity,
      right: fillQuantity,
    }),
  }
}

function createGraphFill({ order, event, fillQuantity, executedQuantity, quoteAsset, baseAsset }) {
  const price = String(event.price ?? order.limitPrice.amount)
  return new Fill({
    tradeId: `${order.brokerOrderId}-${event.type}-${executedQuantity}`,
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    market: order.market,
    side: order.side,
    price: new Money({
      amount: price,
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: fillQuantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: multiplyDecimal({
        left: price,
        right: fillQuantity,
      }),
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function appendScenarioFillHistory({
    scenarioContext,
    order,
    fill,
  }) {
  const fillHistory = scenarioContext.brokerState.fillHistoryByOrder
  const orderId = String(order.brokerOrderId)
  const existingFills = fillHistory.get(orderId) ?? []
  if (existingFills.some((existingFill) => existingFill.tradeId === fill.tradeId)) {
    return
  }
  fillHistory.set(orderId, [...existingFills, fill])
}

function createMissingGraphOrderError({ event, harvester, scenarioContext, side }) {
  const strategy = event.strategyId ?? "any"
  const submissions = summarizeScenarioOrderSubmissions({ scenarioContext })
  const evaluationTrace = summarizeLegacyPositionReducerEvaluationTrace({ scenarioContext })
  const runtimeState = summarizeLegacyPositionReducerRuntimeState({
    harvester,
    scenarioContext,
  })
  const runtimeErrors = scenarioContext.loggerRecords
    .filter((entry) => ["error", "warn"].includes(entry.level))
    .map(createRuntimeLogDiagnostic)
  return new Error(
    `Production graph ${event.type} requires an open ${side} order for strategy "${strategy}". ` +
    `Observed submissions: ${JSON.stringify(submissions)}. ` +
    `Legacy Position Reducer evaluation trace: ${JSON.stringify(evaluationTrace)}. ` +
    `Production runtime state: ${JSON.stringify(runtimeState)}. ` +
    `Production runtime errors: ${JSON.stringify(runtimeErrors)}`,
  )
}

function createGraphFillArtifacts({ event, order, scenarioContext, isPartial }) {
  const quantities = resolveGraphFillQuantity({
    order,
    event,
    isPartial,
  })
  const fill = createGraphFill({
    order,
    event,
    fillQuantity: quantities.fillQuantity,
    executedQuantity: quantities.executedQuantity,
    quoteAsset: scenarioContext.quoteAsset,
    baseAsset: scenarioContext.baseAsset,
  })
  const executedOrder = createGraphExecutedOrder({
    order,
    executedQuantity: quantities.executedQuantity,
    status: isPartial ? "PARTIALLY_FILLED" : "FILLED",
    now: scenarioContext.now,
  })
  return {
    fill,
    executedOrder,
  }
}

function assertGraphFillEventWasProcessed({ event, userDataStateBefore, userDataStateAfter }) {
  if (userDataStateAfter.eventSequence > userDataStateBefore.eventSequence) {
    return
  }
  throw new Error(
    `Production graph ${event.type} was not processed by the Harvester user-data event handler. ` +
    `Before: ${JSON.stringify(userDataStateBefore)}. After: ${JSON.stringify(userDataStateAfter)}`,
  )
}

function assertGraphFillPipelineReady({ event, userDataStateAfter, scenarioContext }) {
  const pipelineReady = userDataStateAfter.ready === true &&
    userDataStateAfter.accountingFailed !== true &&
    userDataStateAfter.safetyHaltRequired !== true &&
    userDataStateAfter.requiresReconciliation !== true
  if (pipelineReady) {
    return
  }
  const evaluationTrace = summarizeLegacyPositionReducerEvaluationTrace({ scenarioContext })
  const runtimeErrors = scenarioContext.loggerRecords
    .filter((entry) => ["error", "warn"].includes(entry.level))
    .map(createRuntimeLogDiagnostic)
  throw new Error(
    `Production graph ${event.type} did not leave the user-data pipeline ready: ${JSON.stringify({
      userDataStateAfter,
      evaluationTrace,
      runtimeErrors,
    })}`,
  )
}

function assertGraphFillWasRetained({ event, fill, userDataStateBefore, userDataStateAfter }) {
  const processedEvent = userDataStateAfter.lastProcessedFillEvent
  const exactFillProcessed = processedEvent?.eventSequence > userDataStateBefore.eventSequence &&
    processedEvent?.fillId === fill.id
  if (exactFillProcessed) {
    return processedEvent
  }
  throw new Error(
    `Production graph ${event.type} did not retain the exact processed fill event: ${JSON.stringify(userDataStateAfter)}`,
  )
}

function assertGraphFillAccountingOutcome({ event, order, executedOrder, fill, processedEvent, portfolio, scenarioContext, harvester }) {
  const orderOwnership = harvester.getOrderOwnership({
    clientOrderId: order.clientOrderId,
  })
  const fillAppliedToPortfolio = portfolio.appliedFillIds.includes(fill.id)
  if (fill.side === "BUY" && !fillAppliedToPortfolio) {
    throw new Error(
      `Production graph ${event.type} BUY fill was not applied to the canonical Portfolio: ${JSON.stringify({
        processedEvent,
        orderStrategyId: event.strategyId,
        orderOwnership,
        fillClientOrderId: fill.clientOrderId,
        portfolioAppliedFillIds: portfolio.appliedFillIds,
      })}`,
    )
  }
  const legacyPositionReducerSell = fill.side === "SELL" &&
    event.strategyId === "legacy-position-reducer"
  if (!legacyPositionReducerSell) {
    return
  }
  if (executedOrder.status === "PARTIALLY_FILLED") {
    const waitingForTerminalState = processedEvent.waitingForTerminalState === true &&
      processedEvent.terminalFillHistoryReconciled !== true &&
      !fillAppliedToPortfolio
    if (waitingForTerminalState) {
      getGraphExecutionState(scenarioContext).pendingLegacyPositionReducerSellFillIds.push(fill.id)
      return
    }
    throw new Error(
      `Production graph ${event.type} Legacy Position Reducer partial SELL was not safely staged for terminal reconciliation: ${JSON.stringify({
        processedEvent,
        portfolioAppliedFillIds: portfolio.appliedFillIds,
      })}`,
    )
  }
  const executionState = getGraphExecutionState(scenarioContext)
  const pendingSellFillIds = executionState.pendingLegacyPositionReducerSellFillIds
  const allLegacyPositionReducerSellFillsApplied = [...pendingSellFillIds, fill.id]
    .every((fillId) => portfolio.appliedFillIds.includes(fillId))
  const terminalSellReconciled = executedOrder.status === "FILLED" &&
    processedEvent.terminalFillHistoryReconciled === true &&
    allLegacyPositionReducerSellFillsApplied
  if (!terminalSellReconciled) {
    throw new Error(
      `Production graph ${event.type} Legacy Position Reducer terminal SELL was not canonically reconciled: ${JSON.stringify({
        processedEvent,
        orderStrategyId: order.strategyId,
        orderOwnership,
        pendingSellFillIds,
        portfolioAppliedFillIds: portfolio.appliedFillIds,
      })}`,
    )
  }
  executionState.pendingLegacyPositionReducerSellFillIds = []
}

function assertGraphFillUserDataState({
  event,
  order,
  executedOrder,
  fill,
  userDataStateBefore,
  userDataStateAfter,
  scenarioContext,
  harvester,
}) {
  assertGraphFillEventWasProcessed({
    event,
    userDataStateBefore,
    userDataStateAfter,
  })
  assertGraphFillPipelineReady({
    event,
    userDataStateAfter,
    scenarioContext,
  })
  const processedEvent = assertGraphFillWasRetained({
    event,
    fill,
    userDataStateBefore,
    userDataStateAfter,
  })
  assertGraphFillAccountingOutcome({
    event,
    order,
    executedOrder,
    fill,
    processedEvent,
    portfolio: harvester.portfolio,
    scenarioContext,
    harvester,
  })
  getGraphExecutionState(scenarioContext).userDataEventStates.push(userDataStateAfter)
}

async function refreshProductionAccountSnapshot({ harvester }) {
  const refreshAccountSnapshot = harvester?.refreshAccountSnapshot
  if (typeof refreshAccountSnapshot !== "function") {
    throw new Error("Production Harvester runtime must expose account snapshot refresh after simulated fills.")
  }
  await refreshAccountSnapshot()
}

async function executeGraphFill({ event, order, harvester, scenarioContext, isPartial }) {
  const userDataStateBefore = await harvester.drainUserDataEvents()
  const { fill, executedOrder } = createGraphFillArtifacts({
    event,
    order,
    scenarioContext,
    isPartial,
  })
  updateScenarioSubmission({
    scenarioContext,
    order,
    executedOrder,
  })
  scenarioContext.applyFillToBalances(fill)
  appendScenarioFillHistory({
    scenarioContext,
    order,
    fill,
  })
  const userDataResult = await scenarioContext.emitUserDataEvent({
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder,
    fill,
  })
  if (userDataResult?.ok === false) {
    throw userDataResult.errors?.[0] ?? new Error(`Production graph ${event.type} user-data event failed.`)
  }
  const userDataStateAfter = await harvester.drainUserDataEvents()
  await refreshProductionAccountSnapshot({ harvester })
  assertGraphFillUserDataState({
    event,
    order,
    executedOrder,
    fill,
    userDataStateBefore,
    userDataStateAfter,
    scenarioContext,
    harvester,
  })
  return Object.freeze({
    eventType: event.type,
    executionType: "TRADE",
    fill,
    executedOrder,
    userDataResult,
    userDataState: userDataStateAfter,
    queueDrained: true,
  })
}

async function processGraphFillEvent({ event, harvester, scenarioContext, side, isPartial }) {
  const order = findScenarioOrder({
    scenarioContext,
    side,
    strategyId: event.strategyId,
  })
  if (!order || !["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
    throw createMissingGraphOrderError({
      event,
      harvester,
      scenarioContext,
      side,
    })
  }
  return executeGraphFill({
    event,
    order,
    harvester,
    scenarioContext,
    isPartial,
  })
}

async function processGraphTerminalOrderEvent({ event, harvester, scenarioContext, side, status }) {
  const order = findScenarioOrder({
    scenarioContext,
    side,
    strategyId: event.strategyId,
  })
  if (!order || !["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
    throw new Error(`Production graph ${event.type} requires an open ${side} order for strategy "${event.strategyId ?? "any"}".`)
  }
  const executedOrder = createGraphExecutedOrder({
    order,
    executedQuantity: order.executedQuantity.amount,
    status,
    now: scenarioContext.now,
  })
  updateScenarioSubmission({
    scenarioContext,
    order,
    executedOrder,
  })
  const executionType = status
  const userDataResult = await scenarioContext.emitUserDataEvent({
    eventType: "executionReport",
    executionType,
    executedOrder,
  })
  if (userDataResult?.ok === false) {
    throw userDataResult.errors?.[0] ?? new Error(`Production graph ${event.type} user-data event failed.`)
  }
  await harvester.drainUserDataEvents()
  return Object.freeze({
    eventType: event.type,
    executionType,
    executedOrder,
    userDataResult,
    queueDrained: true,
  })
}

async function processInitialBuyFill({ harvester, scenarioContext, buyOrder }) {
  const {
    emitUserDataEvent,
    now,
    baseAsset,
    quoteAsset,
    applyFillToBalances,
  } = scenarioContext
  const fill = createBuyFill({
    order: buyOrder,
    quoteAsset,
    baseAsset,
    buyCommissionPercent: multiplyDecimal({
      left: scenarioContext.input.buyCommissionRate ?? "0",
      right: "100",
    }),
    buyCommissionAsset: scenarioContext.input.buyCommissionAsset ?? "BASE",
  })
  const executedOrder = createFilledOrder({
    order: buyOrder,
    now,
  })
  applyFillToBalances(fill)
  appendScenarioFillHistory({
    scenarioContext,
    order: buyOrder,
    fill,
  })
  const result = await emitUserDataEvent({
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder,
    fill,
  })
  await harvester.drainUserDataEvents()
  await refreshProductionAccountSnapshot({ harvester })
  return {
    ok: result?.ok !== false,
    fill,
    result,
    queueDrained: true,
  }
}

function captureSellSubmittedByBuyFill({ scenarioContext }) {
  const sellOrder = findScenarioOrder({
    brokerState: scenarioContext.brokerState,
    side: "SELL",
  })
  if (!sellOrder) {
    throw new Error(
      `The confirmed BUY-fill user-data event must submit the profitable resting SELL before any later market tick. ${JSON.stringify(createRuntimeFailureDiagnostics({
        scenarioContext,
      }))}`,
    )
  }
  const sellSubmissionCount = scenarioContext.submissions.filter((submission) =>
    submission.side === "SELL").length
  if (sellSubmissionCount !== 1) {
    throw new Error(
      `The BUY-fill event must create exactly one recovery SELL submission; observed ${sellSubmissionCount}.`,
    )
  }
  return Object.freeze({
    sellOrder,
    sellOrderIdentity: sellOrder.clientOrderId,
    sellLimitPrice: sellOrder.limitPrice.amount,
    sellSubmissionCount,
  })
}

async function verifySellUnchangedAfterMarketTick({ scenarioContext, sellAtBuyFill }) {
  const { emitBookTicker, emitPrice, market, input, advanceClock, setCurrentPrice, now } =
    scenarioContext
  advanceClock(1_000)
  setCurrentPrice(input.marketPrice)
  await emitBookTicker(market.symbol, createBookTicker({
    symbol: market.symbol,
    price: input.marketPrice,
    priceIncrement: input.priceIncrement,
    timestamp: now(),
  }))
  const marketResult = await emitPrice(market.symbol, {
    symbol: market.symbol,
    price: input.marketPrice,
    timestamp: now(),
  })
  const orderAfterTick = findScenarioOrder({
    brokerState: scenarioContext.brokerState,
    side: "SELL",
  })
  const sellSubmissionCountAfterMarketTick = scenarioContext.submissions.filter((submission) =>
    submission.side === "SELL").length
  const unchanged = orderAfterTick?.clientOrderId === sellAtBuyFill.sellOrderIdentity &&
    orderAfterTick?.limitPrice.amount === sellAtBuyFill.sellLimitPrice &&
    sellSubmissionCountAfterMarketTick === sellAtBuyFill.sellSubmissionCount
  if (!unchanged) {
    throw new Error(
      `A later market tick must not duplicate or reprice the already-reserved recovery SELL. ${JSON.stringify({
        marketResult,
        sellOrderAtBuyFill: sellAtBuyFill,
        sellOrderAfterMarketTick: orderAfterTick && {
          clientOrderId: orderAfterTick.clientOrderId,
          price: orderAfterTick.limitPrice.amount,
        },
        sellSubmissionCountAfterMarketTick,
      })}`,
    )
  }
  return sellSubmissionCountAfterMarketTick
}

async function submitRecoverySell({ scenarioContext }) {
  const sellAtBuyFill = captureSellSubmittedByBuyFill({ scenarioContext })
  const sellSubmissionCountAfterMarketTick = await verifySellUnchangedAfterMarketTick({
    scenarioContext,
    sellAtBuyFill,
  })
  return Object.freeze({
    sellOrder: sellAtBuyFill.sellOrder,
    sellSubmittedByBuyFillEvent: true,
    sellRemainedSingleAndUnrepricedAfterMarketTick: true,
    sellOrderIdentityAtBuyFill: sellAtBuyFill.sellOrderIdentity,
    sellLimitPriceAtBuyFill: sellAtBuyFill.sellLimitPrice,
    sellSubmissionCountAtBuyFill: sellAtBuyFill.sellSubmissionCount,
    sellSubmissionCountAfterMarketTick,
  })
}

function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    actual,
    expected,
    passed: isDeepStrictEqual(actual, expected),
  })
}

function collectSellEvidence({ scenarioContext, sellProgress }) {
  const records = scenarioContext.store.getRecords()
  const sellIntent = records.find((record) =>
    record.factType === "ORDER_SUBMISSION_INTENT" &&
    record.data?.side === "SELL")
  const sellOutcome = records.find((record) =>
    record.factType === "ORDER_SUBMISSION_OUTCOME" &&
    record.data?.side === "SELL")
  const buySubmissionAttempts = scenarioContext.submissions
    .filter((submission) => submission.side === "BUY")
  const buySubmissions = buySubmissionAttempts
    .filter((submission) => submission.acknowledgedOrder !== undefined)
  const sellSubmissionAttempts = scenarioContext.submissions
    .filter((submission) => submission.side === "SELL")
  const sellSubmissions = sellSubmissionAttempts
    .filter((submission) => submission.acknowledgedOrder !== undefined)
  const stopFactAppended = records.some((record) => record.factType.includes("STOP"))
  return {
    records,
    sellIntent,
    sellOutcome,
    buySubmissions,
    sellSubmissions,
    stopFactAppended,
    submissionCount: scenarioContext.submissions.length,
    priceBoundsCallCount: scenarioContext.getPriceBoundsCallCount(),
    buySubmissionCount: buySubmissionAttempts.length,
    sellSubmissionCount: sellSubmissionAttempts.length,
    sellSubmittedByBuyFillEvent: sellProgress.sellSubmittedByBuyFillEvent,
    sellRemainedSingleAndUnrepricedAfterMarketTick:
      sellProgress.sellRemainedSingleAndUnrepricedAfterMarketTick,
    sellLimitPriceAtBuyFill: sellProgress.sellLimitPriceAtBuyFill,
    sellOrderIdentityAtBuyFill: sellProgress.sellOrderIdentityAtBuyFill,
    sellSubmissionCountAtBuyFill: sellProgress.sellSubmissionCountAtBuyFill,
    sellSubmissionCountAfterMarketTick: sellProgress.sellSubmissionCountAfterMarketTick,
    brokerBoundaryOperations: scenarioContext.brokerBoundaryTrace.map((entry) => entry.operation),
    blockedBrokerOperations: scenarioContext.getBlockedBrokerOperations(),
  }
}

function createRuntimeStateAssertions({ harvester, buyFill, buyFillResult, expectedBuyCommission }) {
  return [
    createAssertion({
      name: "production Harvester runtime is trading-enabled",
      actual: harvester.tradingEnabled,
      expected: true,
    }),
    createAssertion({
      name: "production user-data pipeline is ready",
      actual: harvester.userDataReady,
      expected: true,
    }),
    createAssertion({
      name: "the BUY fill is accepted by the production user-data pipeline",
      actual: {
        ok: buyFillResult?.ok !== false,
        errors: buyFillResult?.errors?.map((error) => error.message) ?? [],
      },
      expected: {
        ok: true,
        errors: [],
      },
    }),
    createAssertion({
      name: "the production user-data queue drained before the next market event",
      actual: buyFillResult?.queueDrained,
      expected: true,
    }),
    createAssertion({
      name: "the canonical BUY Fill records the configured commission asset and amount exactly",
      actual: {
        grossQuantityMatches: compareDecimal({
          left: buyFill.quantity.amount,
          right: expectedBuyCommission.grossQuantity,
        }) === 0,
        commissionAmountMatches: compareDecimal({
          left: buyFill.commissions[0]?.amount.amount ?? "0",
          right: expectedBuyCommission.commissionAmount,
        }) === 0,
        commissionAsset: buyFill.commissions[0]?.amount.asset.code ?? null,
      },
      expected: {
        grossQuantityMatches: true,
        commissionAmountMatches: true,
        commissionAsset: expectedBuyCommission.commissionAsset,
      },
    }),
  ]
}

function createBuyOrderAssertions({ buyOrder, expectedBuyOrder, evidence, marketPrice }) {
  return [
    createAssertion({
      name: "the first production order is the canonical expected BUY",
      actual: buyOrder.side,
      expected: expectedBuyOrder.side,
    }),
    createAssertion({
      name: "the production BUY uses the canonical expected order type",
      actual: buyOrder.type,
      expected: expectedBuyOrder.type,
    }),
    createAssertion({
      name: "the production BUY uses the fixture-derived limit price below or at the observed market",
      actual: compareDecimal({
        left: buyOrder.limitPrice.amount,
        right: expectedBuyOrder.price,
      }) === 0 &&
        compareDecimal({
          left: buyOrder.limitPrice.amount,
          right: "0",
        }) > 0 && compareDecimal({
          left: buyOrder.limitPrice.amount,
          right: marketPrice,
        }) <= 0,
      expected: true,
    }),
    createAssertion({
      name: "the production BUY uses the canonical expected quantity",
      actual: compareDecimal({
        left: buyOrder.originalQuantity.amount,
        right: expectedBuyOrder.quantity,
      }) === 0,
      expected: true,
    }),
    createAssertion({
      name: "the production runtime makes exactly one BUY submission",
      actual: evidence.buySubmissionCount,
      expected: 1,
    }),
  ]
}

function createSellOrderAssertions({ sellOrder, expectedSellOrder, marketPrice }) {
  return [
    createAssertion({
      name: "the second production order is the canonical expected SELL",
      actual: sellOrder.side,
      expected: expectedSellOrder.side,
    }),
    createAssertion({
      name: "the production SELL uses the canonical expected order type",
      actual: sellOrder.type,
      expected: expectedSellOrder.type,
    }),
    createAssertion({
      name: "the production SELL uses the fixture-derived profitable limit above the market at submission time",
      actual: compareDecimal({
        left: sellOrder.limitPrice.amount,
        right: expectedSellOrder.price,
      }) === 0 &&
        compareDecimal({
          left: sellOrder.limitPrice.amount,
          right: marketPrice,
        }) > 0,
      expected: true,
    }),
    createAssertion({
      name: "the production SELL uses the canonical expected quantity",
      actual: compareDecimal({
        left: sellOrder.originalQuantity.amount,
        right: expectedSellOrder.quantity,
      }) === 0,
      expected: true,
    }),
  ]
}

function createSellLifecycleAssertions({ evidence }) {
  return [
    createAssertion({
      name: "the BUY-fill user-data event submits the profitable resting SELL before any later market tick",
      actual: evidence.sellSubmittedByBuyFillEvent,
      expected: true,
    }),
    createAssertion({
      name: "a later market tick does not duplicate or reprice the already-reserved SELL",
      actual: evidence.sellRemainedSingleAndUnrepricedAfterMarketTick,
      expected: true,
    }),
    createAssertion({
      name: "the production runtime makes exactly one SELL submission",
      actual: evidence.sellSubmissionCount,
      expected: 1,
    }),
    createAssertion({
      name: "the production runtime makes exactly two broker submissions",
      actual: evidence.submissionCount,
      expected: 2,
    }),
  ]
}

function createOrderLifecycleAssertions({ buyOrder, sellOrder, evidence, expectedOrders, marketPrice }) {
  const [expectedBuyOrder, expectedSellOrder] = expectedOrders
  return [
    ...createBuyOrderAssertions({
      buyOrder,
      expectedBuyOrder,
      evidence,
      marketPrice,
    }),
    ...createSellOrderAssertions({
      sellOrder,
      expectedSellOrder,
      marketPrice,
    }),
    ...createSellLifecycleAssertions({
      evidence,
    }),
  ]
}
function hasMatchingSellOrderOwnership({
      ownership,
      sellOrder,
    }) {
  return Boolean(
    ownership?.clientOrderId === sellOrder.clientOrderId &&
    ownership?.brokerOrderId === sellOrder.brokerOrderId &&
    ownership?.strategyId === "legacy-position-reducer" &&
    ownership?.positionId &&
    ownership?.cycleId &&
    ownership?.purpose === "RECOVERY_SELL",
  )
}

function hasMatchingSellIntentOwnership({
      intent,
      ownership,
      sellOrder,
    }) {
  return Boolean(
    intent?.clientOrderId === sellOrder.clientOrderId &&
    intent?.strategyId === ownership.strategyId &&
    intent?.positionId === ownership.positionId &&
    intent?.cycleId === ownership.cycleId &&
    intent?.purpose === ownership.purpose &&
    intent?.price === sellOrder.limitPrice.amount &&
    intent?.quantity === sellOrder.originalQuantity.amount,
  )
}

function hasMatchingSellOutcomeIdentity({ outcome, sellOrder }) {
  return Boolean(
    outcome?.clientOrderId === sellOrder.clientOrderId &&
    outcome?.brokerOrderId === sellOrder.brokerOrderId &&
    outcome?.outcome === "ACKNOWLEDGED",
  )
}

function hasMatchingSellOutcomeDetails({ outcome, ownership, sellOrder }) {
  return Boolean(
    outcome?.strategyId === ownership.strategyId &&
    outcome?.positionId === ownership.positionId &&
    outcome?.cycleId === ownership.cycleId &&
    outcome?.purpose === ownership.purpose &&
    outcome?.price === sellOrder.limitPrice.amount &&
    outcome?.quantity === sellOrder.originalQuantity.amount,
  )
}

function hasMatchingSellOutcomeOwnership({
  outcome,
  ownership,
  sellOrder,
}) {
  return hasMatchingSellOutcomeIdentity({
    outcome,
    sellOrder,
  }) && hasMatchingSellOutcomeDetails({
    outcome,
    ownership,
    sellOrder,
  })
}

function hasOrderedSellSubmissionFacts({
  intentIndex,
  outcomeIndex,
}) {
  return intentIndex >= 0 && outcomeIndex > intentIndex
}

function createSellOwnershipEvidence({ harvester, sellOrder, evidence }) {
  const ownership = harvester.getOrderOwnership({
    clientOrderId: sellOrder.clientOrderId,
    brokerOrderId: sellOrder.brokerOrderId,
  })
  const intent = evidence.sellIntent?.data
  const outcome = evidence.sellOutcome?.data
  const intentIndex = evidence.records.findIndex((record) =>
    record.factType === "ORDER_SUBMISSION_INTENT" &&
    record.data?.clientOrderId === sellOrder.clientOrderId)
  const outcomeIndex = evidence.records.findIndex((record) =>
    record.factType === "ORDER_SUBMISSION_OUTCOME" &&
    record.data?.clientOrderId === sellOrder.clientOrderId)
  const ownershipMatches = Boolean(
    hasMatchingSellOrderOwnership({
      ownership,
      sellOrder,
    }) &&
    hasMatchingSellIntentOwnership({
      intent,
      ownership,
      sellOrder,
    }) &&
    hasMatchingSellOutcomeOwnership({
      outcome,
      ownership,
      sellOrder,
    }) &&
    hasOrderedSellSubmissionFacts({
      intentIndex,
      outcomeIndex,
    }),
  )
  return Object.freeze({
    ownership,
    intentIndex,
    outcomeIndex,
    ownershipMatches,
  })
}
function createPersistenceAssertions({ evidence, sellOwnershipEvidence }) {
  return [
    createAssertion({
      name: "the SELL intent is recorded before broker acknowledgement",
      actual: evidence.sellIntent !== undefined,
      expected: true,
    }),
    createAssertion({
      name: "the SELL outcome is recorded after broker acknowledgement",
      actual: evidence.sellOutcome !== undefined,
      expected: true,
    }),
    createAssertion({
      name: "the durable SELL intent, registered cycle ownership and acknowledged outcome identify the same order",
      actual: sellOwnershipEvidence.ownershipMatches,
      expected: true,
    }),
    createAssertion({
      name: "the successful production flow does not latch STOP",
      actual: evidence.stopFactAppended,
      expected: false,
    }),
  ]
}

function createBoundaryAssertions({ evidence }) {
  return [
    createAssertion({
      name: "the HSR broker boundary blocked no required simulation operation",
      actual: evidence.blockedBrokerOperations.length,
      expected: 0,
    }),
  ]
}

function createScenarioAssertions({ harvester, buyFill, buyFillResult, buyOrder, sellOrder, evidence, sellOwnershipEvidence, expectedOrders, expectedBuyCommission, marketPrice }) {
  return Object.freeze([
    ...createRuntimeStateAssertions({
      harvester,
      buyFill,
      buyFillResult,
      expectedBuyCommission,
    }),
    ...createOrderLifecycleAssertions({
      buyOrder,
      sellOrder,
      evidence,
      expectedOrders,
      marketPrice,
    }),
    ...createPersistenceAssertions({
      evidence,
      sellOwnershipEvidence,
    }),
    ...createBoundaryAssertions({
      evidence,
    }),
  ])
}

function projectSubmittedOrder({ order }) {
  return Object.freeze({
    side: order.side,
    type: order.type,
    price: order.limitPrice.amount,
    quantity: order.originalQuantity.amount,
    executedQuantity: order.executedQuantity.amount,
    status: order.status,
  })
}

function createScenarioOutput({
  definition,
  buyOrder,
  sellOrder,
  evidence,
  assertions,
  buyFill,
  buyFillResult,
  sellOwnershipEvidence,
}) {
  return Object.freeze({
    scenarioId: definition.id,
    productionAssertionsPass: assertions.every((assertion) => assertion.passed),
    orders: Object.freeze([
      projectSubmittedOrder({ order: buyOrder }),
      ...evidence.sellSubmissions.map((submission) =>
        projectSubmittedOrder({ order: submission.acknowledgedOrder })),
    ]),
    action: Object.freeze({
      side: sellOrder.side,
      price: sellOrder.limitPrice.amount,
      quantity: sellOrder.originalQuantity.amount,
    }),
    submitted: true,
    submittedOrders: Object.freeze(evidence.sellSubmissions.map((submission) =>
      projectSubmittedOrder({
        order: submission.acknowledgedOrder,
      }))),
    brokerSubmissionCallCount: evidence.submissionCount,
    priceBoundsCallCount: evidence.priceBoundsCallCount,
    buySubmissionCallCount: evidence.buySubmissionCount,
    sellSubmissionCallCount: evidence.sellSubmissionCount,
    buyFill: Object.freeze({
      grossQuantity: buyFill.quantity.amount,
      commissionAmount: buyFill.commissions[0]?.amount.amount ?? "0",
      commissionAsset: buyFill.commissions[0]?.amount.asset.code ?? null,
    }),
    sellSubmittedByBuyFillEvent: evidence.sellSubmittedByBuyFillEvent,
    sellRemainedSingleAndUnrepricedAfterMarketTick: evidence.sellRemainedSingleAndUnrepricedAfterMarketTick,
    userDataQueueDrained: buyFillResult.queueDrained === true,
    brokerBoundaryOperations: Object.freeze([...evidence.brokerBoundaryOperations]),
    durableSellIntentRecorded: evidence.sellIntent !== undefined,
    sellReservationGatePassed: sellOwnershipEvidence.ownershipMatches,
    stopFactAppended: evidence.stopFactAppended,
    simulationFacts: Object.freeze(evidence.records.map((record) => record.factType)),
  })
}

function createBrokerBoundaryTraceStep({ scenarioContext }) {
  return Object.freeze({
    step: "simulation-broker-boundary",
    source: "createHsrBrokerBoundary",
    output: {
      allowedOperations: scenarioContext.brokerBoundaryTrace.map((entry) => entry.operation),
      blockedOperations: scenarioContext.getBlockedBrokerOperations().map((entry) => entry.operation),
    },
  })
}

function createLprDecisionDiagnosticTraceStep({ scenarioContext }) {
  return Object.freeze({
    step: "lpr-decision-diagnostics",
    source: "DEBUG_LPR_SELL_ORDER",
    output: Object.freeze(
      summarizeLegacyPositionReducerEvaluationTrace({ scenarioContext }),
    ),
  })
}

function createScenarioTrace({ harvester, scenarioContext, buyOrder, buyFill, buyFillResult, sellOrder, assertions }) {
  return Object.freeze([
    Object.freeze({
      step: "production-runtime-started",
      source: "startHarvester",
      output: {
        tradingEnabled: harvester.tradingEnabled,
        userDataReady: harvester.userDataReady,
      },
    }),
    createLprDecisionDiagnosticTraceStep({
      scenarioContext,
    }),
    Object.freeze({
      step: "recovery-buy-submitted",
      source: "HarvesterTradingEngine.processMarketPrice",
      input: {
        symbol: scenarioContext.market.symbol,
        price: scenarioContext.input.initialBuyPrice,
      },
      output: {
        side: buyOrder.side,
        quantity: buyOrder.originalQuantity.amount,
      },
    }),
    Object.freeze({
      step: "recovery-buy-filled",
      source: "HarvesterUserDataEventHandler",
      output: {
        side: buyFill.side,
        quantity: buyFill.quantity.amount,
        accepted: buyFillResult?.ok !== false,
      },
    }),
    Object.freeze({
      step: "recovery-sell-submitted",
      source: "HarvesterTradingEngine.processMarketPrice",
      input: {
        symbol: scenarioContext.market.symbol,
        price: scenarioContext.input.marketPrice,
      },
      output: {
        side: sellOrder.side,
        quantity: sellOrder.originalQuantity.amount,
        status: sellOrder.status,
      },
    }),
    createBrokerBoundaryTraceStep({
      scenarioContext,
    }),
    Object.freeze({
      step: "production-assertions",
      source: "recovery-seller-production-runtime-contract",
      output: {
        passed: assertions.every((assertion) => assertion.passed),
      },
    }),
  ])
}

function createScenarioResultArtifacts({
  definition,
  harvester,
  scenarioContext,
  buyOrder,
  buyFill,
  buyFillResult,
  sellOrder,
  evidence,
}) {
  const sellOwnershipEvidence = createSellOwnershipEvidence({
    harvester,
    sellOrder,
    evidence,
  })
  const assertions = createScenarioAssertions({
    harvester,
    buyFill,
    buyOrder,
    buyFillResult,
    sellOrder,
    evidence,
    sellOwnershipEvidence,
    expectedOrders: definition.then.orders,
    expectedBuyCommission: definition.then.buyFill ?? {
      grossQuantity: buyFill.quantity.amount,
      commissionAmount: "0",
      commissionAsset: null,
    },
    marketPrice: definition.input.initialBuyPrice,
  })
  const output = createScenarioOutput({
    definition,
    buyOrder,
    sellOrder,
    evidence,
    assertions,
    buyFill,
    buyFillResult,
    sellOwnershipEvidence,
  })
  const trace = createScenarioTrace({
    harvester,
    scenarioContext,
    buyOrder,
    buyFill,
    buyFillResult,
    sellOrder,
    assertions,
  })
  return Object.freeze({
    assertions,
    output,
    trace,
  })
}

function createLegacyPositionReducerScenarioResult({
  definition,
  runId,
  harvester,
  scenarioContext,
  buyOrder,
  buyFill,
  buyFillResult,
  sellOrder,
  evidence,
}) {
  const artifacts = createScenarioResultArtifacts({
    definition,
    harvester,
    scenarioContext,
    buyOrder,
    buyFill,
    buyFillResult,
    sellOrder,
    evidence,
  })
  return Object.freeze({
    runId,
    strategyId: "LPR",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input: scenarioContext.input,
    output: artifacts.output,
    expected: definition.then,
    assertions: artifacts.assertions,
    passed: artifacts.assertions.every((assertion) => assertion.passed),
    trace: artifacts.trace,
    diagnostics: Object.freeze([]),
    source: "production-harvester-runtime",
  })
}
export async function executeLegacyPositionReducerHarvesterScenario({
  definition,
  runId,
  context,
  signal,
}) {
  const { harvester, scenarioContext } = context
  if (!harvester || !scenarioContext) {
    throw new TypeError("Production Legacy Position Reducer scenarios require the started Harvester runtime and simulation ports.")
  }
  setScenarioOrderOwnershipReader({
    harvester,
    scenarioContext,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const buyOrder = await submitInitialBuy({
    harvester,
    scenarioContext,
  })
  const buyFillResult = await processInitialBuyFill({
    harvester,
    scenarioContext,
    buyOrder,
  })
  const { fill: buyFill } = buyFillResult
  const sellProgress = await submitRecoverySell({
    scenarioContext,
  })
  const { sellOrder } = sellProgress
  const evidence = collectSellEvidence({
    scenarioContext,
    sellProgress,
  })
  return createLegacyPositionReducerScenarioResult({
    definition,
    runId,
    harvester,
    scenarioContext,
    buyOrder,
    buyFill,
    buyFillResult,
    sellOrder,
    evidence,
  })
}


/**
 * Inject one selected graph event through the real Harvester market-data path.
 * The graph controller owns sequencing; this adapter owns only the production
 * event boundary and never manufactures an order or expected business result.
 */
async function processGraphMarketTick({ event, harvester, scenarioContext }) {
  await scenarioContext.startMarketDataOnce({
    startMarketData: () => harvester.startMarketData(),
  })
  const price = String(event.price ?? scenarioContext.input.marketPrice ?? "")
  if (!price) {
    throw new TypeError("Legacy Position Reducer MARKET_TICK events require a price.")
  }
  if (typeof scenarioContext.advanceClock !== "function") {
    throw new TypeError("Legacy Position Reducer graph market ticks require the shared runtime clock.")
  }
  scenarioContext.advanceClock(GRAPH_MARKET_TICK_INTERVAL_MS)
  const timestamp = scenarioContext.now()
  scenarioContext.setCurrentPrice(price)
  const bookResult = await scenarioContext.emitBookTicker(scenarioContext.market.symbol, createBookTicker({
    symbol: scenarioContext.market.symbol,
    price,
    priceIncrement: scenarioContext.input.priceIncrement,
    timestamp,
  }))
  if (bookResult?.ok !== true || bookResult.data?.skipped === true) {
    throw new Error(
      `Legacy Position Reducer graph MARKET_TICK requires an accepted fresh book ticker: ${bookResult?.data?.reason ?? "BOOK_TICKER_NOT_ACCEPTED"}.`,
    )
  }
  const marketResult = await scenarioContext.emitPrice(scenarioContext.market.symbol, {
    symbol: scenarioContext.market.symbol,
    price,
    timestamp,
  })
  return Object.freeze({
    eventType: event.type,
    marketResult,
  })
}

// Historical HSR adapter export retained while consumers migrate to the LPR name.
export const applyRecoverySellerProductionGraphEvent = applyLegacyPositionReducerProductionGraphEvent

export async function applyLegacyPositionReducerProductionGraphEvent({
  event,
  context,
}) {
  const { harvester, scenarioContext } = context
  if (!harvester || !scenarioContext) {
    throw new TypeError("Legacy Position Reducer graph events require the started production Harvester runtime.")
  }
  setScenarioOrderOwnershipReader({
    harvester,
    scenarioContext,
  })

  const fillMatch = /^(BUY|SELL)_(PARTIAL_FILL|FILL)$/.exec(event.type)
  if (fillMatch) {
    return processGraphFillEvent({
      event,
      harvester,
      scenarioContext,
      side: fillMatch[1],
      isPartial: fillMatch[2] === "PARTIAL_FILL",
    })
  }

  const terminalMatch = /^(BUY|SELL)_(CANCELED|EXPIRED)$/.exec(event.type)
  if (terminalMatch) {
    return processGraphTerminalOrderEvent({
      event,
      harvester,
      scenarioContext,
      side: terminalMatch[1],
      status: terminalMatch[2],
    })
  }

  if (event.type !== "MARKET_TICK") {
    throw new TypeError(`Unsupported Legacy Position Reducer production graph event "${event.type}".`)
  }
  return processGraphMarketTick({
    event,
    harvester,
    scenarioContext,
  })
}

/**
 * Capture serializable facts from the run-local production broker after the
 * selected event has passed through Harvester. No expected values are added.
 */
function projectLegacyPositionReducerGraphOrders({ scenarioContext }) {
  return scenarioContext.submissions.map((submission) => {
    if (submission.acknowledgedOrder !== undefined) {
      return Object.freeze({
        ...projectSubmittedOrder({
          order: submission.acknowledgedOrder,
        }),
        type: submission.acknowledgedOrder.type,
        strategyId: submission.strategyId,
      })
    }
    return Object.freeze({
      strategyId: submission.strategyId,
      side: submission.side,
      type: submission.type,
      price: submission.price,
      quantity: submission.quantity,
      executedQuantity: "0",
      status: submission.status ?? "REJECTED",
    })
  })
}

function projectLegacyPositionReducerGraphOrderIdentities({ scenarioContext }) {
  return scenarioContext.submissions
    .filter((submission) => submission.acknowledgedOrder !== undefined)
    .map((submission) => Object.freeze({
      strategyId: submission.strategyId,
      side: submission.side,
      brokerOrderId: submission.acknowledgedOrder.brokerOrderId,
      clientOrderId: submission.acknowledgedOrder.clientOrderId,
    }))
}

function findLatestScenarioOrder({ orders, side, strategyId }) {
  return orders
    .filter((order) =>
      order.side === side &&
      (strategyId === undefined || order.strategyId === strategyId))
    .at(-1)
}

function selectLegacyPositionReducerGraphOrders({ orders, definition }) {
  const hasConcurrentStrategies = (definition?.given?.concurrentStrategies?.length ?? 0) > 1
  return {
    buyOrder: findLatestScenarioOrder({
      orders,
      side: "BUY",
      strategyId: hasConcurrentStrategies ? StrategyId.COIN_GRABBER : undefined,
    }),
    recoveryBuyOrder: findLatestScenarioOrder({
      orders,
      side: "BUY",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
    sellOrder: findLatestScenarioOrder({
      orders,
      side: "SELL",
      strategyId: hasConcurrentStrategies ? StrategyId.LEGACY_POSITION_REDUCER : undefined,
    }),
  }
}

function countRejectedScenarioOrders({ orders, side, strategyId }) {
  return orders.filter((order) =>
    order.side === side &&
    order.strategyId === strategyId &&
    order.status === "REJECTED").length
}

function isScenarioOrderSubmitted({ order }) {
  return order !== undefined && order.status !== "REJECTED"
}

// Track the Legacy Position Reducer BUY setup separately from the concurrent Conservative BUY.
function hasMatchingGraphPortfolioFillIds({ brokerFillIds, portfolioAppliedFillIds }) {
  return new Set(brokerFillIds).size === brokerFillIds.length &&
    new Set(portfolioAppliedFillIds).size === portfolioAppliedFillIds.length &&
    brokerFillIds.length === portfolioAppliedFillIds.length &&
    brokerFillIds.every((fillId) => portfolioAppliedFillIds.includes(fillId))
}

function hasMatchingGraphPortfolioFillOwnership({ harvester, portfolio, brokerFills }) {
  return brokerFills.every((fill) => {
    const appliedFill = portfolio.appliedFillFingerprints.find((item) => item.id === fill.id)
    const ownership = harvester.getOrderOwnership({
      clientOrderId: fill.clientOrderId,
      brokerOrderId: fill.brokerOrderId,
    })
    return appliedFill !== undefined &&
      ownership?.strategyId === appliedFill.strategyId &&
      ownership?.positionId === appliedFill.positionId
  })
}

function areGraphPortfolioPositionsNonNegative({ positions }) {
  return positions.every((position) =>
    compareDecimal({
      left: position.quantity.amount,
      right: "0",
    }) >= 0 &&
    compareDecimal({
      left: position.spent.amount,
      right: "0",
    }) >= 0)
}

function createGraphSellOrderOwnership({ harvester, scenarioContext }) {
  const sellSubmission = scenarioContext.submissions
    .filter((submission) => submission.side === "SELL")
    .at(-1)
  const sellOrder = sellSubmission?.acknowledgedOrder
  if (!sellOrder) {
    return null
  }
  const ownership = harvester.getOrderOwnership({
    clientOrderId: sellOrder.clientOrderId,
    brokerOrderId: sellOrder.brokerOrderId,
  })
  if (!ownership) {
    return null
  }
  return Object.freeze({
    strategyId: ownership.strategyId ?? null,
    purpose: ownership.purpose ?? null,
    positionIdPresent: typeof ownership.positionId === "string" && Boolean(ownership.positionId.trim()),
    cycleIdPresent: typeof ownership.cycleId === "string" && Boolean(ownership.cycleId.trim()),
  })
}

function createGraphLprTerminalReconciliationFacts({ scenarioContext }) {
  return Object.freeze(scenarioContext.store.getRecords()
    .filter((record) => record.factType === "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED")
    .map(({ data }) => Object.freeze({
      terminalStatus: data.terminalStatus ?? null,
      accountingApplied: data.accountingApplied === true,
      eligible: data.eligible === true,
      appliedFillCount: Array.isArray(data.appliedFillIds) ? data.appliedFillIds.length : 0,
    })))
}

function createLegacyPositionReducerGraphPortfolioEvidence({ harvester, scenarioContext }) {
  const portfolio = harvester?.portfolio
  if (!portfolio ||
      !Array.isArray(portfolio.positions) ||
      !Array.isArray(portfolio.appliedFillIds) ||
      !Array.isArray(portfolio.appliedFillFingerprints) ||
      typeof harvester.getOrderOwnership !== "function") {
    throw new TypeError("Production graph evidence requires the live Harvester Portfolio and ownership reader.")
  }
  const brokerFills = [...scenarioContext.brokerState.fillHistoryByOrder.values()].flat()
  const brokerFillIds = brokerFills.map((fill) => fill.id)
  const portfolioAppliedFillIds = [...portfolio.appliedFillIds]
  const positions = portfolio.positions.map((position) => position.value)
  return Object.freeze({
    positions: Object.freeze(positions),
    brokerFillIds: Object.freeze(brokerFillIds),
    portfolioAppliedFillIds: Object.freeze(portfolioAppliedFillIds),
    portfolioFillIdsMatchBrokerHistory: hasMatchingGraphPortfolioFillIds({
      brokerFillIds,
      portfolioAppliedFillIds,
    }),
    portfolioFillOwnershipMatchesBrokerOrders: hasMatchingGraphPortfolioFillOwnership({
      harvester,
      portfolio,
      brokerFills,
    }),
    portfolioPositionsAreNonNegative: areGraphPortfolioPositionsNonNegative({ positions }),
    sellOrderOwnership: createGraphSellOrderOwnership({ harvester,
scenarioContext }),
    lprTerminalReconciliationFacts: createGraphLprTerminalReconciliationFacts({ scenarioContext }),
  })
}

function appendPortfolioAccountingAssertions({ assertions, portfolioEvidence }) {
  const checks = [
    [
      "every simulated broker fill is applied exactly once to the production Portfolio",
      portfolioEvidence.portfolioFillIdsMatchBrokerHistory,
    ],
    [
      "every production Portfolio fill retains its registered strategy and Position ownership",
      portfolioEvidence.portfolioFillOwnershipMatchesBrokerOrders,
    ],
    [
      "production Portfolio Positions retain non-negative quantity and cost basis",
      portfolioEvidence.portfolioPositionsAreNonNegative,
    ],
  ]
  for (const [name, passed] of checks) {
    assertions.push(Object.freeze({
      name,
      actual: passed,
      expected: true,
      passed,
    }))
  }
}

function readLegacyPositionReducerGraphOrderField({ order, field, fallback }) {
  return order?.[field] ?? fallback
}

function createLegacyPositionReducerGraphDecision({ recoveryBuyOrder }) {
  if (!recoveryBuyOrder) {
    return null
  }
  return {
    strategyId: recoveryBuyOrder.strategyId,
    action: recoveryBuyOrder.side,
  }
}

function countLegacyPositionReducerGraphSubmissions({ scenarioContext, side }) {
  return scenarioContext.submissions.filter((submission) => submission.side === side).length
}

function createLegacyPositionReducerGraphOrderLifecycleState({
  buyOrder,
  recoveryBuyOrder,
  sellOrder,
}) {
  return {
    decision: createLegacyPositionReducerGraphDecision({ recoveryBuyOrder }),
    buyOrderSubmitted: isScenarioOrderSubmitted({ order: buyOrder }),
    sellOrderSubmitted: isScenarioOrderSubmitted({ order: sellOrder }),
    buyOrderStatus: readLegacyPositionReducerGraphOrderField({
      order: buyOrder,
      field: "status",
      fallback: "NOT_SUBMITTED",
    }),
    sellOrderStatus: readLegacyPositionReducerGraphOrderField({
      order: sellOrder,
      field: "status",
      fallback: "NOT_SUBMITTED",
    }),
    sellOrderPrice: readLegacyPositionReducerGraphOrderField({
      order: sellOrder,
      field: "price",
      fallback: null,
    }),
    sellOrderQuantity: readLegacyPositionReducerGraphOrderField({
      order: sellOrder,
      field: "quantity",
      fallback: null,
    }),
    sellOrderStrategyId: readLegacyPositionReducerGraphOrderField({
      order: sellOrder,
      field: "strategyId",
      fallback: null,
    }),
    recoveryBuyOrderStatus: readLegacyPositionReducerGraphOrderField({
      order: recoveryBuyOrder,
      field: "status",
      fallback: "NOT_SUBMITTED",
    }),
    recoveryBuyExecutedQuantity: readLegacyPositionReducerGraphOrderField({
      order: recoveryBuyOrder,
      field: "executedQuantity",
      fallback: "0",
    }),
    buyExecutedQuantity: readLegacyPositionReducerGraphOrderField({
      order: buyOrder,
      field: "executedQuantity",
      fallback: "0",
    }),
    sellExecutedQuantity: readLegacyPositionReducerGraphOrderField({
      order: sellOrder,
      field: "executedQuantity",
      fallback: "0",
    }),
  }
}

function createLegacyPositionReducerGraphSubmissionState({ scenarioContext }) {
  return {
    brokerSubmissionCallCount: scenarioContext.submissions.length,
    sellSubmissionCallCount: countLegacyPositionReducerGraphSubmissions({
      scenarioContext,
      side: "SELL",
    }),
  }
}

function createLegacyPositionReducerGraphOrderBusinessState({
  buyOrder,
  recoveryBuyOrder,
  sellOrder,
  scenarioContext,
}) {
  return {
    ...createLegacyPositionReducerGraphOrderLifecycleState({
      buyOrder,
      recoveryBuyOrder,
      sellOrder,
    }),
    ...createLegacyPositionReducerGraphSubmissionState({ scenarioContext }),
  }
}

function createLegacyPositionReducerGraphPortfolioBusinessState({ portfolioEvidence }) {
  return {
    positions: portfolioEvidence.positions,
    sellOrderOwnership: portfolioEvidence.sellOrderOwnership,
    lprTerminalReconciliationFactCount: portfolioEvidence.lprTerminalReconciliationFacts.length,
    lprTerminalReconciliationFacts: portfolioEvidence.lprTerminalReconciliationFacts,
    positionQuantities: portfolioEvidence.positions.map((position) => position.quantity.amount),
    positionSpentAmounts: portfolioEvidence.positions.map((position) => position.spent.amount),
    brokerFillCount: portfolioEvidence.brokerFillIds.length,
    portfolioAppliedFillCount: portfolioEvidence.portfolioAppliedFillIds.length,
    portfolioAppliedFillIds: portfolioEvidence.portfolioAppliedFillIds,
    brokerFillIds: portfolioEvidence.brokerFillIds,
  }
}

function createLegacyPositionReducerGraphBusinessState({ orders, definition, portfolioEvidence, scenarioContext }) {
  const { buyOrder, recoveryBuyOrder, sellOrder } = selectLegacyPositionReducerGraphOrders({
    orders,
    definition,
  })
  return Object.freeze({
    ...createLegacyPositionReducerGraphOrderBusinessState({
      buyOrder,
      recoveryBuyOrder,
      sellOrder,
      scenarioContext,
    }),
    rejectedBuySubmissionCount: countRejectedScenarioOrders({
      orders,
      side: "BUY",
      strategyId: StrategyId.COIN_GRABBER,
    }),
    rejectedRecoveryBuySubmissionCount: countRejectedScenarioOrders({
      orders,
      side: "BUY",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
    orders,
    orderIdentities: Object.freeze(projectLegacyPositionReducerGraphOrderIdentities({ scenarioContext })),
    ...createLegacyPositionReducerGraphPortfolioBusinessState({ portfolioEvidence }),
  })
}

function createLegacyPositionReducerGraphAssertions({
  definition,
  targetNode,
  transition,
  event,
  result,
  businessState,
  blockedBrokerOperations,
  portfolioEvidence,
  scenarioContext,
}) {
  const expectedBusinessState = targetNode?.kind === "TERMINAL"
    ? targetNode.expectedState ?? definition.then ?? {}
    : {}
  const assertions = Object.entries(expectedBusinessState).map(([key, expected]) => {
    const actual = businessState[key]
    return Object.freeze({
      name: `terminal production graph business state matches canonical Then field "${key}"`,
      actual,
      expected,
      passed: isDeepStrictEqual(actual, expected),
    })
  })
  const eventPath = event?.type === "MARKET_TICK"
    ? "production market-data path"
    : "production user-data event path"
  assertions.push(Object.freeze({
    name: `selected external event is injected through the ${eventPath}`,
    actual: result?.eventType ?? null,
    expected: transition.eventType,
    passed: result?.eventType === transition.eventType && event?.type === transition.eventType,
  }))
  appendPortfolioAccountingAssertions({
    assertions,
    portfolioEvidence,
    scenarioContext,
  })
  assertions.push(Object.freeze({
    name: "production graph execution is contained by the HSR broker boundary",
    actual: blockedBrokerOperations.length,
    expected: 0,
    passed: blockedBrokerOperations.length === 0,
  }))
  return Object.freeze(assertions)
}

function createGraphEventInputEvidence({ event }) {
  return {
    price: event.price === undefined ? null : String(event.price),
    quantity: event.quantity === undefined ? null : String(event.quantity),
  }
}

function createGraphOrderResultEvidence({ order }) {
  return {
    orderStatus: order?.status ?? null,
    executedQuantity: order?.executedQuantity?.amount ?? null,
  }
}

function createGraphFillResultEvidence({ fill }) {
  return {
    fillQuantity: fill?.quantity?.amount ?? null,
    fillPrice: fill?.price?.amount ?? null,
    fillQuoteQuantity: fill?.quoteQuantity?.amount ?? null,
  }
}

function createGraphEventResultEvidence({ result }) {
  return {
    ...createGraphOrderResultEvidence({ order: result?.executedOrder }),
    ...createGraphFillResultEvidence({ fill: result?.fill }),
  }
}

function createGraphEventEvidence({ event, scenarioContext, result }) {
  return Object.freeze({
    source: event.type === "MARKET_TICK"
      ? "scenarioContext.emitPrice"
      : "scenarioContext.emitUserDataEvent",
    symbol: scenarioContext.market.symbol,
    ...createGraphEventInputEvidence({ event }),
    ...createGraphEventResultEvidence({ result }),
  })
}

function createLegacyPositionReducerGraphTrace({ event, scenarioContext, result }) {
  const trace = []
  if (event.type === "MARKET_TICK") {
    trace.push(Object.freeze({
      source: "Harvester.startMarketData",
      eventType: event.type,
    }))
  }
  trace.push(createGraphEventEvidence({
    event,
    scenarioContext,
    result,
  }))
  return Object.freeze(trace)
}

export function captureLegacyPositionReducerProductionGraphEvidence({
  definition,
  transition,
  event,
  toNodeId,
  context,
  result,
  graph,
}) {
  const { harvester, scenarioContext } = context
  if (!harvester || !scenarioContext) {
    throw new TypeError("Legacy Position Reducer graph evidence requires the production Harvester and runtime context.")
  }
  const orders = projectLegacyPositionReducerGraphOrders({ scenarioContext })
  const portfolioEvidence = createLegacyPositionReducerGraphPortfolioEvidence({
    harvester,
    scenarioContext,
  })
  const businessState = createLegacyPositionReducerGraphBusinessState({
    orders,
    definition,
    portfolioEvidence,
    scenarioContext,
  })
  const activeGraph = graph ?? definition.graph
  const targetNode = activeGraph.nodes.find((node) => node.id === toNodeId)
  const blockedBrokerOperations = scenarioContext.getBlockedBrokerOperations()
  const assertions = createLegacyPositionReducerGraphAssertions({
    definition,
    targetNode,
    transition,
    event,
    result,
    businessState,
    blockedBrokerOperations,
    portfolioEvidence,
    scenarioContext,
  })
  return Object.freeze({
    source: "production-harvester-runtime",
    orders: Object.freeze(orders),
    businessState,
    assertions,
    trace: createLegacyPositionReducerGraphTrace({
      event,
      scenarioContext,
      result,
    }),
    submissionCount: scenarioContext.submissions.length,
    marketResult: result?.marketResult ?? null,
    blockedBrokerOperations: Object.freeze(
      blockedBrokerOperations.map((entry) => ({
        operation: entry.operation,
        code: entry.code,
      })),
    ),
  })
}

// Historical HSR adapter exports retained while consumers migrate to LPR.
export const captureRecoverySellerProductionGraphEvidence = captureLegacyPositionReducerProductionGraphEvidence
export const evaluateRecoverySellerProductionGraphGuard = evaluateLegacyPositionReducerProductionGraphGuard
export const executeRecoverySellerHarvesterScenario = executeLegacyPositionReducerHarvesterScenario


function assertNoActionScenarioWorkerActive({ signal } = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
}

async function evaluateNoActionScenarioMarketEvent({ harvester, scenarioContext, signal } = {}) {
  assertNoActionScenarioWorkerActive({ signal })
  const { emitBookTicker, emitPrice, market, input } = scenarioContext
  await harvester.startMarketData()
  await emitBookTicker(market.symbol, createBookTicker({
    symbol: market.symbol,
    price: input.marketPrice,
    priceIncrement: input.priceIncrement,
    timestamp: scenarioContext.now(),
  }))
  const marketResult = await emitPrice(market.symbol, {
    symbol: market.symbol,
    price: input.marketPrice,
    timestamp: scenarioContext.now(),
  })
  assertNoActionScenarioWorkerActive({ signal })
  return marketResult
}

function findScenarioOpenOrdersAudit(loggerRecords) {
  return loggerRecords.find(({ record }) =>
    record?.message === "Account-wide open-orders snapshot recorded; unowned orders remain external and untouched")
}

function findScenarioStrategyHealthTransition({ loggerRecords, symbol, reasonCode }) {
  return loggerRecords.find(({ record }) =>
    record?.message === "Harvester strategy market status changed" &&
    record.strategyId === "legacy-position-reducer" &&
    record.symbol === symbol &&
    record.reasonCode === reasonCode)
}

function createDecisionObservations(decision = {}) {
  return {
    decisionOutcome: decision.outcome ?? null,
    decisionReasonCode: decision.reasonCode ?? null,
  }
}

function createStrategyHealthObservations(transition) {
  const record = transition?.record ?? {}
  return {
    strategyHealthStatus: record.status ?? null,
    strategyHealthReasonCode: record.reasonCode ?? null,
    strategyEvaluationCount: record.evaluationCount ?? 0,
  }
}

function createOpenOrdersObservations(audit) {
  const record = audit?.record ?? {}
  return {
    accountOpenOrdersReadiness: record.readiness ?? null,
    externalOrderSymbols: Object.freeze([...(record.symbols ?? [])].sort()),
  }
}

function readNoActionScenarioObservations({ marketResult, scenarioContext, market } = {}) {
  const decision = marketResult?.data?.legacyPositionReducer?.decision ?? {}
  const openOrdersAudit = findScenarioOpenOrdersAudit(scenarioContext.loggerRecords)
  const strategyHealthTransition = findScenarioStrategyHealthTransition({
    loggerRecords: scenarioContext.loggerRecords,
    symbol: market.symbol,
    reasonCode: decision.reasonCode,
  })
  const operationalStateRecords = scenarioContext.store.getRecords()
  const brokerMutationCount = scenarioContext.brokerBoundaryTrace.filter(({ type, operation }) =>
    type === "SIMULATED_BROKER_OPERATION" &&
    ["placeOrder", "cancelOrder"].includes(operation)).length
  return Object.freeze({
    ...createDecisionObservations(decision),
    ...createStrategyHealthObservations(strategyHealthTransition),
    ...createOpenOrdersObservations(openOrdersAudit),
    externalOpenOrderCount: scenarioContext.brokerState.externalOpenOrders.length,
    submissionIntentCount: operationalStateRecords.filter(({ factType }) =>
      factType === "ORDER_SUBMISSION_INTENT").length,
    brokerMutationCount,
    submittedOrderCount: scenarioContext.submissions.length,
  })
}

function createNoActionScenarioAssertions({ actual, expected } = {}) {
  return Object.freeze(Object.entries(expected).map(([field, expectedValue]) =>
    Object.freeze({
      name: `production LPR runtime ${field} matches the canonical no-action oracle`,
      passed: isDeepStrictEqual(actual[field], expectedValue),
      actual: actual[field],
      expected: expectedValue,
    })))
}

function createNoActionScenarioTrace({ input, marketResult, actual, assertions, scenarioContext } = {}) {
  return Object.freeze([
    Object.freeze({
      id: "input-1",
      kind: "input",
      label: "Configured ADAUSDT LPR pair and deterministic external-order fixture",
      inputs: {
        symbol: input.symbol,
        externalOrdersPolicy: input.externalOrdersPolicy,
        externalOpenOrderSymbol: input.externalOpenOrderSymbol,
      },
    }),
    Object.freeze({
      id: "runtime-1",
      kind: "production-runtime",
      label: "Start the real Harvester runtime and inject the subscribed market-price event",
      source: "startHarvester",
      outputs: {
        marketDataStarted: true,
        marketResultOk: marketResult?.ok === true,
      },
    }),
    Object.freeze({
      id: "decision-1",
      kind: "production-domain-decision",
      label: "LPR dispatcher result from the production market event",
      source: "createLegacyPositionReducerRuntimeDispatch",
      outputs: actual,
    }),
    Object.freeze({
      id: "diagnostics-1",
      kind: "runtime-diagnostics",
      label: "Sanitized LPR decision and admission traces emitted through WARN",
      source: "DEBUG_LPR_SELL_ORDER",
      outputs: summarizeLegacyPositionReducerEvaluationTrace({ scenarioContext }),
    }),
    Object.freeze({
      id: "assertions-1",
      kind: "assertion",
      label: "Compare the no-action decision and absence of LPR submission with the canonical oracle",
      outputs: assertions,
    }),
  ])
}

export async function executeLegacyPositionReducerHarvesterNoActionScenario({
  definition,
  runId,
  context,
  signal,
}) {
  const { harvester, scenarioContext } = context ?? {}
  if (!harvester || !scenarioContext) {
    throw new TypeError("Production LPR no-action scenarios require the started Harvester runtime and simulation ports.")
  }
  setScenarioOrderOwnershipReader({
    harvester,
    scenarioContext,
  })
  const marketResult = await evaluateNoActionScenarioMarketEvent({
    harvester,
    scenarioContext,
    signal,
  })
  const { market, input } = scenarioContext
  const actual = readNoActionScenarioObservations({
    marketResult,
    scenarioContext,
    market,
  })
  const expected = definition.then
  const assertions = createNoActionScenarioAssertions({
    actual,
    expected,
  })
  const passed = assertions.every(({ passed: assertionPassed }) => assertionPassed)
  const output = Object.freeze({
    ...actual,
    expected,
    assertions,
    passed,
  })
  return Object.freeze({
    runId,
    strategyId: "LPR",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output,
    expected,
    assertions,
    passed,
    trace: createNoActionScenarioTrace({
      input,
      marketResult,
      actual,
      assertions,
      scenarioContext,
    }),
    diagnostics: Object.freeze(passed ? [] : assertions.filter(({ passed: assertionPassed }) => !assertionPassed)),
    source: "production-harvester-runtime",
  })
}
