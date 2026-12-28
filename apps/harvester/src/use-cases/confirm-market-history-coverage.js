import { isCanonicalNonNegativeSafeInteger } from "../domain/time/is-canonical-non-negative-safe-integer.js"
import { SHA256_PATTERN } from "../shared/domain/durable-fact-identity.js"
import { toResult } from "@coinzilla/utils"
import { readMarketHistoryCoverage } from "./read-market-history-coverage.js"
import { recordMarketHistoryCoverage } from "./record-market-history-coverage.js"

function createError({ message, code }) {
  const error = new Error(message)
  error.code = code
  return error
}

function matchesCoverage({ coverage, evidence }) {
  return coverage?.baselineFactId === evidence.factId &&
    coverage.symbol === evidence.symbol &&
    coverage.coveredFromTime === evidence.coveredFromTime &&
    coverage.verifiedAt === evidence.verifiedAt &&
    coverage.evidenceDigest === evidence.evidenceDigest &&
    coverage.verifiedBy === evidence.verifiedBy
}

function validateConfirmationInput({
  operationalStateStore,
  symbol,
  coveredFromTime,
  verifiedAt,
  evidenceDigest,
  verifiedBy,
  reconcileMarketState,
}) {
  if (typeof operationalStateStore?.readAll !== "function" ||
      typeof operationalStateStore?.append !== "function") {
    throw new TypeError("confirmMarketHistoryCoverage requires the ADR-0001 Operational State Store records read/append port")
  }
  if (typeof symbol !== "string" || !/^[A-Z0-9]{3,30}$/.test(symbol)) {
    throw new TypeError("Market-history coverage symbol must be canonical uppercase alphanumeric")
  }
  if (!isCanonicalNonNegativeSafeInteger(coveredFromTime) ||
      !isCanonicalNonNegativeSafeInteger(verifiedAt) ||
      verifiedAt < coveredFromTime) {
    throw new TypeError("Market-history coverage timestamps must be non-negative safe integers other than negative zero with verifiedAt >= coveredFromTime")
  }
  if (typeof evidenceDigest !== "string" || !SHA256_PATTERN.test(evidenceDigest)) {
    throw new TypeError("Market-history coverage evidenceDigest must be a SHA-256 digest")
  }
  if (typeof verifiedBy !== "string" || !verifiedBy.trim() || verifiedBy !== verifiedBy.trim()) {
    throw new TypeError("Market-history coverage verifiedBy must be a canonical non-empty string")
  }
  if (typeof reconcileMarketState !== "function") {
    throw new TypeError("confirmMarketHistoryCoverage requires a one-market reconciliation callback")
  }
  const factId = `market-history-coverage:${symbol}:baseline`
  const evidence = {
    factId,
    symbol,
    coveredFromTime,
    verifiedAt,
    evidenceDigest,
    verifiedBy,
  }
  return { evidence }
}

async function readExistingCoverage({ operationalStateStore, symbol, evidence }) {
  const ledgerResult = await operationalStateStore.readAll()
  if (ledgerResult?.ok !== true) {
    return toResult({
      errors: ledgerResult?.errors ?? [new Error("Operational State Store could not be verified")],
    })
  }
  const records = ledgerResult.data?.records
  if (!Array.isArray(records)) {
    throw new TypeError("Operational State Store record read result must contain a records array")
  }
  const existingCoverage = records.filter((record) =>
    record?.factType === "MARKET_HISTORY_COVERAGE_CONFIRMED" &&
    record.data?.symbol === symbol
  )
  if (existingCoverage.length === 0) {
    return undefined
  }

  const currentResult = await readMarketHistoryCoverage({
    operationalStateStore,
    symbol,
  })
  if (currentResult?.ok !== true) {
    return toResult({
      errors: currentResult?.errors ?? [new Error("Existing market-history coverage could not be verified")],
    })
  }
  if (matchesCoverage({
    coverage: currentResult.data,
    evidence,
  })) {
    return toResult({
      data: Object.freeze({
        confirmed: true,
        alreadyConfirmed: true,
        coverage: currentResult.data,
      }),
    })
  }
  return toResult({
    error: createError({
      message: `A different market-history baseline is already confirmed for ${symbol}`,
      code: "MARKET_HISTORY_COVERAGE_ALREADY_CONFIRMED",
    }),
  })
}

function createHistoryRetentionEvidence({ evidence }) {
  return {
    factType: "MARKET_HISTORY_COVERAGE_CONFIRMED",
    baselineFactId: evidence.factId,
    symbol: evidence.symbol,
    coveredFromTime: evidence.coveredFromTime,
    verifiedAt: evidence.verifiedAt,
    evidenceDigest: evidence.evidenceDigest,
    verifiedBy: evidence.verifiedBy,
  }
}

function validateMarketReconciliationReadiness({
    reconciliation,
    evidence,
  }) {
  if (reconciliation?.ok !== true) {
    return {
      result: toResult({
        errors: reconciliation?.errors ?? [new Error("One-market recovery reconciliation failed")],
      }),
    }
  }
  const result = reconciliation.data
  if (result?.symbol !== evidence.symbol) {
    throw new Error("One-market reconciliation returned evidence for a different market")
  }
  const { audit } = result
  const auditReady = result.ready === true &&
    audit?.skipped !== true &&
    audit?.targetMarketBlocked !== true &&
    audit?.tradeHistory?.complete === true &&
    audit?.tradeHistory?.historyRetentionBaselineFactId === evidence.factId
  if (!auditReady) {
    return {
      result: toResult({
        data: Object.freeze({
          confirmed: false,
          alreadyConfirmed: false,
          status: result.status ?? "BLOCKED",
          reason: result.reason ?? "RECOVERY_AUDIT_NOT_READY",
          audit,
        }),
      }),
    }
  }
  return { audit }
}

async function appendAndVerifyCoverage({ operationalStateStore, evidence, audit }) {
  const appendResult = await recordMarketHistoryCoverage({
    operationalStateStore,
    ...evidence,
  })
  if (appendResult?.ok !== true || appendResult.data?.durable !== true) {
    if (appendResult?.ok === false) {
      return appendResult
    }
    return toResult({
      error: new Error("Market-history coverage fact was not durably committed"),
    })
  }

  const readback = await readMarketHistoryCoverage({
    operationalStateStore,
    symbol: evidence.symbol,
  })
  if (readback?.ok !== true) {
    return toResult({
      errors: readback?.errors ?? [new Error("Committed market-history coverage could not be read back")],
    })
  }
  if (!matchesCoverage({
    coverage: readback.data,
    evidence,
  })) {
    throw new Error("Committed market-history coverage does not match the reviewed evidence")
  }
  return toResult({
    data: Object.freeze({
      confirmed: true,
      alreadyConfirmed: false,
      audit,
      coverage: readback.data,
    }),
  })
}

async function reconcileAndCommitCoverage({ operationalStateStore, reconcileMarketState, evidence }) {
  const historyRetentionEvidence = createHistoryRetentionEvidence({ evidence })
  const reconciliation = await reconcileMarketState({ historyRetentionEvidence })
  const readiness = validateMarketReconciliationReadiness({
    reconciliation,
    evidence,
  })
  if (readiness.result) {
    return readiness.result
  }
  return appendAndVerifyCoverage({
    operationalStateStore,
    evidence,
    audit: readiness.audit,
  })
}

/**
 * Confirm the first market-history baseline only after a complete one-market
 * recovery reconciliation succeeds.
 *
 * The fact identity is deterministic per symbol so concurrent attempts with
 * conflicting evidence collide at the durable store's idempotency boundary.
 * Existing coverage for the symbol is never silently replaced or narrowed.
 *
 * @param {object} options
 * @param {object} options.operationalStateStore - ADR-0001 Operational State Store record read/append port.
 * @param {string} options.symbol - Canonical uppercase target market symbol.
 * @param {number} options.coveredFromTime - Earliest operator-reviewed history timestamp (Unix ms).
 * @param {number} options.verifiedAt - Operator verification timestamp (Unix ms).
 * @param {string} options.evidenceDigest - SHA-256 digest of the reviewed evidence artifact.
 * @param {string} options.verifiedBy - Stable, non-secret operator identity.
 * @param {Function} options.reconcileMarketState - One-market read-only reconciliation use case.
 * @returns {Promise<object>} Confirmation outcome; no fact is appended unless reconciliation is ready.
 */
export async function confirmMarketHistoryCoverage(options = {}) {
  try {
    const { evidence } = validateConfirmationInput(options)
    const existingResult = await readExistingCoverage({
      operationalStateStore: options.operationalStateStore,
      symbol: options.symbol,
      evidence,
    })
    if (existingResult) {
      return existingResult
    }
    return await reconcileAndCommitCoverage({
      operationalStateStore: options.operationalStateStore,
      reconcileMarketState: options.reconcileMarketState,
      evidence,
    })
  } catch (error) {
    return toResult({ error })
  }
}
