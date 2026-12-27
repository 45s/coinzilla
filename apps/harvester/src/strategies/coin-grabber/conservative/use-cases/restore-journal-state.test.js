import assert from "node:assert/strict"
import test from "node:test"
import {
  createConservativeTrailingBuySymbols,
  replayConservativeRecoveryCycle,
  validateConservativeRecoveryCycleEvaluations,
  getConservativeStrategyPausedMarkets,
} from "./restore-journal-state.js"

test("restores trailing-buy eligibility only when a cycle completed after the last BUY", () => {
  const symbols = createConservativeTrailingBuySymbols({
    completedCycleSequenceBySymbol: new Map([
      ["ADAUSDT", 10],
      ["DOGEUSDT", 20],
      ["LINKUSDT", 30],
    ]),
    trailingBuySequenceBySymbol: new Map([
      ["ADAUSDT", 9],
      ["DOGEUSDT", 20],
      ["LINKUSDT", 31],
    ]),
  })
  assert.deepEqual([...symbols], ["ADAUSDT"])
})

test("fails closed when recovery-cycle replay has no canonical ledger and Position", () => {
  assert.throws(
    () => replayConservativeRecoveryCycle({
      item: {
        marketId: "binance:ADAUSDT",
        symbol: "ADAUSDT",
      },
      sequence: 10,
      market: {
        id: "binance:ADAUSDT",
      },
      state: {
        recoveryLedgers: new Map(),
        portfolio: {
          getPosition: () => undefined,
        },
      },
    }),
    /Position and RecoveryLedger/,
  )
})


test("Conservative validates recovery-cycle evidence against canonical market identity", () => {
  validateConservativeRecoveryCycleEvaluations({
    recoveryCycleEvaluations: [{
      symbol: "BTCUSDT",
      marketId: "market:BTCUSDT",
      sellOrderClientId: "recovery-sell-1",
      sellOrderBrokerOrderId: "broker-order-1",
      reason: "MIN_PROFIT_NOT_MET",
      outcome: "BLOCKED",
      sequence: 12,
      realizedNetProfit: "0.01",
      activeQuantity: "0.1",
      keepQuantity: "0.01",
      minProfit: "0.02",
    }],
    marketMetadata: new Map(),
    requireMarket: () => ({ id: "market:BTCUSDT" }),
  })
  assert.throws(
    () => validateConservativeRecoveryCycleEvaluations({
      recoveryCycleEvaluations: [{
        symbol: "BTCUSDT",
        marketId: "market:BTCUSDT",
        sellOrderClientId: "recovery-sell-1",
        sellOrderBrokerOrderId: "broker-order-1",
        reason: "MIN_PROFIT_NOT_MET",
        outcome: "BLOCKED",
        sequence: 12,
        realizedNetProfit: "0.01",
        activeQuantity: "0.1",
        keepQuantity: "0.01",
        minProfit: "0.02",
      }],
      marketMetadata: new Map(),
      requireMarket: () => ({ id: "market:OTHER" }),
    }),
    /market identity conflicts with canonical exchange metadata/,
  )
})

test("Conservative derives only BLOCKED recovery markets as strategy pauses", () => {
  assert.deepEqual(
    [...getConservativeStrategyPausedMarkets({
      recoveryCycleEvaluations: [
        { symbol: "BTCUSDT",
outcome: "BLOCKED" },
        { symbol: "ETHUSDT",
outcome: "CONTINUE_SELL_THROUGH" },
      ],
    })],
    ["BTCUSDT"],
  )
})
