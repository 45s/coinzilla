import { AccountSnapshot } from "../../domain/account/account-snapshot.js"
import { withRecoveryFailure } from "./audit-persistence.js"
import { publishAccountSnapshot } from "./snapshot.js"


export function getConfiguredAccountAssetCodes({ marketMetadata }) {
  return [...new Set([...marketMetadata.values()].flatMap(({ market }) => [
    market.baseAsset.code,
    market.quoteAsset.code,
  ]))]
}


function validateCommissionAssetIdentity({ assetId, assetCode }) {
  if (typeof assetId !== "string" || !assetId.trim() ||
      typeof assetCode !== "string" || !assetCode.trim()) {
    throw withRecoveryFailure({
  error: new TypeError("Commission asset baseline requires assetId and assetCode"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "COMMISSION_ASSET_BASELINE_IDENTITY",
  retryable: false,
})
  }
}


function findConfiguredCommissionAsset({ context, assetId, assetCode }) {
  const configuredAssets = [...context.marketMetadata.values()].flatMap(({ market }) => [
    market.baseAsset,
    market.quoteAsset,
  ])
  return configuredAssets.find((asset) => asset.id === assetId || asset.code === assetCode)
}


function validateConfiguredCommissionAsset({ configuredAsset, assetId, assetCode }) {
  if (!configuredAsset) {
    return false
  }
  if (configuredAsset.id !== assetId || configuredAsset.code !== assetCode) {
    throw withRecoveryFailure({
  error: new Error(`Commission asset identity contradicts configured market metadata for ${  assetCode}`),
  category: "ACCOUNTING_INTEGRITY",
  stage: "COMMISSION_ASSET_BASELINE_IDENTITY",
  retryable: false,
})
  }
  return true
}


function getKnownCommissionBaseline({ context, assetId, assetCode }) {
  const knownAssetId = context.state.commissionBaselineAssetIds.get(assetCode)
  const knownAssetCode = context.state.commissionBaselineAssetCodesById.get(assetId)
  if (knownAssetId === undefined && knownAssetCode === undefined) {
    return false
  }
  if (knownAssetId !== assetId || knownAssetCode !== assetCode) {
    throw withRecoveryFailure({
  error: new Error(`Commission asset ID/code mapping is contradictory for ${  assetCode}`),
  category: "ACCOUNTING_INTEGRITY",
  stage: "COMMISSION_ASSET_BASELINE_IDENTITY",
  retryable: false,
})
  }
  return true
}


function getPreflightCommissionBalance({ context, assetId, assetCode }) {
  if (context.state.preflightSourceTime === undefined) {
    throw withRecoveryFailure({
  error: new Error("Commission asset baseline cannot be captured before the durable PREFLIGHT snapshot"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "COMMISSION_ASSET_PREFLIGHT_MISSING",
  retryable: false,
})
  }
  const balance = context.state.preflightBalancesByCode.get(assetCode)
  if (!balance) {
    throw withRecoveryFailure({
  error: new Error(`PREFLIGHT account snapshot is missing commission asset ${assetCode}`),
  category: "ACCOUNTING_INTEGRITY",
  stage: "COMMISSION_ASSET_PREFLIGHT_BALANCE_MISSING",
  retryable: false,
})
  }
  if (balance.asset.id !== assetId || balance.asset.code !== assetCode) {
    throw withRecoveryFailure({
  error: new Error(`PREFLIGHT commission asset balance identity contradicts the applied fill for ${assetCode}`),
  category: "ACCOUNTING_INTEGRITY",
  stage: "COMMISSION_ASSET_PREFLIGHT_BALANCE_IDENTITY",
  retryable: false,
})
  }
  return balance
}


function createCommissionBaselineSnapshot({ context, balance }) {
  return new AccountSnapshot({
    sourceTime: context.state.preflightSourceTime,
    balances: [balance],
  })
}


function createSkippedCommissionBaseline({ reason }) {
  return {
    ok: true,
    data: Object.freeze({
      skipped: true,
      reason,
    }),
  }
}


export async function publishCommissionAssetBaseline({ context, options }) {
  validateCommissionAssetIdentity(options)
  const configuredAsset = findConfiguredCommissionAsset({
    context,
    assetId: options.assetId,
    assetCode: options.assetCode,
  })
  if (validateConfiguredCommissionAsset({
    configuredAsset,
    assetId: options.assetId,
    assetCode: options.assetCode,
  })) {
    return createSkippedCommissionBaseline({
      reason: "CONFIGURED_MARKET_ASSET",
    })
  }
  if (getKnownCommissionBaseline({
    context,
    assetId: options.assetId,
    assetCode: options.assetCode,
  })) {
    return createSkippedCommissionBaseline({
      reason: "BASELINE_ALREADY_CAPTURED",
    })
  }
  const balance = getPreflightCommissionBalance({
    context,
    assetId: options.assetId,
    assetCode: options.assetCode,
  })
  const baselineSnapshot = createCommissionBaselineSnapshot({
    context,
    balance,
  })
  await publishAccountSnapshot({
    context,
    options: {
      phase: "COMMISSION_BASELINE",
      snapshot: baselineSnapshot,
      allowedAssetCodes: [options.assetCode],
      auditStatus: "COMPLETE",
      auditReasons: [],
    },
  })
  context.state.commissionBaselineAssetIds.set(options.assetCode, options.assetId)
  context.state.commissionBaselineAssetCodesById.set(options.assetId, options.assetCode)
  return {
    ok: true,
    data: Object.freeze({
      assetId: options.assetId,
      assetCode: options.assetCode,
      sourceTime: context.state.preflightSourceTime,
    }),
  }
}
