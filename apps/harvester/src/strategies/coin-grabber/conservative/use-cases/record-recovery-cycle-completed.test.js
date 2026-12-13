import assert from "node:assert/strict"
import test from "node:test"
import { Asset, CanonicalOrder, Market, Quantity } from "@coinzilla/entities"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import { createRecoveryCycleRecorderFixture } from "../../../../../test/support/recovery-cycle-recorder-fixture.js"
import { recordRecoveryCycleCompleted } from "./record-recovery-cycle-completed.js"

test("rejects incomplete recovery-cycle evidence before writing a durable completion fact", async () => {
  let appendCalls = 0
  const result = await recordRecoveryCycleCompleted({
    operationalStateStore: {
      append: async () => {
        appendCalls += 1
        return {
          ok: true,
          data: {
            durable: true,
          },
        }
      },
    },
  })
  assert.equal(result.ok, false)
  assert.equal(appendCalls, 0, "Incomplete completion evidence must fail before a durable write.")
})

test("persists canonical eligible completion evidence before the cycle reset", async () => {
  const fixture = createRecoveryCycleRecorderFixture()
  const result = await recordRecoveryCycleCompleted(fixture)
  assert.equal(result.ok, true, "A fully reconciled profitable recovery cycle must be durably recorded.")
  assert.equal(fixture.appendedFacts.length, 1, "The completion boundary must append exactly one durable fact.")
  assert.equal(fixture.appendedFacts[0].factType, "RECOVERY_CYCLE_COMPLETED")
  assert.deepEqual(
    fixture.appendedFacts[0].data.inventoryDisposition,
    {
      disposition: "EXCHANGE_DUST",
      remainingQuantity: "0",
    },
    "The canonical inventory disposition must be included in the immutable completion identity.",
  )
})

test("does not authorize a cycle reset when the append does not confirm durability", async () => {
  const fixture = createRecoveryCycleRecorderFixture()
  fixture.operationalStateStore.append = async () => ({
    ok: true,
    data: {
      durable: false,
    },
  })
  const result = await recordRecoveryCycleCompleted(fixture)
  assert.equal(result.ok, false, "A non-durable completion append must not authorize a reset.")
  assert.match(
    result.errors?.[0]?.message ?? "",
    /did not confirm durable commitment/,
    "The caller must receive an explicit durability failure.",
  )
})


test("rejects missing append, non-eligible, foreign-market and empty-fill completion evidence", async () => {
  const missingAppend = await recordRecoveryCycleCompleted({})
  assert.equal(missingAppend.ok, false, "A missing durable append capability must fail closed.")

  const ineligible = createRecoveryCycleRecorderFixture({
    eligible: false,
  })
  assert.equal(
    (await recordRecoveryCycleCompleted(ineligible)).ok,
    false,
    "An ineligible recovery cycle must not be recorded as completed.",
  )

  const foreignMarket = createRecoveryCycleRecorderFixture()
  const foreignBaseAsset = new Asset({
    id: "asset:ETH",
    code: "ETH",
  })
  const foreignMarketEntity = new Market({
    venue: "binance",
    symbol: "ETHUSDT",
    baseAsset: foreignBaseAsset,
    quoteAsset: foreignMarket.market.quoteAsset,
  })
  const foreignQuantity = new Quantity({
    amount: "1",
    asset: foreignBaseAsset,
  })
  foreignMarket.sellOrder = new CanonicalOrder({
    clientOrderId: "foreign-market-sell",
    brokerOrderId: "broker-foreign-market-sell",
    market: foreignMarketEntity,
    side: "SELL",
    type: "MARKET",
    originalQuantity: foreignQuantity,
    executedQuantity: foreignQuantity,
    status: "FILLED",
  })
  assert.equal(
    (await recordRecoveryCycleCompleted(foreignMarket)).ok,
    false,
    "A terminal SELL from another market must not close this market's recovery cycle.",
  )

  const noFills = createRecoveryCycleRecorderFixture()
  noFills.recoveryLedger = new RecoveryLedger({
    market: noFills.market,
    buyCost: "10",
    netSellProceeds: "11",
    appliedFillIds: [],
    appliedFillFingerprints: [],
  })
  const noFillResult = await recordRecoveryCycleCompleted(noFills)
  assert.equal(noFillResult.ok, false, "A completed cycle requires at least one applied execution fill.")
  assert.match(noFillResult.errors?.[0]?.message ?? "", /at least one applied execution fill/)
})

test("rejects mismatched canonical accounting and completion quantities", async () => {
  const cases = [
    (fixture) => {
      fixture.completion.realizedNetProfit = "0.5"
    },
    (fixture) => {
      fixture.completion.freeQuantity = "0.5"
    },
    (fixture) => {
      fixture.completion.minProfit = "0.02"
    },
    (fixture) => {
      fixture.recoveryLedger = new RecoveryLedger({
        market: fixture.market,
        buyCost: "9",
        netSellProceeds: "11",
        appliedFillIds: ["fill-1"],
        appliedFillFingerprints: [
          {
            id: "fill-1",
            fingerprint: "canonical-fill-fingerprint-1",
          },
        ],
      })
    },
  ]
  for (const mutate of cases) {
    const fixture = createRecoveryCycleRecorderFixture()
    mutate(fixture)
    const result = await recordRecoveryCycleCompleted(fixture)
    assert.equal(result.ok, false, "A cycle boundary must reject any mismatch between canonical Position, RecoveryLedger and completion facts.")
  }
})
