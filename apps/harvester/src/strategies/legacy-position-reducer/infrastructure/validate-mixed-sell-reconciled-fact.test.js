import assert from "node:assert/strict"
import test from "node:test"
import { sha256OperationalStateValue } from "../../../infrastructure/operational-state/operational-state-canonical.js"
import { validateLegacyPositionReducerMixedSellReconciledFact } from "./validate-mixed-sell-reconciled-fact.js"
import {
  LegacyPositionReducerAccountingError,
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
} from "../domain/accounting-error.js"

function makeFact({ factType = "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED", ...overrides } = {}) {
  const data = {
    cycleId: "rs-cycle-1",
    marketId: "binance:BTCUSDT",
    venue: "binance",
    symbol: "BTCUSDT",
    baseAssetId: "asset:BTC",
    quoteAssetId: "asset:USDT",
    sellOrderClientId: "rs-sell-client-1",
    sellOrderBrokerOrderId: "rs-sell-broker-1",
    terminalStatus: "CANCELED",
    appliedFillIds: ["binance:BTCUSDT:trade-1"],
    accountingApplied: true,
    eligible: false,
    ...overrides,
  }
  const identity = JSON.stringify([
    data.marketId,
    data.cycleId,
    data.sellOrderClientId,
    data.sellOrderBrokerOrderId,
  ])
  const isHistorical = factType === "RECOVERY_SELLER_MIXED_SELL_RECONCILED"
  const prefix = isHistorical
    ? "recovery-seller-mixed-sell-reconciled"
    : "legacy-position-reducer-mixed-sell-reconciled"
  return {
    factType,
    factId: `${prefix}:${sha256OperationalStateValue(identity)}`,
    canonicalData: data,
  }
}

test("accepts the canonical durable terminal LPR mixed-SELL accounting boundary", () => {
  assert.doesNotThrow(
    () => validateLegacyPositionReducerMixedSellReconciledFact(makeFact()),
    "A canonical LPR terminal fact with a committed accounting result must pass schema validation.",
  )
})

test("rejects non-terminal, uncommitted, ambiguous and malformed mixed-SELL boundaries", () => {
  for (const changes of [
    { terminalStatus: "OPEN" },
    { accountingApplied: false },
    { eligible: "true" },
    { appliedFillIds: [] },
    { appliedFillIds: ["fill-1", "fill-1"] },
    { appliedFillIds: [""] },
    { unsupported: true },
    { marketId: "other:BTCUSDT" },
  ]) {
    const fact = makeFact(changes)
    assert.throws(
      () => validateLegacyPositionReducerMixedSellReconciledFact(fact),
      /identity|terminal order|unique canonical|unsupported fields/,
      "Malformed, non-terminal or uncommitted RS reconciliation facts must be rejected.",
    )
  }
})


test("replays the historical LPR mixed-SELL fact type without permitting new legacy writes", () => {
  assert.doesNotThrow(
    () => validateLegacyPositionReducerMixedSellReconciledFact(
      makeFact({ factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED" }),
    ),
    "Historical LPR fact-type records remain readable for operational-state replay.",
  )
})


test("uses the LPR accounting error vocabulary for malformed durable reconciliation facts", () => {
  assert.throws(
    () => validateLegacyPositionReducerMixedSellReconciledFact(makeFact({ terminalStatus: "OPEN" })),
    (error) => error instanceof LegacyPositionReducerAccountingError &&
      !(error instanceof TypeError) &&
      error.code === LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
  );
});
