import { Market } from "@coinzilla/entities"
import { auditRecoveredTradeHistory } from "./audit-recovered-trade-history.js"
import { AccountSnapshot } from "../domain/account/account-snapshot.js"
import { OrderRegistry } from "../domain/orders/order-registry.js"
import { Portfolio } from "../domain/portfolio/portfolio.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { toResult } from "@coinzilla/utils"
import { prepareExpectedAccountBalances } from "../domain/recovery/recovered-account-balance-audit.js"
import {
  addAmount,
  requireAmount,
  createExpectedOrderCommitments,
  inspectExchangeOpenOrders,
  validateLockedBalances,
} from "../domain/recovery/recovered-order-audit.js"


function validateAuditInput({
  projection,
  recoveredState,
  currentAccountSnapshot,
  openOrders,
  markets,
  targetMarket,
}) {
  if (projection?.ok !== true || !projection.data) {
    throw new TypeError("auditRecoveredAccountState requires a successful Journal recovery projection")
  }
  if (!(recoveredState?.portfolio instanceof Portfolio)) {
    throw new TypeError("auditRecoveredAccountState requires a restored Portfolio")
  }
  if (!(recoveredState.orderRegistry instanceof OrderRegistry)) {
    throw new TypeError("auditRecoveredAccountState requires a restored OrderRegistry")
  }
  if (!(currentAccountSnapshot instanceof AccountSnapshot)) {
    throw new TypeError("auditRecoveredAccountState requires a canonical current AccountSnapshot")
  }
  if (!Array.isArray(openOrders)) {
    throw new TypeError("openOrders must be an array")
  }
  if (!Array.isArray(markets)) {
    throw new TypeError("markets must be an array")
  }
  if (targetMarket !== undefined && !(targetMarket instanceof Market)) {
    throw new TypeError("targetMarket must be a canonical Market")
  }
  
  if (!projection.data.requiresExchangeReconciliation) {
    return toResult({ data: Object.freeze({ skipped: true, 
      reason: "NO_PRIOR_TRADING_STATE" }) })
  }
  if (!Array.isArray(recoveredState.journalFills)) {
    throw new TypeError("auditRecoveredAccountState requires restored Journal fill facts")
  }
  return undefined
}

function auditTradeHistory({
  requireCompleteTradeHistory,
  tradeHistoryScope,
  recoveredState,
  exchangeTradeHistory,
  targetMarket,
  currentAccountSnapshot,
}) {
  if (requireCompleteTradeHistory !== true) {
    return undefined
  }
  const result = auditRecoveredTradeHistory({
    journalFills: recoveredState.journalFills,
    exchangeFills: exchangeTradeHistory?.fills,
    ownedOrders: recoveredState.orderRegistry.orders,
    complete: exchangeTradeHistory?.historyPagesComplete === true,
    marketUniverseComplete: exchangeTradeHistory?.marketUniverseComplete === true,
    scope: tradeHistoryScope,
    market: targetMarket,
    historyEvidence: exchangeTradeHistory,
    historyRetentionEvidence: exchangeTradeHistory?.historyRetentionEvidence,
  })
  if (!result.ok) {
    throw result.errors?.[0] ?? new Error("Complete account-wide trade history could not be verified")
  }
  if (result.data.scope === "MARKET" &&
      result.data.historyRetentionVerifiedAt > currentAccountSnapshot.sourceTime) {
    throw new Error("Market-history retention baseline was verified after the current account snapshot")
  }
  return result
}












function createAuditResult({
  assetCodes,
  openOrders,
  expectedLocked,
  unownedOpenOrders,
  blockedMarkets,
  targetMarket,
  tradeHistoryAudit,
  currentAccountSnapshot,
  recoverySellerPositionsChecked = 0,
}) {
  return toResult({
    data: Object.freeze({
      skipped: false,
      balancesChecked: assetCodes.size,
      recoverySellerPositionsChecked,
      openOrdersChecked: openOrders.length,
      reservationsChecked: expectedLocked.size,
      unownedOpenOrders: Object.freeze(unownedOpenOrders.sort((...orders) => {
        const [left, right] = orders
        return left.symbol.localeCompare(right.symbol) || left.brokerOrderId.localeCompare(right.brokerOrderId)
      })),
      blockedMarkets: Object.freeze([...blockedMarkets].sort()),
      targetMarketBlocked: targetMarket ? blockedMarkets.has(targetMarket.symbol) : undefined,
      ...(tradeHistoryAudit ? { tradeHistory: tradeHistoryAudit.data } : {}),
      sourceTime: currentAccountSnapshot.sourceTime,
    }),
  })
}

/**
 * Compare replayed strategy-owned inventory and commitments with a fresh,
 * read-only exchange account snapshot and the account open-order set. External
 * orders remain unowned and untouched; their exact reservations are included,
 * while their symbols are returned as narrow strategy blockers. Missing asset
 * coverage or unexplained commitments fail closed. This function performs no
 * broker calls and no exchange mutations.
 */

function validateRecoveredAuditPreflight({ options }) {
  const {
    projection,
    recoveredState,
    currentAccountSnapshot,
    openOrders,
    markets,
    exchangeTradeHistory,
    requireCompleteTradeHistory = false,
    tradeHistoryScope = "ACCOUNT",
    targetMarket,
  } = options
  const validationResult = validateAuditInput({
    projection,
    recoveredState,
    currentAccountSnapshot,
    openOrders,
    markets,
    targetMarket,
  })
  if (validationResult) {
    return { validationResult }
  }
  return {
    tradeHistoryAudit: auditTradeHistory({
      requireCompleteTradeHistory,
      tradeHistoryScope,
      recoveredState,
      exchangeTradeHistory,
      targetMarket,
      currentAccountSnapshot,
    }),
  }
}

function prepareRecoveredAccountAudit({ options }) {
  const preflight = validateRecoveredAuditPreflight({ options })
  if (preflight.validationResult) {
    return preflight
  }
  const {
    projection,
    recoveredState,
    currentAccountSnapshot,
    openOrders,
    markets,
    targetMarket,
  } = options
  const { tradeHistoryAudit } = preflight
  const balanceContext = prepareExpectedAccountBalances({
    projection,
    recoveredState,
    currentAccountSnapshot,
    openOrders,
    markets,
    targetMarket,
  })
  const orderCommitments = createExpectedOrderCommitments({ recoveredState })
  const exchangeOrders = inspectExchangeOpenOrders({
    openOrders,
    expectedByBrokerId: orderCommitments.expectedByBrokerId,
    recoveredByBrokerId: orderCommitments.recoveredByBrokerId,
    recoveredByClientOrderId: orderCommitments.recoveredByClientOrderId,
    marketsBySymbol: balanceContext.marketContext.marketsBySymbol,
    expectedLocked: orderCommitments.expectedLocked,
  })
  validateLockedBalances({
    expectedLocked: orderCommitments.expectedLocked,
    currentByAsset: balanceContext.accountBalances.currentByAsset,
    baselineByAsset: balanceContext.accountBalances.baselineByAsset,
    thirdAssetCommissionCodes: balanceContext.thirdAssetCommissionCodes,
    marketAssetCodes: balanceContext.marketAssetCodes,
  })
  return {
    tradeHistoryAudit,
    balanceContext,
    orderCommitments,
    exchangeOrders,
  }
}

function runRecoveredAccountAudit(options) {
  const context = prepareRecoveredAccountAudit({ options })
  if (context.validationResult) {
    return context.validationResult
  }
  const { balanceContext, orderCommitments, exchangeOrders, tradeHistoryAudit } = context
  return createAuditResult({
    assetCodes: balanceContext.assetCodes,
    openOrders: options.openOrders,
    expectedLocked: orderCommitments.expectedLocked,
    unownedOpenOrders: exchangeOrders.unownedOpenOrders,
    blockedMarkets: exchangeOrders.blockedMarkets,
    targetMarket: options.targetMarket,
    tradeHistoryAudit,
    currentAccountSnapshot: options.currentAccountSnapshot,
    recoverySellerPositionsChecked: balanceContext.marketContext.recoverySellerPositionsChecked,
  })
}

export function auditRecoveredAccountState(options = {}) {
  try {
    return runRecoveredAccountAudit(options)
  } catch (error) {
    return toResult({ error })
  }
}
