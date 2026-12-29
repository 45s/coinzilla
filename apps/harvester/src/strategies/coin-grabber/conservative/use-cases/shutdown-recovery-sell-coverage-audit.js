import { toResult } from "@coinzilla/utils"
import { assessShutdownRecoverySellCoverage } from "./shutdown-recovery-sell-coverage.js"

function createCoverageInventoryFields(assessment) {
  return {
    activeQuantity: assessment.activeQuantity ?? null,
    keepQuantity: assessment.keepQuantity ?? null,
    sellableQuantity: assessment.sellableQuantity ?? null,
    committedQuantity: assessment.committedQuantity ?? null,
    requiredQuantity: assessment.requiredQuantity ?? null,
    requiredPrice: assessment.requiredPrice ?? null,
    committedPrice: assessment.committedPrice ?? null,
    outstandingRecoveryAmount: assessment.outstandingRecoveryAmount ?? null,
    activeSellCount: assessment.activeSellCount ?? 0,
    inventoryDisposition: assessment.inventoryDisposition ?? null,
  }
}

function createCoverageDecisionFields(assessment) {
  return {
    decisionReasonCode: assessment.decisionReasonCode ?? null,
    decisionReason: assessment.decisionReason ?? null,
  }
}

function createCoverageErrorFields(assessment) {
  return {
    errorCode: assessment.errorCode ?? null,
    errorMessage: assessment.errorMessage ?? null,
    errorContext: assessment.errorContext ?? null,
  }
}

function createShutdownRecoveryCoverageFinding({ symbol, assessment } = {}) {
  return Object.freeze({
    symbol,
    reason: assessment.reason ?? "RECOVERY_SELL_COVERAGE_INVALID",
    ...createCoverageInventoryFields(assessment),
    ...createCoverageDecisionFields(assessment),
    ...createCoverageErrorFields(assessment),
  })
}

function collectShutdownRecoveryCoverageFindings({
  dependencies,
  symbols,
} = {}) {
  const findings = []
  for (const symbol of symbols) {
    const assessment = assessShutdownRecoverySellCoverage({
      dependencies,
      symbol,
    })
    if (!assessment.covered) {
      findings.push(createShutdownRecoveryCoverageFinding({
        symbol,
        assessment,
      }))
    }
  }
  return Object.freeze(findings)
}

export async function auditShutdownRecoverySellCoverage({
  dependencies,
  symbols: requestedSymbols,
} = {}) {
  const { runTransition, pairs } = dependencies
  const symbols = Array.isArray(requestedSymbols)
    ? requestedSymbols
    : Object.entries(pairs).filter(([, pairConfig]) => pairConfig.enabled === true).map(([symbol]) => symbol)
  return runTransition({
    task: async () => {
      const findings = collectShutdownRecoveryCoverageFindings({
        dependencies,
        symbols,
      })
      const marketPriceEventIds = Object.freeze(Object.fromEntries(symbols.map((symbol) => [
        symbol,
        dependencies.state?.marketPriceEventIds?.get(symbol) ?? null,
      ])))
      return toResult({
        data: Object.freeze({
          covered: findings.length === 0,
          findings,
          symbols: Object.freeze([...symbols]),
          marketPriceEventIds,
        }),
      })
    },
  })
}
