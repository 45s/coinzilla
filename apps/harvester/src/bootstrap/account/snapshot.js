import { AccountSnapshot } from "../../domain/account/account-snapshot.js"
import { assertAccountSnapshotCoversMarkets } from "../../domain/account/assert-account-snapshot-covers-markets.js"
import { calculateAccountSnapshotBaselines } from "../../domain/account/calculate-account-snapshot-baselines.js"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { withRecoveryFailure, logSystem, createAccountSnapshotAuditPayload, persistAccountSnapshotAudit, flushAccountSnapshotAudit } from "./audit-persistence.js"
import { getConfiguredAccountAssetCodes } from "./commission-baseline.js"



function getAccountAuditMarkets({ marketMetadata }) {
  return [...marketMetadata.values()].map(({ market }) => market)
}


function getAccountSnapshotResultError({ result }) {
  if (result?.ok !== false && result?.ok !== true) {
    return withRecoveryFailure({
  error: new Error("Canonical exchange account snapshot response is missing an explicit success flag"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_RESPONSE",
  retryable: false,
})
  }
  if (result.ok === false) {
    const details = result.errors?.map((error) => error?.message ?? String(error)).join("; ")
    const cause = result.errors?.find?.((error) => error instanceof Error)
    return withRecoveryFailure({
  error: new Error(`Unable to load canonical exchange account balances${  details ? `: ${  details}` : ""}`, {
        cause,
      }),
  category: "REST_RECONCILIATION",
  stage: "ACCOUNT_SNAPSHOT_READ",
  retryable: true,
})
  }
  if (!result.data || !Array.isArray(result.data.balances)) {
    return withRecoveryFailure({
  error: new Error("Canonical exchange account snapshot is malformed: balances must be an array"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_SHAPE",
  retryable: false,
})
  }
  return undefined
}


async function readAccountSnapshotFromBroker({ broker }) {
  try {
    return await broker.getAccountSnapshot()
  } catch (error) {
    throw withRecoveryFailure({
  error,
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_READ_EXCEPTION",
  retryable: false,
})
  }
}


function capturePreflightBalances({ result, state }) {
  if (state.preflightSourceTime !== undefined) {
    return
  }
  const sourceSnapshot = new AccountSnapshot({
    balances: result.data.balances,
    sourceTime: result.data.sourceTime,
  })
  state.preflightSourceTime = sourceSnapshot.sourceTime
  state.preflightBalancesByCode = new Map(sourceSnapshot.balances.map((balance) => [
    balance.asset.code,
    balance,
  ]))
}


function getAccountSnapshotBaselines({ context, balances }) {
  const portfolio = context.getPortfolio()
  const activeOrders = context.getTradingEngine()?.getActiveOrders?.() ??
    context.getRecoveredState()?.orderRegistry?.getActiveOrders?.() ?? []
  let additionalTrackedBaseQuantity
  let additionalTrackedQuoteCashFlow
  try {
    const input = {
      balances: Object.freeze([...balances]),
      portfolio,
    }
    additionalTrackedBaseQuantity = context.getAdditionalTrackedBaseQuantity(input)
    additionalTrackedQuoteCashFlow = context.getAdditionalTrackedQuoteCashFlow(input)
  } catch (error) {
    throw withRecoveryFailure({
  error,
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_BASELINE",
  retryable: false,
})
  }
  const baselineResult = calculateAccountSnapshotBaselines({
    portfolio,
    activeOrders,
    additionalTrackedBaseQuantity,
    additionalTrackedQuoteCashFlow,
  })
  if (!baselineResult.ok) {
    throw withRecoveryFailure({
  error: baselineResult.errors?.[0] ?? new Error("Unable to capture account snapshot accounting baselines"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_BASELINE",
  retryable: false,
})
  }
  return baselineResult.data
}


function createTrackedAccountSnapshot({ context, result, baselines }) {
  const accountAuditMarkets = getAccountAuditMarkets(context)
  const configuredAssetCodes = new Set(accountAuditMarkets.flatMap((market) => [
    market.baseAsset.code,
    market.quoteAsset.code,
  ]))
  const trackedAssetCodes = new Set([
    ...configuredAssetCodes,
    ...context.state.commissionBaselineAssetIds.keys(),
  ])
  const trackedBalances = result.data.balances.filter((balance) =>
    trackedAssetCodes.has(balance?.asset?.code))
  const nextSnapshot = new AccountSnapshot({
    balances: trackedBalances,
    sourceTime: result.data.sourceTime,
    ...baselines,
  })
  assertAccountSnapshotCoversMarkets({
    accountSnapshot: nextSnapshot,
    markets: accountAuditMarkets,
  })
  if (context.state.accountSnapshot && nextSnapshot.sourceTime < context.state.accountSnapshot.sourceTime) {
    throw new Error("Exchange account snapshot is older than the previously accepted snapshot")
  }
  return nextSnapshot
}


export async function refreshAccountSnapshot({ context, capturePreflightBaseline = false }) {
  const result = await readAccountSnapshotFromBroker({
    broker: context.broker,
  })
  const responseError = getAccountSnapshotResultError({
    result,
  })
  if (responseError) {
    throw responseError
  }
  const baselines = getAccountSnapshotBaselines({
    context,
    balances: result.data.balances,
  })
  if (capturePreflightBaseline && context.state.preflightSourceTime === undefined) {
    try {
      capturePreflightBalances({
        result,
        state: context.state,
      })
    } catch (error) {
      throw withRecoveryFailure({
  error,
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_VALIDATION",
  retryable: false,
})
    }
  }
  let nextSnapshot
  try {
    nextSnapshot = createTrackedAccountSnapshot({
      context,
      result,
      baselines,
    })
  } catch (error) {
    throw withRecoveryFailure({
  error,
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_VALIDATION",
  retryable: false,
})
  }
  context.state.accountSnapshot = nextSnapshot
  logSystem({ logger: context.logger,
    message: "Exchange account snapshot loaded",
    balanceCount: nextSnapshot.balances.length,
    sourceTime: nextSnapshot.sourceTime,
  })
  return nextSnapshot
}


export async function publishAccountSnapshot({ context, options }) {
  const snapshot = options.snapshot ?? await refreshAccountSnapshot({
    context,
    capturePreflightBaseline: options.phase === "PREFLIGHT",
  })
  const configuredAssetCodes = getConfiguredAccountAssetCodes({
    marketMetadata: context.marketMetadata,
  })
  const allowedAssetCodes = options.allowedAssetCodes ?? [...new Set([
    ...configuredAssetCodes,
    ...context.state.commissionBaselineAssetIds.keys(),
  ])]
  const dataResult = createAccountSnapshotAuditPayload({
    phase: options.phase,
    snapshot,
    allowedAssetCodes,
    auditStatus: options.auditStatus,
    auditReasons: options.auditReasons,
  })
  await persistAccountSnapshotAudit({
    operationalStateStore: context.operationalStateStore,
    data: dataResult.data,
  })
  const published = publishLifecycleEvent({
    eventPublisher: context.eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.ACCOUNT_SNAPSHOT_CAPTURED,
    dataResult,
  })
  if (!published?.ok) {
    throw withRecoveryFailure({
  error: new Error(`Unable to publish ${  options.phase  } account snapshot audit event`),
  category: "DURABILITY",
  stage: "ACCOUNT_SNAPSHOT_AUDIT_PUBLICATION",
  retryable: true,
})
  }
  await flushAccountSnapshotAudit({
    eventPublisher: context.eventPublisher,
    phase: options.phase,
    logger: context.logger,
    runtimeSessionId: context.runtimeSessionId,
    monotonicNow: context.monotonicNow,
  })
  if (options.phase === "PREFLIGHT") {
    context.state.preflightAuditCompleted = true
  }
  logSystem({ logger: context.logger,
    message: "Account snapshot captured and durably journaled",
    phase: options.phase,
    auditStatus: options.auditStatus,
    assetCount: snapshot.balances.length,
    sourceTime: snapshot.sourceTime,
    auditReasons: options.auditReasons,
  })
  return snapshot
}
