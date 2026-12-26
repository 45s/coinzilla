import assert from "node:assert/strict"
import test from "node:test"
import { publishCommissionAssetBaseline } from "./commission-baseline.js"

function createContext() {
  return {
    marketMetadata: new Map([["BTCUSDT", { market: { baseAsset: { id: "asset:BTC",
      code: "BTC" },
      quoteAsset: { id: "asset:USDT",
      code: "USDT" } } }]]),
    state: { preflightSourceTime: 100,
      preflightBalancesByCode: new Map([["BNB", { asset: { id: "asset:BNB",
      code: "BNB" } }]]),
      commissionBaselineAssetIds: new Map(),
      commissionBaselineAssetCodesById: new Map() },
  }
}

test("skips commission baselines for configured market assets and known baselines", async () => {
  const context = createContext()
  assert.equal((await publishCommissionAssetBaseline({ context,
    options: { assetId: "asset:BTC",
    assetCode: "BTC" } })).data.reason, "CONFIGURED_MARKET_ASSET")
  context.state.commissionBaselineAssetIds.set("BNB", "asset:BNB")
  context.state.commissionBaselineAssetCodesById.set("asset:BNB", "BNB")
  assert.equal((await publishCommissionAssetBaseline({ context,
    options: { assetId: "asset:BNB",
    assetCode: "BNB" } })).data.reason, "BASELINE_ALREADY_CAPTURED")
})

test("rejects invalid and contradictory commission identity evidence", async () => {
  const context = createContext()
  await assert.rejects(publishCommissionAssetBaseline({ context,
    options: { assetId: "",
    assetCode: "BNB" } }), /requires assetId and assetCode/)
  await assert.rejects(publishCommissionAssetBaseline({ context,
    options: { assetId: "asset:BTC",
    assetCode: "WRONG" } }), /contradicts configured market metadata/)
  context.state.commissionBaselineAssetIds.set("BNB", "asset:OTHER")
  await assert.rejects(publishCommissionAssetBaseline({ context,
    options: { assetId: "asset:BNB",
    assetCode: "BNB" } }), /mapping is contradictory/)
})

test("requires the durable preflight balance and matching asset identity", async () => {
  const missingSnapshot = createContext()
  missingSnapshot.state.preflightSourceTime = undefined
  await assert.rejects(publishCommissionAssetBaseline({ context: missingSnapshot,
    options: { assetId: "asset:BNB",
    assetCode: "BNB" } }), /before the durable PREFLIGHT/)
  const missingBalance = createContext()
  missingBalance.state.preflightBalancesByCode.clear()
  await assert.rejects(publishCommissionAssetBaseline({ context: missingBalance,
    options: { assetId: "asset:BNB",
    assetCode: "BNB" } }), /missing commission asset/)
  const mismatch = createContext()
  mismatch.state.preflightBalancesByCode.set("BNB", { asset: { id: "asset:OTHER",
    code: "BNB" } })
  await assert.rejects(publishCommissionAssetBaseline({ context: mismatch,
    options: { assetId: "asset:BNB",
    assetCode: "BNB" } }), /identity contradicts/)
})
