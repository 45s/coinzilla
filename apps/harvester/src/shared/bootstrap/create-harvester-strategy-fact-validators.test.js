import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterStrategyFactValidators } from "../../bootstrap/create-harvester-strategy-fact-validators.js"

test("rejects fact types without an owning strategy validator", () => {
  const validators = createHarvesterStrategyFactValidators()

  assert.equal(
    validators.supports("UNSUPPORTED"),
    false,
    "Unknown fact types must not be claimed by the strategy validator registry.",
  )
  assert.throws(
    () => validators.validate({
      factType: "UNSUPPORTED",
      canonicalData: {},
    }),
    /No owning strategy fact validator is registered/,
    "Unknown fact types must fail closed when validation is requested.",
  )
})

test("keeps the historical fact name only as a persistence compatibility alias", () => {
  const validators = createHarvesterStrategyFactValidators()

  assert.equal(
    validators.supports("LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED"),
    true,
    "The canonical LPR mixed-SELL fact must be owned by the LPR validator.",
  )
  assert.equal(
    validators.supports("RECOVERY_SELLER_MIXED_SELL_RECONCILED"),
    true,
    "The historical LPR reconciliation fact identifier must remain readable as an explicit compatibility alias.",
  )
  assert.throws(
    () => validators.validate({
      factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
      canonicalData: {},
      operation: "append",
    }),
    /Historical LPR reconciliation fact identifiers are read-only/,
    "The historical compatibility alias must never be used for new writes.",
  )
})

test("routes Conservative recovery-cycle facts through their owning strategy validators", () => {
  const validators = createHarvesterStrategyFactValidators()

  assert.equal(
    validators.supports("RECOVERY_CYCLE_COMPLETED"),
    true,
    "Conservative recovery-cycle completion facts must be registered by the Conservative context.",
  )
  assert.throws(
    () => validators.validate({
      factType: "RECOVERY_CYCLE_COMPLETED",
      canonicalData: {
        cycleId: "not-a-canonical-digest",
        marketId: "binance:BTCUSDT",
        venue: "binance",
        symbol: "BTCUSDT",
        baseAssetId: "asset:BTC",
        quoteAssetId: "asset:USDT",
        appliedFillIds: ["fill-1"],
        sellOrderClientId: "client-sell-1",
        sellOrderBrokerOrderId: "broker-sell-1",
      },
      factId: "invalid-recovery-cycle-fact",
    }),
    /Recovery-cycle completion identity is not canonical/,
    "Conservative recovery-cycle facts must be validated by their owning domain validator, not accepted as generic facts.",
  )
})
