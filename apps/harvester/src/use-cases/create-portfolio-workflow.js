import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { addDecimal, compareDecimal, maxDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { Portfolio } from "../domain/portfolio/portfolio.js"
import { StrategyId } from "../domain/strategies/strategy-ids.js"
import { RecoveryLedger } from "../domain/strategies/conservative/recovery-ledger.js"
import { assertTerminalRecoverySellOrder } from "../domain/orders/assert-terminal-recovery-sell-order.js"
import { evaluateRecoveryCompletion } from "../domain/strategies/conservative/recovery-completion.js"
import { makeProcessMarketPrice } from "./process-market-price.js"
import { updateTradingAccounting as applyTradingAccounting } from "./strategies/coin-grabber-conservative/update-trading-accounting.js"
import { updateAggressiveTradingAccounting as applyAggressiveTradingAccounting } from "./strategies/coin-grabber-aggressive/update-trading-accounting.js"
import {
  createAggressiveInventoryBasisLedger,
  createAggressiveSellAllocationFingerprint,
} from "../domain/strategies/aggressive/aggressive-inventory-basis.js"
import { resolveAggressiveSellFillAllocations } from "../domain/strategies/aggressive/resolve-aggressive-sell-fill-allocations.js"
import { createFillFingerprint } from "../domain/fills/fill-fingerprint.js"
import {
  closeAggressiveGridActiveLot,
  createAggressiveGridRuntimeState,
  markAggressiveGridBuySubmitted,
  recordAggressiveGridBuyFill,
  releaseAggressiveGridBuyReservation,
} from "../domain/strategies/aggressive/aggressive-grid-runtime-state.js"

const aggressiveInventoryBasisLedgersBySharedState = new WeakMap()
const aggressiveGridStatesBySharedState = new WeakMap()
const aggressiveGridTerminalOrdersBySharedState = new WeakMap()

function getAggressiveInventoryBasisLedgers({ state } = {}) {
  if (state.aggressiveInventoryBasisLedgers instanceof Map) {
    return state.aggressiveInventoryBasisLedgers
  }
  let ledgers = aggressiveInventoryBasisLedgersBySharedState.get(state)
  if (!ledgers) {
    ledgers = new Map()
    aggressiveInventoryBasisLedgersBySharedState.set(state, ledgers)
  }
  return ledgers
}

function getAggressiveGridTerminalOrders({ state } = {}) {
  if (state.aggressiveGridTerminalOrders instanceof Map) {
    return state.aggressiveGridTerminalOrders
  }
  let orders = aggressiveGridTerminalOrdersBySharedState.get(state)
  if (!orders) {
    orders = new Map()
    aggressiveGridTerminalOrdersBySharedState.set(state, orders)
  }
  return orders
}

function createAggressiveGridTerminalOrderFingerprint({ order, canonicalFills } = {}) {
  const fillFingerprints = canonicalFills
    .map((fill) => createFillFingerprint({ fill }))
    .sort()
  return JSON.stringify({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    marketId: order.market.id,
    side: order.side,
    status: order.status,
    executedQuantity: order.executedQuantity.amount,
    fillFingerprints,
  })
}

function resolveAggressiveGridTerminalOrderReplay({
  state,
  order,
  canonicalFills,
} = {}) {
  const terminalOrders = getAggressiveGridTerminalOrders({ state })
  const fingerprint = createAggressiveGridTerminalOrderFingerprint({
    order,
    canonicalFills,
  })
  const existing = terminalOrders.get(order.clientOrderId)
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      throw new Error("GC grid terminal order replay conflicts with previously reconciled fill history")
    }
    return {
      terminalOrders,
      fingerprint,
      existing,
    }
  }
  return {
    terminalOrders,
    fingerprint,
    existing: undefined,
  }
}

function getAggressiveGridStates({ state } = {}) {
  if (state.aggressiveGridStates instanceof Map) {
    return state.aggressiveGridStates
  }
  let gridStates = aggressiveGridStatesBySharedState.get(state)
  if (!gridStates) {
    gridStates = new Map()
    aggressiveGridStatesBySharedState.set(state, gridStates)
  }
  return gridStates
}

function validateAggressiveGridTransitionInput({ marketId, gridDepth, transition } = {}) {
  if (typeof marketId !== "string" || !marketId.trim()) {
    throw new TypeError("Aggressive grid state transition requires marketId")
  }
  if (!Number.isSafeInteger(gridDepth) || gridDepth < 1 || gridDepth > 20) {
    throw new RangeError("Aggressive grid state transition gridDepth must be an integer from 1 to 20")
  }
  if (typeof transition !== "function") {
    throw new TypeError("Aggressive grid state transition requires a transition function")
  }
}
import {
  createPortfolioLogSummary,
  createPortfolioStatsLogSummary,
  createPositionLogSummary,
  createRecoveryLedgerLogSummary,
} from "../application/logging/trading-state-log-summary.js"

function enqueueAccountingTransition({ state, transition }) {
  const task = state.updateQueue.then(transition)
  state.updateQueue = task.then(() => undefined, () => undefined)
  return task
}

function evaluateStrategyWithPortfolioState({ state, evaluateStrategy, logger, input = {} }) {
  const marketId = input.marketMetadata?.market?.id
  const recoveryLedger = marketId ? state.recoveryLedgers.get(marketId) : undefined
  logger.debug?.({
    message: "Strategy evaluation input",
    symbol: input.marketPrice?.symbol,
    marketPrice: input.marketPrice,
    lastBuyPrice: input.lastBuyPrice,
    activeOrders: input.activeOrders,
    pairConfig: input.pairConfig,
    settings: input.settings,
    portfolio: createPortfolioLogSummary({
      portfolio: state.portfolio,
      marketId,
      strategyId: StrategyId.COIN_GRABBER,
    }),
    recoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
  const decision = evaluateStrategy(input)
  logger.debug?.({
    message: "Strategy evaluation result",
    symbol: input.marketPrice?.symbol,
    action: decision?.action,
    reason: decision?.reason,
    actions: decision?.actions,
    position: decision?.position,
    recoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
  return decision
}

function collectThirdAssetCommissions({ fill }) {
  const thirdAssetCommissions = new Map()
  for (const commission of fill.commissions ?? []) {
    const { amount } = commission
    if (amount.asset.id === fill.market.baseAsset.id ||
        amount.asset.id === fill.market.quoteAsset.id ||
        compareDecimal({ left: amount.amount, 
          right: "0" }) <= 0) {
      continue
    }
    const existingCode = thirdAssetCommissions.get(amount.asset.id)
    if (existingCode !== undefined && existingCode !== amount.asset.code) {
      return toResult({ error: new Error("Third-asset commission ID maps to contradictory asset codes") })
    }
    thirdAssetCommissions.set(amount.asset.id, amount.asset.code)
  }
  return thirdAssetCommissions
}

function logExecutionReceived({ logger, fill, previousPosition, currentLedger }) {
  const commissionFacts = (fill.commissions ?? []).map(({ amount } = {}) => ({
    amount: amount?.amount,
    asset: amount?.asset?.code,
    assetId: amount?.asset?.id,
  }))
  logger.debug?.({
    message: "Execution received",
    executionId: fill.id,
    tradeId: fill.tradeId,
    brokerOrderId: fill.brokerOrderId,
    clientOrderId: fill.clientOrderId,
    marketId: fill.market.id,
    symbol: fill.market.symbol,
    side: fill.side,
    liquidityRole: fill.liquidityRole,
    executedAt: fill.executedAt,
    price: fill.price?.amount,
    quantity: fill.quantity?.amount,
    quoteQuantity: fill.quoteQuantity?.amount,
    commissionStatus: fill.commissionStatus,
    commissions: commissionFacts,
    thirdAssetCommissionQuoteValues: (fill.commissions ?? [])
      .filter(({ amount } = {}) => amount?.asset?.id !== fill.market.baseAsset.id &&
        amount?.asset?.id !== fill.market.quoteAsset.id)
      .map(({ quoteValue } = {}) => quoteValue?.amount ?? null),
    previousPosition: createPositionLogSummary({ position: previousPosition }),
    previousRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: currentLedger }),
  })
}

async function captureThirdAssetCommissionBaselines({ onCommissionAsset, logger, fill, commissions }) {
  if (commissions.size === 0) {
    return
  }
  try {
    if (typeof onCommissionAsset !== "function") {
      throw new Error("Third-asset commission baseline capture is unavailable")
    }
    for (const [assetId, assetCode] of commissions) {
      const baselineResult = await onCommissionAsset({ assetId, 
        assetCode })
      if (baselineResult?.ok !== true) {
        throw baselineResult?.errors?.[0] ?? new Error(`Unable to persist the third-asset commission baseline for ${assetCode}`)
      }
    }
  } catch (error) {
    logger.warning?.({
      message: "third-asset commission baseline was not persisted; account reconciliation will fail closed",
      executionId: fill.id,
      tradeId: fill.tradeId,
      symbol: fill.market.symbol,
      errors: [{ name: error?.name, 
        message: error?.message ?? String(error) }],
    })
  }
}

async function persistExecutionFill({ onOperationalStateExecutionFill, fill }) {
  if (!onOperationalStateExecutionFill) {
    return undefined
  }
  let durableResult
  try {
    durableResult = await onOperationalStateExecutionFill({ fill })
  } catch (error) {
    return toResult({ error })
  }
  if (durableResult?.ok !== true || durableResult.data?.durable !== true) {
    return toResult({
      errors: durableResult?.errors?.length
        ? durableResult.errors
        : [new Error("Execution-fill fact append did not confirm durable commitment")],
    })
  }
  return undefined
}

function hasPortfolioStatsChanged({ previousPosition, nextPosition }) {
  return [
    [previousPosition?.baseQuantity.amount, nextPosition?.baseQuantity.amount],
    [previousPosition?.freeBaseQuantity.amount, nextPosition?.freeBaseQuantity.amount],
    [previousPosition?.totalBaseQuantity.amount, nextPosition?.totalBaseQuantity.amount],
    [previousPosition?.spent.amount, nextPosition?.spent.amount],
    [previousPosition?.quoteNetCashFlow.amount, nextPosition?.quoteNetCashFlow.amount],
  ].some(([previous, next]) => compareDecimal({
    left: previous ?? "0",
    right: next ?? "0",
  }) !== 0)
}

function subtractPositionAmount({ nextPosition, previousPosition, field }) {
  return subtractDecimal({
    left: nextPosition?.[field]?.amount ?? "0",
    right: previousPosition?.[field]?.amount ?? "0",
  })
}

function createOutstandingRecoveryAmountDelta({ nextPosition, previousPosition, nextLedger, currentLedger }) {
  const nextOutstanding = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: nextPosition?.spent.amount ?? "0",
      right: nextLedger.netSellProceeds,
    }),
  })
  const previousOutstanding = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: previousPosition?.spent.amount ?? "0",
      right: currentLedger.netSellProceeds,
    }),
  })
  return subtractDecimal({
    left: nextOutstanding,
    right: previousOutstanding,
  })
}

function createRealizedNetProfitDelta({ nextPosition, previousPosition, nextLedger, currentLedger }) {
  const nextProfit = subtractDecimal({
    left: nextLedger.netSellProceeds,
    right: nextPosition?.spent.amount ?? "0",
  })
  const previousProfit = subtractDecimal({
    left: currentLedger.netSellProceeds,
    right: previousPosition?.spent.amount ?? "0",
  })
  return subtractDecimal({
    left: nextProfit,
    right: previousProfit,
  })
}

function createExecutionAccountingDelta({ nextPosition, previousPosition, nextLedger, currentLedger }) {
  return {
    portfolioActiveBase: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "baseQuantity",
    }),
    portfolioFreeBase: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "freeBaseQuantity",
    }),
    portfolioQuoteCashFlow: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "quoteNetCashFlow",
    }),
    positionSpent: subtractPositionAmount({
      nextPosition,
      previousPosition,
      field: "spent",
    }),
    netSellProceeds: subtractDecimal({
      left: nextLedger.netSellProceeds,
      right: currentLedger.netSellProceeds,
    }),
    outstandingRecoveryAmount: createOutstandingRecoveryAmountDelta({
      nextPosition,
      previousPosition,
      nextLedger,
      currentLedger,
    }),
    realizedNetProfit: createRealizedNetProfitDelta({
      nextPosition,
      previousPosition,
      nextLedger,
      currentLedger,
    }),
  }
}

function logExecutionAccounted({ logger, fill, result, previousPosition, currentLedger, nextPosition, nextLedger }) {
  if (result.data.applied === true && hasPortfolioStatsChanged({ previousPosition, 
    nextPosition })) {
    const portfolioStats = createPortfolioStatsLogSummary({ position: nextPosition })
    if (portfolioStats) {
      logger.info?.(portfolioStats)
    }
  }
  logger.debug?.({
    message: "Execution accounted",
    executionId: fill.id,
    tradeId: fill.tradeId,
    symbol: fill.market.symbol,
    applied: result.data.applied,
    duplicate: result.data.duplicate,
    nextPosition: createPositionLogSummary({ position: nextPosition }),
    nextRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: nextLedger }),
    accountingDelta: createExecutionAccountingDelta({
      nextPosition,
      previousPosition,
      nextLedger,
      currentLedger,
    }),
  })
}

function logExecutionRejected({ logger, fill, result, previousPortfolio, currentLedger }) {
  logger.error?.({
    message: "accounting execution rejected",
    executionId: fill.id,
    tradeId: fill.tradeId,
    symbol: fill.market.symbol,
    errors: (result.errors ?? []).map((error) => ({
      name: error?.name,
      message: error?.message ?? String(error),
      stack: error?.stack,
    })),
    unchangedPortfolio: createPortfolioLogSummary({
      portfolio: previousPortfolio,
      marketId: fill.market.id,
    }),
    unchangedRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: currentLedger }),
  })
}

function prepareTradingAccounting({
        state,
        fill,
        logger,
      }) {
  if (!(fill instanceof Fill)) {
    logger.error?.({
      message: "accounting rejected non-canonical fill",
      fillType: fill?.constructor?.name ?? typeof fill,
    })
    return { result: toResult({ error: new TypeError("updateTradingAccounting requires a canonical Fill") }) }
  }

  const thirdAssetCommissions = collectThirdAssetCommissions({ fill })
  if (thirdAssetCommissions?.ok === false) {
    return { result: thirdAssetCommissions }
  }
  const previousPortfolio = state.portfolio
  const currentLedger = state.recoveryLedgers.get(fill.market.id) ??
    RecoveryLedger.empty({ market: fill.market })
  const previousPosition = previousPortfolio.getPosition({
    marketId: fill.market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  logExecutionReceived({
    logger,
    fill,
    previousPosition,
    currentLedger,
  })
  return {
    previousPortfolio,
    currentLedger,
    previousPosition,
    thirdAssetCommissions,
  }
}

async function persistTradingAccountingEffects({
  fill,
  result,
  thirdAssetCommissions,
  onCommissionAsset,
  onOperationalStateExecutionFill,
  logger,
}) {
  if (!result.ok || result.data.applied !== true) {
    return undefined
  }
  if (thirdAssetCommissions.size > 0) {
    await captureThirdAssetCommissionBaselines({
      onCommissionAsset,
      logger,
      fill,
      commissions: thirdAssetCommissions,
    })
  }
  if (!onOperationalStateExecutionFill) {
    return undefined
  }
  return persistExecutionFill({ onOperationalStateExecutionFill,
    fill })
}

function publishTradingAccountingResult({ state, fill, logger, result, prepared } = {}) {
  if (result.ok) {
    state.portfolio = result.data.portfolio
    state.recoveryLedgers.set(fill.market.id, result.data.recoveryLedger)
    const nextPosition = state.portfolio.getPosition({
      marketId: fill.market.id,
      strategyId: StrategyId.COIN_GRABBER,
    })
    logExecutionAccounted({
      logger,
      fill,
      result,
      previousPosition: prepared.previousPosition,
      currentLedger: prepared.currentLedger,
      nextPosition,
      nextLedger: result.data.recoveryLedger,
    })
    return
  }
  logExecutionRejected({
    logger,
    fill,
    result,
    previousPortfolio: prepared.previousPortfolio,
    currentLedger: prepared.currentLedger,
  })
}

async function runTradingAccountingTransition({
  state,
  fill,
  logger,
  onCommissionAsset,
  onOperationalStateExecutionFill,
}) {
  const prepared = prepareTradingAccounting({ state,
    fill,
    logger })
  if (prepared.result) {
    return prepared.result
  }
  const result = applyTradingAccounting({
    portfolio: state.portfolio,
    recoveryLedger: prepared.currentLedger,
    fill,
  })
  const durableFailure = await persistTradingAccountingEffects({
    fill,
    result,
    thirdAssetCommissions: prepared.thirdAssetCommissions,
    onCommissionAsset,
    onOperationalStateExecutionFill,
    logger,
  })
  if (durableFailure) {
    return durableFailure
  }
  publishTradingAccountingResult({ state,
    fill,
    logger,
    result,
    prepared })
  return result
}

async function runUpdateTradingAccounting(input = {}) {
  return enqueueAccountingTransition({
    state: input.state,
    transition: () => runTradingAccountingTransition(input),
  })
}

function isAggressiveGridBuyFill({ fill, order, ownership } = {}) {
  return fill.side === "BUY" && (order !== undefined || ownership !== undefined)
}

function hasValidAggressiveGridBuyFillIdentity({ fill, order, ownership } = {}) {
  return order instanceof CanonicalOrder &&
    order.side === "BUY" &&
    order.market.id === fill.market.id &&
    order.brokerOrderId === fill.brokerOrderId &&
    (fill.clientOrderId === undefined || fill.clientOrderId === order.clientOrderId) &&
    ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
    ownership.clientOrderId === order.clientOrderId &&
    ownership.purpose === "GRID_BUY"
}

function getAggressiveGridBuyFillReservation({ state, fill, order } = {}) {
  const gridState = getAggressiveGridStates({ state }).get(fill.market.id)
  if (!gridState) {
    throw new Error("GC grid BUY fill does not have an initialized grid runtime state")
  }
  const reservation = gridState.buyReservations.find((item) =>
    item.reservationId === order.clientOrderId)
  if (!reservation ||
      (reservation.brokerOrderId !== undefined &&
        reservation.brokerOrderId !== order.brokerOrderId)) {
    throw new Error("Aggressive grid BUY fill does not match an active reservation or canonical broker order")
  }
  return {
    gridState,
    reservation,
  }
}

function assertAggressiveGridBuyFillIdentity({ fill, order, ownership } = {}) {
  if (!hasValidAggressiveGridBuyFillIdentity({
    fill,
    order,
    ownership,
  })) {
    throw new Error("GC grid BUY fill requires matching canonical order and GRID_BUY ownership")
  }
}

function assertAggressiveGridBuyFillReplay({ gridState, reservation, order, fill } = {}) {
  const existingLot = gridState.activeLots.find((lot) => lot.lotId === fill.id)
  if (!existingLot ||
      existingLot.reservationId !== reservation.reservationId ||
      existingLot.brokerOrderId !== order.brokerOrderId) {
    throw new Error("Duplicate GC grid BUY fill has no matching applied runtime lot")
  }
}

function getAggressiveGridBuyFillBasisLot({ nextLedger, fill } = {}) {
  const fillLot = nextLedger.lots.find((lot) => lot.buyFillId === fill.id)
  if (!fillLot || fillLot.marketId !== fill.market.id) {
    throw new Error("Applied GC BUY fill has no matching per-BUY inventory basis lot")
  }
  return fillLot
}

function recordAggressiveGridBuyFillState({
  gridState,
  reservation,
  order,
  fill,
  fillLot,
} = {}) {
  const remainingQuoteCommitment = subtractDecimal({
    left: reservation.quoteCommitment,
    right: fillLot.originalQuoteCost,
  })
  return recordAggressiveGridBuyFill({
    state: gridState,
    reservationId: reservation.reservationId,
    brokerOrderId: order.brokerOrderId,
    lotId: fill.id,
    remainingQuoteCommitment,
  })
}

function prepareAggressiveGridBuyFillState({
  state,
  fill,
  order,
  ownership,
  nextLedger,
  applied,
} = {}) {
  if (!isAggressiveGridBuyFill({
    fill,
    order,
    ownership,
  })) {
    return undefined
  }
  assertAggressiveGridBuyFillIdentity({
    fill,
    order,
    ownership,
  })
  const { gridState, reservation } = getAggressiveGridBuyFillReservation({
    state,
    fill,
    order,
  })
  if (!applied) {
    assertAggressiveGridBuyFillReplay({
      gridState,
      reservation,
      order,
      fill,
    })
    return gridState
  }
  const fillLot = getAggressiveGridBuyFillBasisLot({
    nextLedger,
    fill,
  })
  return recordAggressiveGridBuyFillState({
    gridState,
    reservation,
    order,
    fill,
    fillLot,
  })
}

function logAggressiveAccountingRejection({ logger, fill, result } = {}) {
  logger.error?.({
    message: "Aggressive execution accounting rejected",
    executionId: fill?.id,
    symbol: fill?.market?.symbol,
    errors: (result.errors ?? []).map((error) => ({
      name: error?.name,
      message: error?.message ?? String(error),
    })),
  })
  return result
}

function reconcileAggressiveGridBuyAccountingState({
  state,
  fill,
  order,
  ownership,
  nextLedger,
  applied,
  logger,
} = {}) {
  try {
    return toResult({
      data: prepareAggressiveGridBuyFillState({
        state,
        fill,
        order,
        ownership,
        nextLedger,
        applied,
      }),
    })
  } catch (error) {
    logger.error?.({
      message: "Aggressive grid BUY fill reconciliation rejected",
      executionId: fill?.id,
      symbol: fill?.market?.symbol,
      errors: [{
        name: error?.name,
        message: error?.message ?? String(error),
      }],
    })
    return toResult({ error })
  }
}

async function captureAggressiveFillCommissionBaseline({
  fill,
  applied,
  onCommissionAsset,
  logger,
} = {}) {
  if (applied !== true) {
    return
  }
  const thirdAssetCommissions = collectThirdAssetCommissions({ fill })
  if (thirdAssetCommissions instanceof Map) {
    await captureThirdAssetCommissionBaselines({
      onCommissionAsset,
      logger,
      fill,
      commissions: thirdAssetCommissions,
    })
  }
}

function commitAggressiveTradingAccountingState({
  state,
  fill,
  result,
  nextGridState,
  logger,
} = {}) {
  state.portfolio = result.data.portfolio
  getAggressiveInventoryBasisLedgers({ state }).set(fill.market.id, result.data.inventoryBasisLedger)
  if (nextGridState !== undefined) {
    getAggressiveGridStates({ state }).set(fill.market.id, nextGridState)
  }
  logger.debug?.({
    message: "Aggressive execution accounted",
    executionId: fill.id,
    tradeId: fill.tradeId,
    symbol: fill.market.symbol,
    applied: result.data.applied,
    duplicate: result.data.duplicate,
    position: createPositionLogSummary({
      position: state.portfolio.getPosition({
        marketId: fill.market.id,
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      }),
    }),
    ...(nextGridState === undefined ? {} : {
      gridState: {
        reservedQuote: nextGridState.reservedQuote,
        occupiedLevels: nextGridState.occupiedLevels,
        activeLotCount: nextGridState.activeLots.length,
      },
    }),
  })
}

async function runAggressiveTradingAccountingTransition({
  state,
  fill,
  order,
  ownership,
  allocations = [],
  logger,
  onCommissionAsset,
}) {
  const ledgerMap = getAggressiveInventoryBasisLedgers({ state })
  const inventoryBasisLedger = ledgerMap.get(fill?.market?.id) ??
    createAggressiveInventoryBasisLedger()
  const result = applyAggressiveTradingAccounting({
    portfolio: state.portfolio,
    inventoryBasisLedger,
    fill,
    allocations,
  })
  if (!result.ok) {
    return logAggressiveAccountingRejection({
      logger,
      fill,
      result,
    })
  }
  const gridResult = reconcileAggressiveGridBuyAccountingState({
    state,
    fill,
    order,
    ownership,
    nextLedger: result.data.inventoryBasisLedger,
    applied: result.data.applied,
    logger,
  })
  if (!gridResult.ok) {
    return gridResult
  }
  await captureAggressiveFillCommissionBaseline({
    fill,
    applied: result.data.applied,
    onCommissionAsset,
    logger,
  })
  commitAggressiveTradingAccountingState({
    state,
    fill,
    result,
    nextGridState: gridResult.data,
    logger,
  })
  return result
}

function runUpdateAggressiveTradingAccounting(input = {}) {
  return enqueueAccountingTransition({
    state: input.state,
    transition: () => runAggressiveTradingAccountingTransition(input),
  })
}

function createRecoveryCompletionInput({ position, recoveryLedger, keepQuantity, minProfit, inventoryDisposition }) {
  return {
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.baseQuantity.amount,
    keepQuantity,
    minProfit,
    ...(inventoryDisposition === undefined ? {} : { inventoryDisposition }),
  }
}

function stageRecoveryCycleState({ state, marketId, position, recoveryLedger, completion, minProfit }) {
  let nextPortfolio = state.portfolio
  if (compareDecimal({ left: completion.freeQuantity, 
    right: "0" }) > 0) {
    nextPortfolio = nextPortfolio.allocateFreeQuantity({
      marketId,
      strategyId: StrategyId.COIN_GRABBER,
      quantity: completion.freeQuantity,
    })
  }
  nextPortfolio = nextPortfolio.resetRecoveryBasis({ marketId, 
    strategyId: StrategyId.COIN_GRABBER })
  const resetLedger = recoveryLedger.resetCycle({ minProfit, 
    spent: position.spent })
  const nextRecoveryLedgers = new Map(state.recoveryLedgers)
  nextRecoveryLedgers.set(marketId, resetLedger)
  const nextPosition = nextPortfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  return {
    previousPortfolio: state.portfolio,
    previousLedger: recoveryLedger,
    nextPortfolio,
    nextRecoveryLedgers,
    nextPosition,
  }
}

async function persistRecoveryCycleOutcome({
  callback,
  marketId,
  recoveryLedger,
  position,
  sellOrder,
  completion,
  minProfit,
}) {
  if (!callback) {
    return undefined
  }
  const durableResult = await callback({
    marketId,
    recoveryLedger,
    position,
    sellOrder,
    completion,
    minProfit,
    ...(completion.eligible ? { inventoryDisposition: completion.dust ?? null } : {}),
  })
  if (durableResult?.ok !== true || durableResult.data?.durable !== true) {
    return toResult({
      errors: durableResult?.errors?.length
        ? durableResult.errors
        : [new Error(completion.eligible
          ? "Recovery-cycle completion fact did not confirm durable commitment"
          : "Recovery-cycle non-completion fact did not confirm durable commitment")],
    })
  }
  return undefined
}

function logRecoveryCycleCompleted({ logger, marketId, recoveryLedger, completion, staged }) {
  logger.debug?.({
    message: "Recovery cycle completed",
    marketId,
    symbol: recoveryLedger.market.symbol,
    completion,
    previousPosition: createPositionLogSummary({
      position: staged.previousPortfolio.getPosition({
        marketId,
        strategyId: StrategyId.COIN_GRABBER,
      }),
    }),
    nextPosition: createPositionLogSummary({ position: staged.nextPosition }),
    previousRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: staged.previousLedger }),
    nextRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: staged.nextRecoveryLedgers.get(marketId) }),
  })

}

function logRecoveryCycleStats({ logger, position, nextPosition }) {
  const portfolioStatsChanged = [
    [position.baseQuantity.amount, nextPosition.baseQuantity.amount],
    [position.freeBaseQuantity.amount, nextPosition.freeBaseQuantity.amount],
    [position.totalBaseQuantity.amount, nextPosition.totalBaseQuantity.amount],
    [position.spent.amount, nextPosition.spent.amount],
    [position.quoteNetCashFlow.amount, nextPosition.quoteNetCashFlow.amount],
  ].some(([previous, next]) => compareDecimal({ left: previous, 
    right: next }) !== 0)
  if (portfolioStatsChanged) {
    const portfolioStats = createPortfolioStatsLogSummary({ position: nextPosition })
    if (portfolioStats) {
      logger.info?.(portfolioStats)
    }
  }
}

function logRecoveryCycleNotCompleted({ logger, marketId, recoveryLedger, position, completion }) {
  logger.debug?.({
    message: "recovery cycle not completed",
    marketId,
    symbol: recoveryLedger.market.symbol,
    completion,
    unchangedPosition: createPositionLogSummary({ position }),
    unchangedRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
}

function logRecoveryCompletionFailure({ logger, state, marketId, error, recoveryLedger }) {
  logger.error?.({
    message: "recovery completion evaluation failed",
    marketId,
    errorName: error?.name,
    errorMessage: error?.message ?? String(error),
    errorStack: error?.stack,
    unchangedPortfolio: createPortfolioLogSummary({ portfolio: state.portfolio, 
      marketId }),
    unchangedRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
}

function evaluatePortfolioRecoveryCompletion({
  logger,
  marketId,
  position,
  recoveryLedger,
  keepQuantity,
  minProfit,
  inventoryDisposition,
}) {
  const completionInput = createRecoveryCompletionInput({
    position,
    recoveryLedger,
    keepQuantity,
    minProfit,
    inventoryDisposition,
  })
  logger.debug?.({
    message: "recovery completion evaluation input",
    marketId,
    symbol: recoveryLedger.market.symbol,
    completionInput,
    position: createPositionLogSummary({ position }),
    recoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
  const evaluatedCompletion = evaluateRecoveryCompletion(completionInput)
  return Object.freeze({
    ...evaluatedCompletion,
    activeQuantity: completionInput.activeQuantity,
    keepQuantity: completionInput.keepQuantity,
    minProfit: completionInput.minProfit,
  })
}

async function completeEligibleRecoveryCycle({
  state,
  marketId,
  position,
  recoveryLedger,
  sellOrder,
  completion,
  minProfit,
  logger,
  onOperationalStateRecoveryCycleCompleted,
}) {
  const staged = stageRecoveryCycleState({
    state,
    marketId,
    position,
    recoveryLedger,
    completion,
    minProfit,
  })
  const durableFailure = await persistRecoveryCycleOutcome({
    callback: onOperationalStateRecoveryCycleCompleted,
    marketId,
    recoveryLedger,
    position,
    sellOrder,
    completion,
    minProfit,
  })
  if (durableFailure) {
    return durableFailure
  }
  logRecoveryCycleCompleted({ logger, 
    marketId, 
    recoveryLedger, 
    completion, 
    staged })
  state.portfolio = staged.nextPortfolio
  state.recoveryLedgers = staged.nextRecoveryLedgers
  logRecoveryCycleStats({ logger, 
    position, 
    nextPosition: staged.nextPosition })
  return undefined
}

async function recordIneligibleRecoveryCycle({
  marketId,
  position,
  recoveryLedger,
  sellOrder,
  completion,
  minProfit,
  logger,
  onOperationalStateRecoveryCycleNotCompleted,
}) {
  const durableFailure = await persistRecoveryCycleOutcome({
    callback: onOperationalStateRecoveryCycleNotCompleted,
    marketId,
    recoveryLedger,
    position,
    sellOrder,
    completion,
    minProfit,
  })
  if (durableFailure) {
    return durableFailure
  }
  logRecoveryCycleNotCompleted({ logger, 
    marketId, 
    recoveryLedger, 
    position, 
    completion })
  return undefined
}

async function recordRecoveryCycleEvaluation({
  state,
  marketId,
  position,
  recoveryLedger,
  sellOrder,
  completion,
  minProfit,
  logger,
  onOperationalStateRecoveryCycleCompleted,
  onOperationalStateRecoveryCycleNotCompleted,
}) {
  if (completion.eligible) {
    return completeEligibleRecoveryCycle({
      state,
      marketId,
      position,
      recoveryLedger,
      sellOrder,
      completion,
      minProfit,
      logger,
      onOperationalStateRecoveryCycleCompleted,
    })
  }
  return recordIneligibleRecoveryCycle({
    marketId,
    position,
    recoveryLedger,
    sellOrder,
    completion,
    minProfit,
    logger,
    onOperationalStateRecoveryCycleNotCompleted,
  })
}

async function runCompleteRecoveryCycle(input = {}) {
  const { state, marketId } = input
  const recoveryLedger = state.recoveryLedgers.get(marketId)
  const position = state.portfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  if (!recoveryLedger || !position) {
    return toResult({ error: new Error("Cannot complete a recovery cycle without an active Position and RecoveryLedger") })
  }
  try {
    assertTerminalRecoverySellOrder({ sellOrder: input.sellOrder,
      marketId })
    const completion = evaluatePortfolioRecoveryCompletion({
      logger: input.logger,
      marketId,
      position,
      recoveryLedger,
      keepQuantity: input.keepQuantity,
      minProfit: input.minProfit,
      inventoryDisposition: input.inventoryDisposition,
    })
    const failure = await recordRecoveryCycleEvaluation({
      ...input,
      position,
      recoveryLedger,
      completion,
    })
    return failure ?? toResult({ data: completion })
  } catch (error) {
    logRecoveryCompletionFailure({ logger: input.logger,
      state,
      marketId,
      error,
      recoveryLedger })
    return toResult({ error })
  }
}

/**
 * Create the in-memory Portfolio and RecoveryLedger workflow used by Harvester.
 *
 * Owns serialized canonical-fill accounting and atomic recovery-cycle completion.
 * Bootstrap composes this stateful workflow with broker and process lifecycle
 * resources; the domain transitions remain in Portfolio and RecoveryLedger.
 *
 * @param {object} options
 * @param {Function} options.evaluateStrategy Strategy evaluator used by market-price processing.
 * @param {object} options.logger Structured logger used for workflow diagnostics.
 * @param {Portfolio} [options.initialPortfolio] Initial immutable portfolio.
 * @param {Map<string, RecoveryLedger>} [options.initialRecoveryLedgers] Initial market recovery ledgers.
 * @returns {object} Portfolio, accounting, recovery completion, and market-price workflow operations.
 */
function validateSharedPortfolioWorkflowState({
  sharedState,
  initialPortfolio,
  initialRecoveryLedgers,
} = {}) {
  if (sharedState === undefined) {
    return
  }
  if (!sharedState) {
    throw new TypeError("sharedState must be an account workflow state object")
  }
  if (!(sharedState.portfolio instanceof Portfolio)) {
    throw new TypeError("sharedState.portfolio must be a Portfolio")
  }
  if (!(sharedState.recoveryLedgers instanceof Map)) {
    throw new TypeError("sharedState.recoveryLedgers must be a Map")
  }
  if (typeof sharedState.updateQueue?.then !== "function") {
    throw new TypeError("sharedState.updateQueue must be a Promise-like queue")
  }
  if (initialPortfolio !== undefined && initialPortfolio !== sharedState.portfolio) {
    throw new TypeError("initialPortfolio must match sharedState.portfolio")
  }
  if (initialRecoveryLedgers !== undefined && initialRecoveryLedgers !== sharedState.recoveryLedgers) {
    throw new TypeError("initialRecoveryLedgers must match sharedState.recoveryLedgers")
  }
}

function createPortfolioWorkflowState({
  sharedState,
  initialPortfolio,
  initialRecoveryLedgers,
} = {}) {
  validateSharedPortfolioWorkflowState({
    sharedState,
    initialPortfolio,
    initialRecoveryLedgers,
  })
  if (initialPortfolio !== undefined && !(initialPortfolio instanceof Portfolio)) {
    throw new TypeError("initialPortfolio must be a Portfolio")
  }
  if (initialRecoveryLedgers !== undefined && !(initialRecoveryLedgers instanceof Map)) {
    throw new TypeError("initialRecoveryLedgers must be a Map")
  }
  return sharedState ?? {
    portfolio: initialPortfolio ?? new Portfolio(),
    recoveryLedgers: new Map(initialRecoveryLedgers ?? []),
    aggressiveInventoryBasisLedgers: new Map(),
    aggressiveGridStates: new Map(),
    updateQueue: Promise.resolve(),
  }
}

function validatePortfolioWorkflowCallbacks({
  onOperationalStateExecutionFill,
  onOperationalStateRecoveryCycleCompleted,
} = {}) {
  if (onOperationalStateExecutionFill !== undefined && typeof onOperationalStateExecutionFill !== "function") {
    throw new TypeError("onOperationalStateExecutionFill must be a function")
  }
  if (onOperationalStateRecoveryCycleCompleted !== undefined && typeof onOperationalStateRecoveryCycleCompleted !== "function") {
    throw new TypeError("onOperationalStateRecoveryCycleCompleted must be a function")
  }
}

function hasValidAggressiveGridBuyTerminalOrder({
  order,
  ownership,
  canonicalFills,
} = {}) {
  return order instanceof CanonicalOrder &&
    order.side === "BUY" &&
    ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status) &&
    typeof order.brokerOrderId === "string" &&
    Boolean(order.brokerOrderId.trim()) &&
    ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
    ownership.clientOrderId === order.clientOrderId &&
    ownership.purpose === "GRID_BUY" &&
    Array.isArray(canonicalFills)
}

function assertAggressiveGridBuyTerminalOrder({ order, ownership, canonicalFills } = {}) {
  if (!hasValidAggressiveGridBuyTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })) {
    throw new Error("GC grid BUY terminal reconciliation requires canonical order, ownership and complete fill history")
  }
}

function getAggressiveGridBuyTerminalReservation({ state, order } = {}) {
  const gridStates = getAggressiveGridStates({ state })
  const gridState = gridStates.get(order.market.id)
  if (!gridState) {
    throw new Error("GC grid BUY terminal reconciliation has no initialized grid runtime state")
  }
  const reservation = gridState.buyReservations.find((item) =>
    item.reservationId === order.clientOrderId)
  if (!reservation ||
      (reservation.brokerOrderId !== undefined &&
        reservation.brokerOrderId !== order.brokerOrderId)) {
    throw new Error("GC grid BUY terminal order does not match its active reservation")
  }
  return {
    gridStates,
    gridState,
    reservation,
  }
}

function assertAggressiveGridBuyTerminalFill({
  fill,
  order,
  gridState,
  fillIds,
} = {}) {
  if (!(fill instanceof Fill) ||
      fill.side !== "BUY" ||
      fill.market.id !== order.market.id ||
      fill.brokerOrderId !== order.brokerOrderId ||
      (fill.clientOrderId !== undefined && fill.clientOrderId !== order.clientOrderId) ||
      fillIds.has(fill.id)) {
    throw new Error("GC grid BUY terminal fill history contains invalid or conflicting executions")
  }
  const lot = gridState.activeLots.find((item) => item.lotId === fill.id)
  if (!lot ||
      lot.reservationId !== order.clientOrderId ||
      lot.brokerOrderId !== order.brokerOrderId) {
    throw new Error("GC grid BUY terminal fill history is not fully applied to its originating reservation")
  }
}

function getAggressiveGridBuyTerminalFillQuantity({
  order,
  gridState,
  canonicalFills,
} = {}) {
  let reconciledQuantity = "0"
  const fillIds = new Set()
  for (const fill of canonicalFills) {
    assertAggressiveGridBuyTerminalFill({
      fill,
      order,
      gridState,
      fillIds,
    })
    fillIds.add(fill.id)
    reconciledQuantity = addDecimal({
      left: reconciledQuantity,
      right: fill.quantity.amount,
    })
  }
  if (compareDecimal({
    left: reconciledQuantity,
    right: order.executedQuantity.amount,
  }) !== 0) {
    throw new Error("GC grid BUY terminal fill history does not reconcile to canonical executed quantity")
  }
  return reconciledQuantity
}

function markAggressiveGridBuyTerminalReservationSubmitted({
  gridState,
  reservation,
  order,
} = {}) {
  if (reservation.status !== "RESERVED") {
    return gridState
  }
  return markAggressiveGridBuySubmitted({
    state: gridState,
    reservationId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
}

function reconcileAggressiveGridBuyTerminalState({
  state,
  order,
  ownership,
  canonicalFills,
} = {}) {
  assertAggressiveGridBuyTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })
  const gridStates = getAggressiveGridStates({ state })
  const gridState = gridStates.get(order.market.id)
  if (!gridState) {
    throw new Error("GC grid BUY terminal reconciliation has no initialized grid runtime state")
  }
  const replay = resolveAggressiveGridTerminalOrderReplay({
    state,
    order,
    canonicalFills,
  })
  if (replay.existing) {
    return gridState
  }
  const { reservation } = getAggressiveGridBuyTerminalReservation({
    state,
    order,
  })
  getAggressiveGridBuyTerminalFillQuantity({
    order,
    gridState,
    canonicalFills,
  })
  const submitted = markAggressiveGridBuyTerminalReservationSubmitted({
    gridState,
    reservation,
    order,
  })
  const released = releaseAggressiveGridBuyReservation({
    state: submitted,
    reservationId: order.clientOrderId,
    terminalOutcome: order.status,
    fillReconciled: true,
  })
  gridStates.set(order.market.id, released)
  replay.terminalOrders.set(order.clientOrderId, {
    fingerprint: replay.fingerprint,
  })
  return released
}

function hasValidAggressiveGridSellTerminalOrder({
  order,
  ownership,
  canonicalFills,
} = {}) {
  return order instanceof CanonicalOrder &&
    order.side === "SELL" &&
    ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status) &&
    typeof order.brokerOrderId === "string" &&
    Boolean(order.brokerOrderId.trim()) &&
    ownership?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
    ownership.clientOrderId === order.clientOrderId &&
    ownership.purpose === "GRID_SELL" &&
    typeof ownership.inventoryLotId === "string" &&
    Boolean(ownership.inventoryLotId.trim()) &&
    Array.isArray(canonicalFills)
}

function assertAggressiveGridSellTerminalOrder({ order, ownership, canonicalFills } = {}) {
  if (!hasValidAggressiveGridSellTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })) {
    throw new Error("GC grid SELL terminal reconciliation requires canonical order, originating-lot ownership and complete fill history")
  }
}

function validateAggressiveGridSellTerminalFill({
  fill,
  order,
  inventoryBasisLedger,
  inventoryLotId,
  fillIds,
} = {}) {
  if (!(fill instanceof Fill) ||
      fill.side !== "SELL" ||
      fill.market.id !== order.market.id ||
      fill.brokerOrderId !== order.brokerOrderId ||
      (fill.clientOrderId !== undefined && fill.clientOrderId !== order.clientOrderId) ||
      fillIds.has(fill.id)) {
    throw new Error("GC grid SELL terminal fill history contains invalid or conflicting executions")
  }
  const appliedFill = inventoryBasisLedger.appliedFills.find((item) =>
    item.fillId === fill.id)
  const expectedAllocations = resolveAggressiveSellFillAllocations({
    fill,
    inventoryLotId,
  })
  const expectedAllocationFingerprint = createAggressiveSellAllocationFingerprint({
    allocations: expectedAllocations,
  })
  if (!appliedFill ||
      appliedFill.side !== "SELL" ||
      appliedFill.fingerprint !== createFillFingerprint({ fill }) ||
      appliedFill.allocationFingerprint !== expectedAllocationFingerprint) {
    throw new Error("GC grid SELL terminal fill history is not fully applied to its originating inventory basis")
  }
  fillIds.add(fill.id)
  return fill.quantity.amount
}

function getAppliedAggressiveGridSellFillIds({
  inventoryBasisLedger,
  order,
} = {}) {
  return inventoryBasisLedger.appliedFills
    .filter((applied) => {
      if (applied.side !== "SELL") {
        return false
      }
      const fillFacts = JSON.parse(applied.fingerprint)
      return fillFacts.marketId === order.market.id &&
        fillFacts.brokerOrderId === order.brokerOrderId
    })
    .map((applied) => applied.fillId)
}

function assertAggressiveGridSellFillHistoryComplete({
  inventoryBasisLedger,
  order,
  canonicalFills,
} = {}) {
  const appliedFillIds = new Set(getAppliedAggressiveGridSellFillIds({
    inventoryBasisLedger,
    order,
  }))
  if (appliedFillIds.size !== canonicalFills.length ||
      canonicalFills.some((fill) => !appliedFillIds.has(fill.id))) {
    throw new Error("GC grid SELL terminal fill history does not include every applied execution for the broker order")
  }
}

function validateAggressiveGridSellTerminalFillHistory({
  order,
  inventoryBasisLedger,
  inventoryLotId,
  canonicalFills,
} = {}) {
  let reconciledQuantity = "0"
  const fillIds = new Set()
  for (const fill of canonicalFills) {
    reconciledQuantity = addDecimal({
      left: reconciledQuantity,
      right: validateAggressiveGridSellTerminalFill({
        fill,
        order,
        inventoryBasisLedger,
        inventoryLotId,
        fillIds,
      }),
    })
  }
  assertAggressiveGridSellFillHistoryComplete({
    inventoryBasisLedger,
    order,
    canonicalFills,
  })
  if (compareDecimal({
    left: reconciledQuantity,
    right: order.executedQuantity.amount,
  }) !== 0) {
    throw new Error("GC grid SELL terminal fill history does not reconcile to canonical executed quantity")
  }
  return reconciledQuantity
}

function findAggressiveGridSellTerminalLot({
  inventoryBasisLedger,
  gridState,
  order,
  ownership,
} = {}) {
  const lot = inventoryBasisLedger.lots.find((item) =>
    item.buyFillId === ownership.inventoryLotId &&
    item.marketId === order.market.id)
  if (!lot || !gridState.activeLots.some((item) => item.lotId === lot.buyFillId)) {
    throw new Error("GC grid SELL terminal order does not match an active originating BUY lot")
  }
  return lot
}

function recordAggressiveGridSellTerminalReplay({
  gridStates,
  replay,
  order,
  nextGridState,
  lot,
  lotClosed,
} = {}) {
  gridStates.set(order.market.id, nextGridState)
  replay.terminalOrders.set(order.clientOrderId, {
    fingerprint: replay.fingerprint,
    lotClosed,
    remainingBaseQuantity: lot.remainingBaseQuantity,
  })
  return {
    gridState: nextGridState,
    lotClosed,
    remainingBaseQuantity: lot.remainingBaseQuantity,
  }
}

function createAggressiveGridSellReplayResult({ gridState, existing } = {}) {
  return {
    gridState,
    lotClosed: existing.lotClosed,
    remainingBaseQuantity: existing.remainingBaseQuantity,
  }
}

function reconcileAggressiveGridSellTerminalState({
  state,
  order,
  ownership,
  canonicalFills,
} = {}) {
  assertAggressiveGridSellTerminalOrder({
    order,
    ownership,
    canonicalFills,
  })
  const gridStates = getAggressiveGridStates({ state })
  const gridState = gridStates.get(order.market.id)
  const inventoryBasisLedger = getAggressiveInventoryBasisLedgers({ state }).get(order.market.id)
  if (!gridState || !inventoryBasisLedger) {
    throw new Error("GC grid SELL terminal reconciliation requires initialized grid and inventory basis state")
  }
  const replay = resolveAggressiveGridTerminalOrderReplay({
    state,
    order,
    canonicalFills,
  })
  if (replay.existing) {
    return createAggressiveGridSellReplayResult({
      gridState,
      existing: replay.existing,
    })
  }
  const lot = findAggressiveGridSellTerminalLot({
    inventoryBasisLedger,
    gridState,
    order,
    ownership,
  })
  validateAggressiveGridSellTerminalFillHistory({
    order,
    inventoryBasisLedger,
    inventoryLotId: ownership.inventoryLotId,
    canonicalFills,
  })
  const lotClosed = compareDecimal({
    left: lot.remainingBaseQuantity,
    right: "0",
  }) === 0
  const nextGridState = lotClosed
    ? closeAggressiveGridActiveLot({
        state: gridState,
        lotId: lot.buyFillId,
        sellReconciled: true,
      })
    : gridState
  return recordAggressiveGridSellTerminalReplay({
    gridStates,
    replay,
    order,
    nextGridState,
    lot,
    lotClosed,
  })
}

function createAggressiveGridStateOperations({ state } = {}) {
  const transitionAggressiveGridState = ({
    marketId,
    gridDepth,
    transition,
  } = {}) => {
    validateAggressiveGridTransitionInput({
      marketId,
      gridDepth,
      transition,
    })
    return enqueueAccountingTransition({
      state,
      transition: () => {
        const gridStates = getAggressiveGridStates({
          state,
        })
        const currentState = gridStates.get(marketId) ??
          createAggressiveGridRuntimeState({
            gridDepth,
          })
        if (currentState.gridDepth !== gridDepth) {
          throw new Error("Aggressive grid state gridDepth cannot change during an active account market state")
        }
        const nextState = transition(currentState)
        if (!nextState || typeof nextState !== "object" ||
          !Object.isFrozen(nextState) || nextState.gridDepth !== gridDepth) {
          throw new TypeError("Aggressive grid state transition must return an immutable state with matching gridDepth")
        }
        gridStates.set(marketId, nextState)
        return nextState
      },
    })
  }
  const getAggressiveGridState = ({ marketId } = {}) => {
    if (typeof marketId !== "string" || !marketId.trim()) {
      throw new TypeError("Aggressive grid state lookup requires marketId")
    }
    return getAggressiveGridStates({
      state,
    }).get(marketId)
  }
  return {
    getAggressiveGridState,
    transitionAggressiveGridState,
  }
}

function createRecoveryCycleOperation({
  state,
  logger,
  onOperationalStateRecoveryCycleCompleted,
  onOperationalStateRecoveryCycleNotCompleted,
} = {}) {
  return (input = {}) => enqueueAccountingTransition({
    state,
    transition: () => runCompleteRecoveryCycle({
      ...input,
      state,
      logger,
      onOperationalStateRecoveryCycleCompleted,
      onOperationalStateRecoveryCycleNotCompleted,
    }),
  })
}

function createPortfolioAccountingOperations({
  state,
  logger,
  onCommissionAsset,
  onOperationalStateExecutionFill,
} = {}) {
  return {
    updateTradingAccounting: ({ fill } = {}) => runUpdateTradingAccounting({
      state,
      fill,
      logger,
      onCommissionAsset,
      onOperationalStateExecutionFill,
    }),
    updateAggressiveTradingAccounting: ({ fill, order, ownership, allocations } = {}) =>
      runUpdateAggressiveTradingAccounting({
        state,
        fill,
        order,
        ownership,
        allocations,
        logger,
        onCommissionAsset,
      }),
  }
}

function createPortfolioMarketPriceOperation({ state, evaluateStrategy, logger } = {}) {
  const tracedEvaluateStrategy = (input = {}) => evaluateStrategyWithPortfolioState({
    state,
    evaluateStrategy,
    logger,
    input,
  })
  const processMarketPrice = makeProcessMarketPrice({
    evaluateStrategy: tracedEvaluateStrategy,
  })
  return (input = {}) => processMarketPrice({
    ...input,
    portfolio: state.portfolio,
  })
}

function createPortfolioReadOperations({ state } = {}) {
  return {
    getPortfolio: () => state.portfolio,
    getRecoveryLedger: ({ marketId } = {}) => state.recoveryLedgers.get(marketId),
    getAggressiveInventoryBasisLedger: ({ marketId } = {}) =>
      getAggressiveInventoryBasisLedgers({ state }).get(marketId),
  }
}

function createAggressiveGridBuyTerminalOperation({ state } = {}) {
  return ({ order, ownership, canonicalFills } = {}) => enqueueAccountingTransition({
    state,
    transition: () => {
      try {
        const gridState = reconcileAggressiveGridBuyTerminalState({
          state,
          order,
          ownership,
          canonicalFills,
        })
        return toResult({
          data: {
            reconciled: true,
            reservedQuote: gridState.reservedQuote,
            occupiedLevels: gridState.occupiedLevels,
          },
        })
      } catch (error) {
        return toResult({ error })
      }
    },
  })
}

function createAggressiveGridSellTerminalOperation({ state } = {}) {
  return ({ order, ownership, canonicalFills } = {}) => enqueueAccountingTransition({
    state,
    transition: () => {
      try {
        const result = reconcileAggressiveGridSellTerminalState({
          state,
          order,
          ownership,
          canonicalFills,
        })
        return toResult({
          data: {
            reconciled: true,
            lotClosed: result.lotClosed,
            remainingBaseQuantity: result.remainingBaseQuantity,
            occupiedLevels: result.gridState.occupiedLevels,
          },
        })
      } catch (error) {
        return toResult({ error })
      }
    },
  })
}


function createPortfolioWorkflowApi({
  state,
  evaluateStrategy,
  logger,
  onCommissionAsset,
  onOperationalStateExecutionFill,
  onOperationalStateRecoveryCycleCompleted,
  onOperationalStateRecoveryCycleNotCompleted,
}) {
  const accounting = createPortfolioAccountingOperations({
    state,
    logger,
    onCommissionAsset,
    onOperationalStateExecutionFill,
  })
  const gridOperations = createAggressiveGridStateOperations({ state })
  const completeRecoveryCycle = createRecoveryCycleOperation({
    state,
    logger,
    onOperationalStateRecoveryCycleCompleted,
    onOperationalStateRecoveryCycleNotCompleted,
  })
  return {
    updatePortfolio: accounting.updateTradingAccounting,
    ...accounting,
    processMarketPrice: createPortfolioMarketPriceOperation({
      state,
      evaluateStrategy,
      logger,
    }),
    ...createPortfolioReadOperations({ state }),
    ...gridOperations,
    reconcileAggressiveGridBuyOrderTerminal: createAggressiveGridBuyTerminalOperation({ state }),
    reconcileAggressiveGridSellOrderTerminal: createAggressiveGridSellTerminalOperation({ state }),
    completeRecoveryCycle,
  }
}

export const createPortfolioWorkflow = (input = {}) => {
  validatePortfolioWorkflowCallbacks(input)
  const state = createPortfolioWorkflowState(input)
  return createPortfolioWorkflowApi({ ...input,
    state })
}
