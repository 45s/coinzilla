import assert from "node:assert/strict"
import nodeTest from "node:test"

import {
  assessShutdownRecoverySellCoverage,
  cancelStaleShutdownRecoverySells,
  isShutdownRecoveryInputUnavailable,
  shutdownRecoveryError,
} from "./shutdown-recovery-sell-coverage.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[shutdown-recovery-sell-coverage.test.js] ${name}`, ...testArgs)
}

test("classifies unavailable recovery inputs without misclassifying exchange-filter rejection", () => {
  for (const reason of [
    "MARKET_PRICE_UNAVAILABLE",
    "STALE_MARKET_PRICE",
    "MARKET_METADATA_UNAVAILABLE",
    "KEEP_QUANTITY_UNAVAILABLE",
    "RECOVERY_SELL_PLAN_UNAVAILABLE",
    "MARKET_METADATA_LOOKUP_FAILED",
    "RECOVERY_SELL_OWNERSHIP_UNVERIFIED",
  ]) {
    assert.equal(
      isShutdownRecoveryInputUnavailable({ assessment: { reason } }),
      true,
      `The ${reason} state must block recovery evaluation`,
    )
  }
  assert.equal(
    isShutdownRecoveryInputUnavailable({
      assessment: { reason: "SELL_EXCHANGE_FILTER_REJECTED" },
    }),
    false,
    "A strategy exchange-filter decision is distinct from unavailable recovery inputs",
  )
})


function createCoverageDependencies({
  position = {
    positionId: "position-1",
    quantity: { amount: "10" },
    spent: { amount: "100" },
  },
  activeOrders = [],
  marketPrice = { price: "10" },
  metadata = {
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
  },
  getOwnership = () => undefined,
  getActiveOrders = () => activeOrders,
  strategyPolicy = {
    evaluate: () => ({
      actions: [{
        side: "SELL",
        quantity: "9",
        price: "12",
      }],
    }),
  },
  isMarketPriceFresh = () => true,
  cancelAndReconcileRecoverySells = async () => ({ ok: true }),
  pairEnabled = true,
} = {}) {
  return {
    pairs: {
      ADAUSDT: {
        enabled: pairEnabled,
        keepQuantity: "1",
      },
    },
    state: {
      prices: marketPrice
        ? new Map([["ADAUSDT", marketPrice]])
        : new Map(),
      lastBuyPrices: new Map(),
      registry: {
        orders: activeOrders,
        getActiveOrders,
        getOwnership,
      },
    },
    getCurrentMarketMetadata: () => metadata,
    getPortfolio: () => ({
      getPosition: () => position,
    }),
    getRecoveryLedger: () => ({ netSellProceeds: "0" }),
    isMarketPriceFresh,
    strategyPolicy,
    settings: {},
    cancelAndReconcileRecoverySells,
  }
}

function createOwnedRecoverySell() {
  return {
    side: "SELL",
    status: "OPEN",
    clientOrderId: "cg-recovery-sell",
    brokerOrderId: "exchange-cg-recovery-sell",
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
    remainingQuantity: { amount: "9" },
    limitPrice: { amount: "12" },
  }
}

const conservativeRecoveryOwnership = {
  strategyId: StrategyId.COIN_GRABBER,
  purpose: "RECOVERY_SELL",
  positionId: "position-1",
}

test("preserves generic strategy-evaluation failures as unavailable recovery evidence", () => {
  const cause = new Error("strategy policy unavailable")
  const assessment = assessShutdownRecoverySellCoverage({
    dependencies: createCoverageDependencies({
      strategyPolicy: {
        evaluate: () => { throw cause },
      },
    }),
    symbol: "ADAUSDT",
  })
  assert.equal(assessment.covered, false)
  assert.equal(assessment.reason, "RECOVERY_SELL_PLAN_UNAVAILABLE")
  assert.equal(assessment.errorCode, "SHUTDOWN_RECOVERY_STRATEGY_EVALUATION_FAILED")
  assert.equal(assessment.cause.cause, cause)
})

test("preserves an existing typed strategy-evaluation failure without wrapping it", () => {
  const typedError = shutdownRecoveryError({
    code: "STRATEGY_POLICY_READ_FAILED",
    message: "Strategy policy read failed",
  })
  const assessment = assessShutdownRecoverySellCoverage({
    dependencies: createCoverageDependencies({
      strategyPolicy: {
        evaluate: () => { throw typedError },
      },
    }),
    symbol: "ADAUSDT",
  })
  assert.equal(assessment.reason, "RECOVERY_SELL_PLAN_UNAVAILABLE")
  assert.equal(assessment.errorCode, "STRATEGY_POLICY_READ_FAILED")
  assert.equal(assessment.cause, typedError)
})

test("reports unavailable and stale market prices before evaluating a recovery SELL", () => {
  const missingPrice = assessShutdownRecoverySellCoverage({
    dependencies: createCoverageDependencies({ marketPrice: null }),
    symbol: "ADAUSDT",
  })
  assert.equal(missingPrice.reason, "MARKET_PRICE_UNAVAILABLE")

  const stalePrice = assessShutdownRecoverySellCoverage({
    dependencies: createCoverageDependencies({
      isMarketPriceFresh: () => false,
    }),
    symbol: "ADAUSDT",
  })
  assert.equal(stalePrice.reason, "STALE_MARKET_PRICE")
})

test("accepts a market with no position or owned Recovery SELL as requiring no recovery", () => {
  const assessment = assessShutdownRecoverySellCoverage({
    dependencies: createCoverageDependencies({
      position: null,
      metadata: undefined,
      pairEnabled: false,
    }),
    symbol: "ADAUSDT",
  })
  assert.equal(assessment.covered, true)
  assert.equal(assessment.reason, null)
})

test("reports an owned Recovery SELL as unnecessary when inventory is already at keepQuantity", () => {
  const order = createOwnedRecoverySell()
  const assessment = assessShutdownRecoverySellCoverage({
    dependencies: createCoverageDependencies({
      position: {
        positionId: "position-1",
        quantity: { amount: "1" },
        spent: { amount: "100" },
      },
      activeOrders: [order],
      getOwnership: () => conservativeRecoveryOwnership,
    }),
    symbol: "ADAUSDT",
  })
  assert.equal(assessment.covered, false)
  assert.equal(assessment.reason, "RECOVERY_SELL_UNNECESSARY")
})

test("returns an explicit typed failure when cancellation metadata is unavailable", async () => {
  const result = await cancelStaleShutdownRecoverySells({
    dependencies: createCoverageDependencies({ metadata: undefined }),
    symbol: "ADAUSDT",
    assessment: { covered: false },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, "SHUTDOWN_RECOVERY_MARKET_METADATA_UNAVAILABLE")
})

test("wraps unexpected cancellation precondition failures with the affected market", async () => {
  const result = await cancelStaleShutdownRecoverySells({
    dependencies: createCoverageDependencies({
      getActiveOrders: () => { throw new Error("registry unavailable") },
    }),
    symbol: "ADAUSDT",
    assessment: { covered: false },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, "SHUTDOWN_RECOVERY_CANCELLATION_PRECONDITION_FAILED")
  assert.equal(result.error.context.symbol, "ADAUSDT")
})

test("preserves cancellation failures and unresolved cancellation responses", async () => {
  const order = createOwnedRecoverySell()
  const dependencies = createCoverageDependencies({
    activeOrders: [order],
    getActiveOrders: () => [order],
    getOwnership: () => conservativeRecoveryOwnership,
    cancelAndReconcileRecoverySells: async () => {
      throw new Error("broker cancellation failed")
    },
  })
  const thrown = await cancelStaleShutdownRecoverySells({
    dependencies,
    symbol: "ADAUSDT",
    assessment: { covered: false },
  })
  assert.equal(thrown.ok, false)
  assert.equal(thrown.error.code, "SHUTDOWN_RECOVERY_CANCELLATION_FAILED")

  const unresolved = await cancelStaleShutdownRecoverySells({
    dependencies: {
      ...dependencies,
      cancelAndReconcileRecoverySells: async () => ({ ok: false }),
    },
    symbol: "ADAUSDT",
    assessment: { covered: false },
  })
  assert.equal(unresolved.ok, false)
  assert.equal(unresolved.error.code, "SHUTDOWN_RECOVERY_CANCELLATION_UNRESOLVED")
})

test("does not cancel a Recovery SELL when its canonical Position ownership cannot be verified", async () => {
  const order = createOwnedRecoverySell()
  let ownershipReads = 0
  const result = await cancelStaleShutdownRecoverySells({
    dependencies: createCoverageDependencies({
      activeOrders: [order],
      getActiveOrders: () => [order],
      getOwnership: () => {
        ownershipReads += 1
        return ownershipReads === 1
          ? conservativeRecoveryOwnership
          : {
            ...conservativeRecoveryOwnership,
            positionId: undefined,
          }
      },
    }),
    symbol: "ADAUSDT",
    assessment: { covered: false },
  })
  assert.equal(result.ok, false)
  assert.equal(result.errors?.[0]?.code ?? result.error?.code, "RECOVERY_SELL_CANCELLATION_SCOPE_UNVERIFIED")
})
