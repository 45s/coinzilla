import assert from "node:assert/strict"
import test from "node:test"
import { allocateOrderCommitments } from "../../../domain/orders/allocate-order-commitments.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerActionAuthorizer } from "./create-action-authorizer.js"

const symbol = "ZROUSDT"
const action = Object.freeze({
  side: "BUY",
  quantity: "1",
  price: "10",
  positionId: "rs-position-1",
})
const snapshot = Object.freeze({
  planInput: Object.freeze({
    recoveryQuantity: "0",
    verifiedUnreservedLegacyQuantity: "0",
    recoveryCostBasis: "0",
  }),
  cumulativeNetSellProceeds: "0",
})
const input = Object.freeze({
  symbol,
  marketMetadata: Object.freeze({
    market: Object.freeze({
      id: symbol,
      baseAsset: Object.freeze({ id: "ZRO" }),
      quoteAsset: Object.freeze({ id: "USDT" }),
    }),
  }),
})

function createAuthorizerState({ activeOrders } = {}) {
  const ownershipByClientOrderId = new Map(activeOrders.map((order) => [
    order.clientOrderId,
    { strategyId: order.strategyId ?? StrategyId.COIN_GRABBER },
  ]))
  return {
    registry: {
      getActiveOrders: () => activeOrders,
      getOwnership: ({ clientOrderId }) => ownershipByClientOrderId.get(clientOrderId),
    },
  }
}

function createDefaultAccountSnapshot({ quoteBalance, baseBalance } = {}) {
  return {
    balances: [],
    getFreeBalance: ({ assetId }) => ({
      amount: assetId === "USDT" ? quoteBalance : baseBalance,
    }),
    getPortfolioBaseQuantityBaseline: () => "0",
    getAdditionalTrackedBaseQuantityBaseline: () => "0",
    getQuoteCashFlowBaseline: () => "0",
    getCommittedQuoteBalanceBaseline: () => "0",
    getCommittedBaseBalanceBaseline: () => "0",
  }
}

function createAuthorizerStopWorkflow({ onLatch } = {}) {
  return {
    latch: async () => {
      onLatch()
      return {
        ok: true,
        data: { durable: true },
      }
    },
  }
}

function createAuthorizer({
  quoteBalance = "100",
  baseBalance = "0",
  accountSnapshot,
  activeOrders = [],
  actionOverride = action,
  snapshotOverride = snapshot,
  portfolioOverride,
  investmentLimit = "100",
} = {}) {
  let latchCount = 0
  const state = createAuthorizerState({ activeOrders })
  const portfolio = portfolioOverride ?? {
    positions: [],
    getPosition: () => undefined,
  }
  const currentSnapshot = accountSnapshot === undefined
    ? createDefaultAccountSnapshot({
        quoteBalance,
        baseBalance,
      })
    : accountSnapshot
  const legacyPositionReducerStopWorkflow = createAuthorizerStopWorkflow({
    onLatch: () => {
      latchCount += 1
    },
  })
  const authorize = createLegacyPositionReducerActionAuthorizer({
    state,
    legacyPositionReducerPairs: {
      [symbol]: { investmentLimit },
    },
    legacyPositionReducerStopWorkflow,
    getPortfolio: () => portfolio,
    getAccountSnapshot: () => currentSnapshot,
    getAdditionalTrackedBaseQuantity: () => [],
    getAdditionalTrackedQuoteCashFlow: () => [],
    allocateOrderCommitments,
  })
  return {
    authorize: () => authorize({
      action: actionOverride,
      snapshot: snapshotOverride,
      input,
    }),
    getLatchCount: () => latchCount,
  }
}


function makeActiveOrder({
  clientOrderId,
  symbol: orderSymbol = symbol,
  marketId = orderSymbol,
  baseAssetId = "ZRO",
  quoteAssetId = "USDT",
  side = "BUY",
  remainingQuantity = "9.1",
  limitPrice = "10",
} = {}) {
  return {
    clientOrderId,
    market: {
      id: marketId,
      symbol: orderSymbol,
      baseAsset: { id: baseAssetId },
      quoteAsset: { id: quoteAssetId },
    },
    side,
    remainingQuantity: { amount: remainingQuantity },
    limitPrice: { amount: limitPrice },
  }
}

test("authorizes an RS BUY only after account-wide quote and pair commitments are allocated", async () => {
  const runtime = createAuthorizer()
  const result = await runtime.authorize()

  assert.equal(result.ok, true, "A fully funded RS action must receive an allocation authorization.")
  assert.equal(result.data.allowed, true, "The action must be executable after exact account allocation.")
  assert.equal(runtime.getLatchCount(), 0, "A valid allocation must not latch STOP.")
})

test("defers an RS BUY when the shared account has insufficient quote without latching STOP", async () => {
  const runtime = createAuthorizer({ quoteBalance: "0" })
  const result = await runtime.authorize()

  assert.equal(result.ok, true, "Insufficient quote is a normal deferred allocation, not an accounting error.")
  assert.equal(result.data.skipped, true, "The action must be withheld when account quote is unavailable.")
  assert.equal(result.data.reason, "INSUFFICIENT_QUOTE_BALANCE", "The allocator's precise deferral reason must be retained.")
  assert.equal(runtime.getLatchCount(), 0, "A normal budget deferral must not latch STOP.")
})

test("latches durable STOP when the account snapshot is missing", async () => {
  const runtime = createAuthorizer({ accountSnapshot: null })
  const result = await runtime.authorize()

  assert.equal(result.ok, false, "A missing account snapshot must fail the allocation request.")
  assert.equal(runtime.getLatchCount(), 1, "A missing account snapshot must latch durable STOP.")
})


test("reserves same-market CG BUY commitments before authorizing an RS BUY", async () => {
  const conservativeOrder = makeActiveOrder({
    clientOrderId: "cg-same-market-buy",
    symbol,
    remainingQuantity: "9.1",
  })
  const runtime = createAuthorizer({
    activeOrders: [conservativeOrder],
  })
  const result = await runtime.authorize()

  assert.equal(result.ok, true, "A valid CG order must remain a normal account commitment during RS allocation.")
  assert.equal(result.data.skipped, true, "The RS BUY must defer when the same-market CG BUY leaves less than its required quote.")
  assert.equal(result.data.reason, "INSUFFICIENT_QUOTE_BALANCE", "The shared allocator must report the account-wide quote reservation as the deferral reason.")
  assert.equal(runtime.getLatchCount(), 0, "A valid same-market CG commitment must not be misclassified as an accounting STOP.")
})

test("reserves different-market CG BUY commitments sharing the same quote asset before authorizing an RS BUY", async () => {
  const conservativeOrder = makeActiveOrder({
    clientOrderId: "cg-doge-buy",
    symbol: "DOGEUSDT",
    marketId: "binance:DOGEUSDT",
    baseAssetId: "DOGE",
    quoteAssetId: "USDT",
    remainingQuantity: "9.1",
  })
  const runtime = createAuthorizer({
    activeOrders: [conservativeOrder],
  })
  const result = await runtime.authorize()

  assert.equal(result.ok, true, "A different-market CG order using the same USDT asset must remain a valid account commitment.")
  assert.equal(result.data.skipped, true, "The RS BUY must account for CG quote reservations across every market sharing USDT.")
  assert.equal(result.data.reason, "INSUFFICIENT_QUOTE_BALANCE", "The allocator must identify the shared quote-asset reservation as the deferral reason.")
  assert.equal(runtime.getLatchCount(), 0, "Cross-market quote contention is a normal deferral, not a global STOP.")
})

test("latches STOP rather than double-selling base reserved by a same-market CG order", async () => {
  const conservativeOrder = makeActiveOrder({
    clientOrderId: "cg-same-market-sell",
    symbol,
    side: "SELL",
    remainingQuantity: "0.6",
    limitPrice: "20",
  })
  const recoveryPortfolio = {
    positions: [{
      market: input.marketMetadata.market,
      totalBaseQuantity: { amount: "1" },
      quoteNetCashFlow: { amount: "0" },
    }],
    getPosition: () => ({
      baseQuantity: { amount: "1" },
      spent: { amount: "10" },
    }),
  }
  const runtime = createAuthorizer({
    baseBalance: "0",
    activeOrders: [conservativeOrder],
    actionOverride: {
      side: "SELL",
      quantity: "0.5",
      positionId: "rs-position-1",
    },
    snapshotOverride: {
      planInput: {
        recoveryQuantity: "1",
        verifiedUnreservedLegacyQuantity: "0",
        recoveryCostBasis: "10",
      },
      cumulativeNetSellProceeds: "0",
    },
    portfolioOverride: recoveryPortfolio,
  })
  const result = await runtime.authorize()

  assert.equal(result.ok, false, "An RS SELL that overlaps a CG-reserved base quantity must fail closed.")
  assert.equal(runtime.getLatchCount(), 1, "An attempted cross-strategy double-sell must latch durable account-wide STOP.")
})


test("RS-002-006-B: keeps the unfilled portion of a partially filled RS BUY reserved in account allocation", async () => {
  const partiallyFilledRecoveryBuy = makeActiveOrder({
    clientOrderId: "rs-partially-filled-buy",
    side: "BUY",
    remainingQuantity: "6",
    limitPrice: "10",
  })
  partiallyFilledRecoveryBuy.status = "PARTIALLY_FILLED"
  partiallyFilledRecoveryBuy.strategyId = StrategyId.LEGACY_POSITION_REDUCER

  const runtime = createAuthorizer({
    quoteBalance: "65",
    activeOrders: [partiallyFilledRecoveryBuy],
  })
  const result = await runtime.authorize()

  assert.equal(result.ok, true, "A valid partially filled RS BUY must remain a normal account commitment.")
  assert.equal(result.data.skipped, true, "The new action must defer when the 60-unit unfilled RS commitment leaves only 5 quote units available.")
  assert.equal(result.data.reason, "INSUFFICIENT_QUOTE_BALANCE", "The application allocator must report the remaining partial-order commitment as the exact deferral cause.")
  assert.equal(runtime.getLatchCount(), 0, "A valid partial-order reservation must not latch STOP.")
})

test("RS-002-020-B: counts an owned pending BUY commitment exactly once at the pair investment cap", async () => {
  const pendingRecoveryBuy = makeActiveOrder({
    clientOrderId: "rs-pending-buy-at-cap",
    side: "BUY",
    remainingQuantity: "6",
    limitPrice: "10",
  })
  pendingRecoveryBuy.status = "PARTIALLY_FILLED"
  pendingRecoveryBuy.strategyId = StrategyId.LEGACY_POSITION_REDUCER

  const runtime = createAuthorizer({
    quoteBalance: "1000",
    activeOrders: [pendingRecoveryBuy],
    actionOverride: {
      side: "BUY",
      quantity: "2",
      price: "10",
      positionId: "rs-position-1",
    },
    snapshotOverride: {
      planInput: {
        recoveryQuantity: "0",
        verifiedUnreservedLegacyQuantity: "0",
        recoveryCostBasis: "20",
      },
      cumulativeNetSellProceeds: "0",
    },
  })
  const result = await runtime.authorize()

  assert.equal(result.ok, true, "An owned pending RS commitment must be a valid account allocation input.")
  assert.equal(result.data.allowed, true, "20 spent + 60 pending commitment + 20 new action must be accepted at exact 100 investment equality, proving the pending commitment is counted once.")
  assert.equal(runtime.getLatchCount(), 0, "Exact cap equality must not latch STOP.")

  const belowCapRuntime = createAuthorizer({
    quoteBalance: "1000",
    investmentLimit: "99",
    activeOrders: [pendingRecoveryBuy],
    actionOverride: {
      side: "BUY",
      quantity: "2",
      price: "10",
      positionId: "rs-position-1",
    },
    snapshotOverride: {
      planInput: {
        recoveryQuantity: "0",
        verifiedUnreservedLegacyQuantity: "0",
        recoveryCostBasis: "20",
      },
      cumulativeNetSellProceeds: "0",
    },
  })
  const belowCapResult = await belowCapRuntime.authorize()

  assert.equal(belowCapResult.ok, true, "A below-cap allocation is a normal deferral, not an accounting error.")
  assert.equal(belowCapResult.data.skipped, true, "20 spent + 60 pending + 20 proposed must exceed a 99 pair cap.")
  assert.equal(belowCapResult.data.reason, "PAIR_INVESTMENT_LIMIT", "The pending commitment must be included once; omitting it would incorrectly allow the proposed BUY.")
  assert.equal(belowCapRuntime.getLatchCount(), 0, "A pair investment limit deferral must not latch STOP.")
})

test("canonical LPR action-authorizer factory accepts its durable STOP and strategy dependencies", () => {
  const authorize = createLegacyPositionReducerActionAuthorizer({
    legacyPositionReducerPairs: {
      [symbol]: {
        enabled: true,
        investmentLimit: "100",
      },
    },
    legacyPositionReducerStopWorkflow: createAuthorizerStopWorkflow({ onLatch: () => {} }),
    getPortfolio: () => ({
      positions: [],
      getPosition: () => undefined,
    }),
    getAccountSnapshot: () => createDefaultAccountSnapshot({
      quoteBalance: "100",
      baseBalance: "0",
    }),
    getAdditionalTrackedBaseQuantity: () => "0",
    getAdditionalTrackedQuoteCashFlow: () => "0",
    allocateOrderCommitments,
  })
  assert.equal(typeof authorize, "function")
})

