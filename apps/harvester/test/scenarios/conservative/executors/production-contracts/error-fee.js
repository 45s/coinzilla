import { BASE, QUOTE, FEE, MARKET, Money, classifySubmissionFailure, makeReconcileTerminalOrderFills, calculateRecoveryFillAccounting, createFill, createCommission, assertion, result, checkSignal } from "./shared.js"
import { createCanonicalOrder } from "./buy-event-safety-persistence.js"

export async function reconcileUnavailableTerminalHistory() {
  let pauseReason
  const reconcile = makeReconcileTerminalOrderFills({
    broker: {
      async getFills() {
        return { ok: false,
          errors: [new Error("broker history unavailable")] }
      },
    },
    processedFillsByOrder: new Map(),
    pause: async ({ reason }) => {
      pauseReason = reason
    },
    processExecutionFillTransition: async () => ({ ok: true }),
  })
  const historyResult = await reconcile({
    order: createCanonicalOrder({
      clientOrderId: "scenario-history-incomplete",
      status: "CANCELED",
      executedQuantity: "1",
      updatedAt: 102,
    }),
  })
  return { historyResult,
    pauseReason }
}

export async function executeConservativeErrorScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const definite = classifySubmissionFailure({
    order: { type: "LIMIT_MAKER" },
    error: { code: "POST_ONLY_WOULD_TAKE" },
  })
  const unknown = classifySubmissionFailure({
    order: { type: "LIMIT" },
    error: { code: "ETIMEDOUT",
      outcomeUnknown: true },
  })
  const history = await reconcileUnavailableTerminalHistory()
  const actual = {
    definiteRejection: definite.definiteRejection,
    unknownOutcomeIsDefinite: unknown.definiteRejection,
    incompleteHistoryFailsClosed: history.historyResult.ok === false,
    incompleteHistoryPauses: history.pauseReason === "TERMINAL_ORDER_FILL_HISTORY_UNAVAILABLE",
  }
  const expected = {
    definiteRejection: true,
    unknownOutcomeIsDefinite: false,
    incompleteHistoryFailsClosed: true,
    incompleteHistoryPauses: true,
  }
  return result({
    runId,
    output: { failureClassification: actual },
    assertions: [assertion({
      name: "unknown broker outcomes and incomplete terminal history remain fail-closed",
      actual,
      expected,
    })],
    trace: [
      { source: "classifySubmissionFailure",
        definite },
      { source: "classifySubmissionFailure",
        unknown },
      { source: "makeReconcileTerminalOrderFills",
        ok: history.historyResult.ok,
        pauseReason: history.pauseReason },
    ],
  })
}

export function createFeeAccountingEvidence() {
  const fills = [
    createFill({
      tradeId: "base-fee-buy",
      side: "BUY",
      quantity: "10",
      price: "1",
      quoteQuantity: "10",
      commissions: [createCommission({ amount: "0.1",
        asset: BASE })],
    }),
    createFill({
      tradeId: "quote-fee-buy",
      side: "BUY",
      quantity: "10",
      price: "1",
      quoteQuantity: "10",
      commissions: [createCommission({ amount: "0.2",
        asset: QUOTE })],
    }),
    createFill({
      tradeId: "third-fee-sell",
      side: "SELL",
      quantity: "10",
      price: "1.2",
      quoteQuantity: "12",
      commissions: [createCommission({
        amount: "0.5",
        asset: FEE,
        quoteValue: new Money({ amount: "0.3",
          asset: QUOTE }),
      })],
    }),
  ]
  const accounting = fills.map((fill) =>
    calculateRecoveryFillAccounting({ market: MARKET,
      fill }))
  let missingValuationRejected = false
  try {
    const fill = createFill({
      tradeId: "missing-third-fee-valuation",
      side: "SELL",
      quantity: "10",
      price: "1.2",
      quoteQuantity: "12",
      commissions: [createCommission({ amount: "0.5",
        asset: FEE })],
    })
    calculateRecoveryFillAccounting({ market: MARKET,
      fill })
  } catch {
    missingValuationRejected = true
  }
  return { fills,
    accounting,
    missingValuationRejected }
}

export async function executeConservativeFeeScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const evidence = createFeeAccountingEvidence()
  const [baseAccounting,
    quoteAccounting,
    thirdAccounting] = evidence.accounting
  const actual = {
    baseCommissionDoesNotChangeQuoteCost: baseAccounting.buyCost === "10",
    quoteCommissionIncludedInBuyCost: quoteAccounting.buyCost,
    thirdAssetCommissionDeductedFromSellProceeds: thirdAccounting.netSellProceeds,
    missingValuationRejected: evidence.missingValuationRejected,
  }
  const expected = {
    baseCommissionDoesNotChangeQuoteCost: true,
    quoteCommissionIncludedInBuyCost: "10.2",
    thirdAssetCommissionDeductedFromSellProceeds: "11.7",
    missingValuationRejected: true,
  }
  const trace = []
  for (const [index,
    fill] of evidence.fills.entries()) {
    trace.push({
      source: "calculateRecoveryFillAccounting",
      fillId: fill.id,
      result: evidence.accounting[index],
    })
  }
  return result({
    runId,
    output: { commissionAccounting: actual },
    assertions: [assertion({
      name: "base, quote and valued third-asset fees are applied by production recovery accounting",
      actual,
      expected,
    })],
    trace,
  })
}
