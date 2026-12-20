import assert from "node:assert/strict"
import { it } from "node:test"
import {
  createLedgerQueries,
  describeLedgerQueryErrorChain,
  pruneLedgerFailureLogState,
} from "./ledger-queries.js"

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

const otherMarket = {
  id: "binance:ADAUSDT",
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset: {
    id: "asset:ADA",
    code: "ADA",
  },
  quoteAsset: market.quoteAsset,
}

function makeExecution({
  tradeId,
  side,
  quantity,
  quoteQuantity,
  executedAt,
  commissionStatus = "COMPLETE",
  executionMarket = market,
} = {}) {
  return {
    id: ["execution-", tradeId].join(""),
    environment: account.environment,
    providerType: account.providerIdentity.providerType,
    providerInstanceId: account.providerIdentity.providerInstanceId,
    accountId: account.providerIdentity.accountId,
    marketId: executionMarket.id,
    market: executionMarket,
    tradeId,
    brokerOrderId: ["order-", tradeId].join(""),
    clientOrderId: ["client-", tradeId].join(""),
    side,
    price: {
      amount: "10",
      asset: executionMarket.quoteAsset,
    },
    quantity: {
      amount: quantity,
      asset: executionMarket.baseAsset,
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

function createLedgerFailureTestLogger(logEntries) {
  return {
    error(entry) {
      logEntries.push({
        level: "error",
        ...entry,
      })
    },
    info(entry) {
      logEntries.push({
        level: "info",
        ...entry,
      })
    },
    warn(entry) {
      logEntries.push({
        level: "warn",
        ...entry,
      })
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

it("keeps one malformed market unavailable without blocking valid markets in the same account snapshot", async () => {
  const repository = createExecutionRepository([
    makeExecution({
      tradeId: "invalid",
      side: "BUY",
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 1,
      commissionStatus: "INVALID",
    }),
    makeExecution({
      tradeId: "valid",
      side: "BUY",
      quantity: "2",
      quoteQuantity: "20",
      executedAt: 2,
      executionMarket: otherMarket,
    }),
  ])

  const snapshot = await createLedgerQueries({
    executionRepository: repository,
  }).getSnapshot({
    accounts: [account],
  })

  const invalidSummary = snapshot.marketSummaries.find((summary) => summary.symbol === "DOGEUSDT")
  const validSummary = snapshot.marketSummaries.find((summary) => summary.symbol === "ADAUSDT")
  assert.equal(invalidSummary.accountingStatus, "unavailable", "Malformed DOGE execution facts must remain unavailable.")
  assert.equal(validSummary.accountingStatus, "available", "A malformed DOGE record must not prevent independent ADA accounting.")
  assert.equal(validSummary.remainingQuantity, "2", "The valid market must retain its exact independently reconstructed inventory.")
  assert.deepEqual(snapshot.positions.map((position) => position.symbol), ["ADAUSDT"], "Only the independently verified market may appear as an active position.")
})

it("rate-limits repeated market accounting failures and emits a recovery signal", async () => {
  const records = [
    makeExecution({
      tradeId: "invalid",
      side: "BUY",
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 1,
      commissionStatus: "INVALID",
    }),
  ]
  const logEntries = []
  let currentTime = 1_000
  const repository = createExecutionRepository(records)
  const queries = createLedgerQueries({
    executionRepository: repository,
    logger: createLedgerFailureTestLogger(logEntries),
    now: () => currentTime,
  })

  const firstSnapshot = await queries.getSnapshot({ accounts: [account] })
  const secondSnapshot = await queries.getSnapshot({ accounts: [account] })
  assert.equal(firstSnapshot.marketSummaries[0].accountingStatus, "unavailable")
  assert.equal(secondSnapshot.marketSummaries[0].accountingStatus, "unavailable")
  assert.equal(logEntries.filter((entry) => entry.level === "error").length, 1, "Repeated reads must retain the unavailable result without repeating identical error logs.")

  currentTime += 60_001
  await queries.getSnapshot({ accounts: [account] })
  const errorEntries = logEntries.filter((entry) => entry.level === "error")
  assert.equal(errorEntries.length, 2, "A continuing failure must be reported again after the rate-limit window.")
  assert.equal(errorEntries[1].suppressedCount, 1, "The next report must disclose how many identical failures were suppressed.")

  records[0] = makeExecution({
    tradeId: "valid",
    side: "BUY",
    quantity: "1",
    quoteQuantity: "10",
    executedAt: 2,
  })
  const recoveredSnapshot = await queries.getSnapshot({ accounts: [account] })
  assert.equal(recoveredSnapshot.marketSummaries[0].accountingStatus, "available")
  const recoveryEntry = logEntries.find((entry) => entry.message === "Ledger market accounting projection recovered")
  assert.equal(recoveryEntry.previousErrorCode, "LEDGER_QUERY_FAILED")
  assert.equal(recoveryEntry.marketId, market.id, "Recovery must be scoped to the affected market.")
})


it("walks bounded Ledger error causes and aggregate causes without looping", () => {
  const root = Object.assign(new Error("root"), { name: "RootError" })
  const nested = Object.assign(new Error("nested"), { name: "NestedError" })
  const leaf = Object.assign(new Error("leaf"), { name: "LeafError" })
  const aggregate = Object.assign(new AggregateError([leaf, null], "aggregate"), {
    name: "AggregateError",
  })
  root.cause = nested
  nested.errors = [aggregate]
  aggregate.cause = root

  const chain = describeLedgerQueryErrorChain(root)
  assert.equal(chain.length, 8, "Cause traversal must remain bounded even when provider causes contain cycles.")
  assert.deepEqual(chain.slice(0, 4).map((entry) => entry.name), [
    "RootError",
    "NestedError",
    "AggregateError",
    "RootError",
  ], "Cause links must be traversed before aggregate children.")
  assert.equal(chain.some((entry) => entry.name === "LeafError"), true,
    "AggregateError children must also be retained in traversal order.")
})

it("bounds retained Ledger failure log state", () => {
  const failureLogState = new Map()
  for (let index = 0; index < 1_001; index += 1) {
    failureLogState.set(`failure-${index}`, {})
  }

  pruneLedgerFailureLogState(failureLogState)

  assert.equal(failureLogState.size, 1_000, "Failure state must remain bounded.")
  assert.equal(failureLogState.has("failure-0"), false, "The oldest state must be evicted first.")
  assert.equal(failureLogState.has("failure-1000"), true, "The newest state must be retained.")
})

it("continues reading full Ledger execution pages before projecting a market", async () => {
  const firstPage = []
  for (let index = 0; index < 10_000; index += 1) {
    firstPage.push(makeExecution({
      tradeId: String(index + 1),
      side: "BUY",
      quantity: "1",
      quoteQuantity: "10",
      executedAt: index + 1,
      commissionStatus: index === 0 ? "INVALID" : "COMPLETE",
    }))
  }
  const secondPage = [
    makeExecution({
      tradeId: "10001",
      side: "BUY",
      quantity: "1",
      quoteQuantity: "10",
      executedAt: 10_001,
    }),
  ]
  const pageOffsets = []
  const repository = {
    async listExecutions({ limit, offset }) {
      if (limit === 10_000) {
        pageOffsets.push(offset)
        return offset === 0 ? firstPage : secondPage
      }
      return firstPage.slice(0, limit)
    },
    async getSyncStatus() {
      return null
    },
  }

  const snapshot = await createLedgerQueries({
    executionRepository: repository,
  }).getSnapshot({ accounts: [account] })

  assert.deepEqual(pageOffsets, [0, 10_000], "The full history reader must continue at the exact next page boundary.")
  assert.equal(snapshot.marketSummaries[0].accountingStatus, "unavailable",
    "An invalid execution in the complete history must keep its market unavailable.")
})

it("keeps malformed market metadata unavailable without losing its market identity", async () => {
  const record = makeExecution({
    tradeId: "missing-market",
    side: "BUY",
    quantity: "1",
    quoteQuantity: "10",
    executedAt: 1,
  })
  record.market = null
  const snapshot = await createLedgerQueries({
    executionRepository: createExecutionRepository([record]),
  }).getSnapshot({ accounts: [account] })

  assert.equal(snapshot.marketSummaries[0].accountingStatus, "unavailable")
  assert.equal(snapshot.marketSummaries[0].marketId, market.id)
  assert.equal(snapshot.marketSummaries[0].symbol, null,
    "A missing symbol must remain missing rather than being fabricated.")
})

it("rejects invalid Ledger query configuration before reading executions", async () => {
  const repository = createExecutionRepository([])
  assert.throws(
    () => createLedgerQueries({
      executionRepository: repository,
      now: 1,
    }),
    /Ledger query clock must be a function/,
  )
  const queries = createLedgerQueries({ executionRepository: repository })
  await assert.rejects(
    queries.getSnapshot({ accounts: null }),
    /Ledger snapshot requires configured account scopes/,
  )
  await assert.rejects(
    queries.getSnapshot({
      accounts: [account],
      historyLimit: 0,
    }),
    /Ledger history limit must be between 1 and 500/,
  )
  await assert.rejects(
    queries.getSnapshot({
      accounts: [account],
      historyLimit: 501,
    }),
    /Ledger history limit must be between 1 and 500/,
  )
})

it("keeps Ledger projections available when failure and recovery diagnostics throw", async () => {
  const failureRecord = makeExecution({
    tradeId: "invalid",
    side: "BUY",
    quantity: "1",
    quoteQuantity: "10",
    executedAt: 1,
    commissionStatus: "INVALID",
  })
  const records = [failureRecord]
  const repository = createExecutionRepository(records)
  const failureQueries = createLedgerQueries({
    executionRepository: repository,
    logger: {
      error() {
        throw new Error("private logger failure")
      },
      info() {},
      warn() {},
    },
  })
  const unavailable = await failureQueries.getSnapshot({ accounts: [account] })
  assert.equal(unavailable.marketSummaries[0].accountingStatus, "unavailable",
    "A failing diagnostic logger must not replace the actual unavailable accounting result.")

  const recoveryQueries = createLedgerQueries({
    executionRepository: repository,
    logger: {
      error() {},
      info() {
        throw new Error("private recovery logger failure")
      },
      warn() {},
    },
  })
  const failed = await recoveryQueries.getSnapshot({ accounts: [account] })
  assert.equal(failed.marketSummaries[0].accountingStatus, "unavailable")
  records[0] = makeExecution({
    tradeId: "valid",
    side: "BUY",
    quantity: "1",
    quoteQuantity: "10",
    executedAt: 2,
  })
  const recovered = await recoveryQueries.getSnapshot({ accounts: [account] })
  assert.equal(recovered.marketSummaries[0].accountingStatus, "available",
    "A failing recovery logger must not make a valid projection unavailable.")
})


function createCompactPositionRecord() {
  return {
    marketId: market.id,
    market,
    summary: {
      marketId: market.id,
      totalBoughtQuantity: "2",
      totalBoughtValue: "20",
      totalSoldQuantity: "1",
      totalSoldValue: "12",
      remainingQuantity: "1",
      remainingCostBasis: "10",
      realizedProfitLoss: "2",
      averageBuyPrice: "10",
      averageSellPrice: "12",
      averageEntryPrice: "10",
      hasActivePosition: true,
      feesByAsset: [{
        assetId: "asset:USDT",
        assetCode: "USDT",
        amount: "0.1",
        quoteValueAmount: "0.1",
        valuationStatus: "complete",
      }],
    },
    projectionVersion: 1,
    lastOrderId: "10",
    lastTradeId: "100",
    lastExecutedAt: 100,
    coverage: {
      status: "available_history_only",
      complete: false,
      retentionVerified: false,
    },
  }
}

function createCompactPendingOrder() {
  return {
    id: "pending-order-10",
    market,
    symbol: market.symbol,
    brokerOrderId: "10",
    clientOrderId: "client-10",
    side: "BUY",
    status: "PARTIALLY_FILLED",
    price: "10",
    quantity: "2",
    executedQuantity: "1",
    remainingQuantity: "1",
  }
}

async function readCompactLedgerSnapshot() {
  return createLedgerQueries({
    executionRepository: {
      async listExecutions() {
        throw new Error("Compact Ledger queries must not read individual executions.")
      },
      async getSyncStatus() {
        return {
          status: "completed",
          runId: "run-compact",
        }
      },
    },
    positionRepository: {
      async listPositions() {
        return [createCompactPositionRecord()]
      },
    },
    orderRepository: {
      async listPendingOrders() {
        return [createCompactPendingOrder()]
      },
    },
  }).getSnapshot({
    accounts: [account],
  })
}

it("reads compact positions and unresolved orders without reading or retaining individual executions", async () => {
  const snapshot = await readCompactLedgerSnapshot()
  assert.equal(snapshot.executionHistoryAvailable, false)
  assert.deepEqual(snapshot.executions, [])
  assert.equal(snapshot.marketSummaries.length, 1)
  assert.equal(snapshot.marketSummaries[0].feesByAsset[0].amount, "0.1")
  assert.equal(snapshot.positions.length, 1)
  assert.equal(snapshot.positions[0].remainingQuantity, "1")
  assert.equal(snapshot.pendingOrders.length, 1)
  assert.equal(snapshot.pendingOrders[0].reconciliationState, "pending")
})
