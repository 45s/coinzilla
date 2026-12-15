import assert from "node:assert/strict"
import { it } from "node:test"
import { createLedgerQueries } from "./ledger-queries.js"

const account = Object.freeze({
  environment: "testnet",
  providerIdentity: Object.freeze({
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  }),
  broker: {},
  symbols: ["DOGEUSDT"],
})

const market = {
  id: "binance:DOGEUSDT",
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset: {
    id: "asset:DOGE",
    code: "DOGE",
  },
  quoteAsset: {
    id: "asset:USDT",
    code: "USDT",
  },
}

function makeExecution({
  tradeId,
  side,
  quantity,
  quoteQuantity,
  executedAt,
  commissionStatus = "COMPLETE",
} = {}) {
  return {
    id: ["execution-", tradeId].join(""),
    environment: account.environment,
    providerType: account.providerIdentity.providerType,
    providerInstanceId: account.providerIdentity.providerInstanceId,
    accountId: account.providerIdentity.accountId,
    marketId: market.id,
    market,
    tradeId,
    brokerOrderId: ["order-", tradeId].join(""),
    clientOrderId: ["client-", tradeId].join(""),
    side,
    price: {
      amount: "10",
      asset: market.quoteAsset,
    },
    quantity: {
      amount: quantity,
      asset: market.baseAsset,
    },
    quoteQuantity: {
      amount: quoteQuantity,
      asset: market.quoteAsset,
    },
    liquidityRole: null,
    commissionStatus,
    executedAt,
    commissions: [],
  }
}

function compareExecutions({ records, direction }) {
  const [left, right] = records
  if (direction === "asc") {
    return left.executedAt - right.executedAt
  }
  return right.executedAt - left.executedAt
}

function createExecutionRepository(records) {
  return {
    async listExecutions({ scope, direction = "desc", limit = 1000, offset = 0 }) {
      const matching = records.filter((record) =>
        record.environment === scope.environment
          && record.providerType === scope.providerIdentity.providerType
          && record.providerInstanceId === scope.providerIdentity.providerInstanceId
          && record.accountId === scope.providerIdentity.accountId)
      matching.sort((...items) => compareExecutions({
        records: items,
        direction,
      }))
      return matching.slice(offset, offset + limit)
    },
    async getSyncStatus() {
      return {
        runId: "run-1",
        status: "completed",
      }
    },
  }
}

it("calculates market summaries and emits only remaining active positions", async () => {
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "1",
      side: "BUY",
      quantity: "2",
      quoteQuantity: "20",
      executedAt: 1,
    }),
    makeExecution({
      tradeId: "2",
      side: "SELL",
      quantity: "1",
      quoteQuantity: "15",
      executedAt: 2,
    }),
  ])
  const queries = createLedgerQueries({
    executionRepository: repository,
  })
  const snapshot = await queries.getSnapshot({
    accounts: [account],
    historyLimit: 10,
  })

  assert.equal(snapshot.marketSummaries[0].executionCount, 2, "The market summary must count every persisted execution, not only the recent page.")
  assert.equal(snapshot.marketSummaries[0].buyExecutionCount, 1, "The market summary must expose the number of BUY executions.")
  assert.equal(snapshot.marketSummaries[0].sellExecutionCount, 1, "The market summary must expose the number of SELL executions.")
  assert.equal(snapshot.marketSummaries[0].remainingQuantity, "1", "The market summary must expose the remaining base inventory after partial sales.")
  assert.equal(snapshot.marketSummaries[0].realizedProfitLoss, "5", "Realized P/L must be calculated from persisted executions.")
  assert.equal(snapshot.positions.length, 1, "A market with remaining inventory must appear as an active position.")
  assert.equal(snapshot.positions[0].remainingCostBasis, "10", "The active position must retain its remaining weighted-average cost basis.")
})

it("retains closed-market history without presenting a zero-quantity active position", async () => {
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "1",
      side: "BUY",
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 1,
    }),
    makeExecution({
      tradeId: "2",
      side: "SELL",
      quantity: "1",
      quoteQuantity: "15",
      executedAt: 2,
    }),
  ])
  const snapshot = await createLedgerQueries({
    executionRepository: repository,
  }).getSnapshot({
    accounts: [account],
  })

  assert.equal(snapshot.marketSummaries[0].realizedProfitLoss, "5", "Closed-market realized P/L must remain in historical summaries.")
  assert.equal(snapshot.positions.length, 0, "A fully closed market must not be shown as an active position.")
  assert.equal(snapshot.executions.length, 2, "Closing a position must never delete its execution history.")
})

it("marks accounting unavailable instead of treating unknown commissions as zero", async () => {
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "1",
      side: "BUY",
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 1,
      commissionStatus: "UNKNOWN",
    }),
  ])
  const logs = []
  const snapshot = await createLedgerQueries({
    executionRepository: repository,
    logger: {
      info: (entry) => logs.push(entry),
      warn: (entry) => logs.push(entry),
      error: (entry) => logs.push(entry),
    },
  }).getSnapshot({
    accounts: [account],
  })

  assert.ok(logs.some((entry) => entry.message === "Ledger market accounting projection is unavailable"),
    "Invalid commission accounting must be logged instead of silently converted into an unavailable summary.")
  assert.equal(snapshot.marketSummaries[0].executionCount, 1, "Execution counts must remain available even when fee facts make accounting unavailable.")
  assert.equal(snapshot.marketSummaries[0].accountingStatus, "unavailable", "Unknown broker commission data must make accounting explicitly unavailable.")
  assert.equal(snapshot.marketSummaries[0].remainingQuantity, undefined, "Unavailable accounting must not be represented as a numeric zero.")
  assert.equal(snapshot.positions.length, 0, "An unverified position must not be presented as a reliable active position.")
})

it("calculates unrealized P/L only when an authoritative current price is available", async () => {
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "1",
      side: "BUY",
      quantity: "2",
      quoteQuantity: "20",
      executedAt: 1,
    }),
  ])
  const snapshot = await createLedgerQueries({
    executionRepository: repository,
    currentPriceReader: async () => "12",
  }).getSnapshot({
    accounts: [account],
  })

  assert.equal(snapshot.positions[0].currentPrice, "12", "The position must show the authoritative current market price.")
  assert.equal(snapshot.positions[0].unrealizedProfitLoss, "4", "Unrealized P/L must use exact decimal market value less remaining cost basis.")
})

it("keeps current-price valuation unavailable when the price source has no value", async () => {
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "1",
      side: "BUY",
      quantity: "2",
      quoteQuantity: "20",
      executedAt: 1,
    }),
  ])
  const snapshot = await createLedgerQueries({
    executionRepository: repository,
    currentPriceReader: async () => null,
  }).getSnapshot({
    accounts: [account],
  })

  assert.equal(snapshot.positions[0].currentPrice, null, "Missing market price data must not be replaced with zero or a stale fabricated value.")
  assert.equal(snapshot.positions[0].unrealizedProfitLoss, null, "Unrealized P/L must remain unavailable without a current price.")
})


it("logs current-price valuation failures while preserving the position and unavailable valuation", async () => {
  const logs = []
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "1",
      side: "BUY",
      quantity: "2",
      quoteQuantity: "20",
      executedAt: 1,
    }),
  ])
  const snapshot = await createLedgerQueries({
    executionRepository: repository,
    currentPriceReader: async () => {
      throw Object.assign(new Error("price source unavailable"), { code: "PRICE_SOURCE_UNAVAILABLE" })
    },
    logger: {
      info: (entry) => logs.push(entry),
      warn: (entry) => logs.push(entry),
      error: (entry) => logs.push(entry),
    },
  }).getSnapshot({
    accounts: [account],
  })

  assert.equal(snapshot.positions[0].valuationStatus, "unavailable",
    "A failed price read must not remove the valid cost-basis position.")
  assert.ok(logs.some((entry) => entry.errorCode === "PRICE_SOURCE_UNAVAILABLE"),
    "The underlying price-source failure must be visible in Harvester logs.")
})

it("logs the exact persisted execution when Ledger accounting rejects an inventory shortfall", async () => {
  const logs = []
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "1",
      side: "BUY",
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 1,
    }),
    makeExecution({
      tradeId: "2",
      side: "SELL",
      quantity: "2",
      quoteQuantity: "20",
      executedAt: 2,
    }),
  ])
  const snapshot = await createLedgerQueries({
    executionRepository: repository,
    logger: {
      info: (entry) => logs.push(entry),
      warn: (entry) => logs.push(entry),
      error: (entry) => logs.push(entry),
    },
  }).getSnapshot({
    accounts: [account],
  })

  const failure = logs.find((entry) => entry.message === "Ledger market accounting projection is unavailable")
  assert.ok(failure, "An inventory shortfall must remain a visible failed accounting projection.")
  assert.deepEqual(failure.execution, {
    id: "binance:DOGEUSDT:2",
    tradeId: "2",
    side: "SELL",
    executedAt: 2,
  }, "The diagnostic must identify the exact persisted execution that caused the projection to fail.")
  assert.equal(failure.accountingFailure, "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
    "The diagnostic must classify the failed accounting invariant without exposing raw database data.")
  assert.equal(snapshot.marketSummaries[0].accountingStatus, "unavailable",
    "A rejected inventory shortfall must never be reported as a valid market position.")
})
