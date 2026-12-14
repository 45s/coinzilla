import assert from "node:assert/strict"
import { it } from "node:test"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { subscribeLiveLedgerExecutions } from "./subscribe-live-ledger-executions.js"

function createMarketFixture() {
  const baseAsset = new Asset({
    id: "asset:DOGE",
    code: "DOGE",
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset,
    quoteAsset,
  })
  return {
    baseAsset,
    quoteAsset,
    market,
  }
}

function createReferenceFill({ market, baseAsset, quoteAsset, providerIdentity } = {}) {
  return new Fill({
    tradeId: "trade-456",
    brokerOrderId: "order-789",
    ...providerIdentity,
    market,
    side: "BUY",
    price: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "2",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "20",
      asset: quoteAsset,
    }),
    executedAt: 1765668000000,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function createLiveFillFixture() {
  const { baseAsset, quoteAsset, market } = createMarketFixture()
  const providerIdentity = {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  }
  const account = {
    environment: "testnet",
    providerIdentity,
    symbols: ["DOGEUSDT"],
    getMarketMetadata: () => ({ market }),
  }
  const referenceFill = createReferenceFill({
    market,
    baseAsset,
    quoteAsset,
    providerIdentity,
  })
  return {
    account,
    event: {
      data: {
        fillId: referenceFill.id,
        ...providerIdentity,
        symbol: "DOGEUSDT",
        tradeId: "trade-456",
        brokerOrderId: "order-789",
        side: "BUY",
        price: "10",
        quantity: "2",
        quoteQuantity: "20",
        executedAt: 1765668000000,
        commissions: [],
        commissionStatus: "COMPLETE",
      },
    },
  }
}

function createSubscription({ accounts, executionRepository, logger } = {}) {
  let handler
  const eventBus = {
    subscribe({ handler: nextHandler }) {
      handler = nextHandler
      return {
        ok: true,
        subscription: {
          unsubscribe() {},
        },
      }
    },
    async flush() {},
  }
  const subscription = subscribeLiveLedgerExecutions({
    eventBus,
    accounts,
    executionRepository,
    logger,
  })
  return {
    deliver: (event) => handler(event),
    subscription,
  }
}

function createLogger() {
  const records = {
    info: [],
    warn: [],
    error: [],
  }
  return {
    records,
    logger: {
      info: (record) => records.info.push(record),
      warn: (record) => records.warn.push(record),
      error: (record) => records.error.push(record),
    },
  }
}

it("records successful idempotent Ledger upserts without a failure code", async () => {
  const { account, event } = createLiveFillFixture()
  const captured = createLogger()
  let upsertedFill
  const { deliver } = createSubscription({
    accounts: [account],
    executionRepository: {
      async upsertExecution({ fill, environment }) {
        upsertedFill = {
          fill,
          environment,
        }
        return { inserted: false }
      },
    },
    logger: captured.logger,
  })

  await deliver(event)

  const [record] = captured.records.info
  assert.equal(upsertedFill.fill.id, event.data.fillId, "The canonical fill identity must reach the existing execution repository")
  assert.equal(upsertedFill.environment, "testnet", "The original account environment must scope persistence")
  assert.equal(record.persistenceStatus, "succeeded", "A resolved idempotent upsert is a successful persistence outcome")
  assert.equal(record.persistenceStage, "UPSERT_EXECUTION", "The success record must identify the persistence stage")
  assert.equal(record.inserted, false, "An already-existing execution remains a successful idempotent upsert")
  assert.equal("errorCode" in record, false, "Successful persistence must never carry a failure code")
  assert.deepEqual(record.operationIdentity, {
    fillId: event.data.fillId,
    tradeId: event.data.tradeId,
    brokerOrderId: event.data.brokerOrderId,
  }, "The success record must retain the exact fill operation identity")
})

it("records an execution upsert failure with its native error code and operation identity", async () => {
  const { account, event } = createLiveFillFixture()
  const captured = createLogger()
  const error = Object.assign(new Error("database unavailable"), {
    code: "MONGO_UNAVAILABLE",
  })
  const { deliver } = createSubscription({
    accounts: [account],
    executionRepository: {
      async upsertExecution() {
        throw error
      },
    },
    logger: captured.logger,
  })

  await deliver(event)

  const [record] = captured.records.error
  assert.equal(record.persistenceStatus, "failed", "A rejected execution upsert must be a failed persistence outcome")
  assert.equal(record.persistenceStage, "UPSERT_EXECUTION", "The failure record must identify the execution-upsert stage")
  assert.equal(record.errorCode, "MONGO_UNAVAILABLE", "The original persistence error code must be preserved")
  assert.equal(record.errorName, "Error", "The original persistence error name must be preserved")
  assert.deepEqual(record.operationIdentity, {
    fillId: event.data.fillId,
    tradeId: event.data.tradeId,
    brokerOrderId: event.data.brokerOrderId,
  }, "The failure record must retain the exact fill operation identity")
})

it("uses the stable persistence failure code only when an execution upsert throws without a native code", async () => {
  const { account, event } = createLiveFillFixture()
  const captured = createLogger()
  const { deliver } = createSubscription({
    accounts: [account],
    executionRepository: {
      async upsertExecution() {
        throw new Error("database unavailable")
      },
    },
    logger: captured.logger,
  })

  await deliver(event)

  const [record] = captured.records.error
  assert.equal(record.persistenceStatus, "failed", "A rejected execution upsert must be structurally failed")
  assert.equal(record.errorCode, "LEDGER_LIVE_FILL_PERSISTENCE_FAILED", "The fallback code must identify an upsert failure with no native code")
})

it("reports an inactive provider account as not-persisted rather than as a persistence failure", async () => {
  const { event } = createLiveFillFixture()
  const captured = createLogger()
  let upsertCalled = false
  const { deliver } = createSubscription({
    accounts: [],
    executionRepository: {
      async upsertExecution() {
        upsertCalled = true
        return { inserted: true }
      },
    },
    logger: captured.logger,
  })

  await deliver(event)

  const [record] = captured.records.warn
  assert.equal(upsertCalled, false, "An inactive account must not reach the execution repository")
  assert.equal(record.persistenceStatus, "not-persisted", "An unresolved account is not a failed database write")
  assert.equal(record.persistenceStage, "RESOLVE_ACCOUNT", "The non-persistence reason must identify account resolution")
  assert.equal("errorCode" in record, false, "An inactive account must not carry a persistence failure code")
})

it("reports canonical-fill validation as not-persisted and never attempts the upsert", async () => {
  const { account, event } = createLiveFillFixture()
  event.data.fillId = "conflicting-fill-id"
  const captured = createLogger()
  let upsertCalled = false
  const { deliver } = createSubscription({
    accounts: [account],
    executionRepository: {
      async upsertExecution() {
        upsertCalled = true
        return { inserted: true }
      },
    },
    logger: captured.logger,
  })

  await deliver(event)

  const [record] = captured.records.error
  assert.equal(upsertCalled, false, "Invalid canonical fill identity must be rejected before persistence")
  assert.equal(record.persistenceStatus, "not-persisted", "A canonicalization failure must not claim a database write failed")
  assert.equal(record.persistenceStage, "CANONICALIZE_FILL", "The failure must identify canonical-fill validation")
  assert.equal("errorCode" in record, false, "A pre-persistence validation failure must not use the database failure code")
})

it("retries one definitely-unsent MongoDB transport failure and persists the same immutable fill", async () => {
  const { account, event } = createLiveFillFixture()
  const captured = createLogger()
  const notSentTransportError = Object.assign(
    new Error("MongoDB transport is not connected"),
    { outcomeUnknown: false },
  )
  const providerError = Object.assign(
    new Error("Database provider failed during create", { cause: notSentTransportError }),
    { code: "DB_PROVIDER_OPERATION_FAILED" },
  )
  const attempts = []
  const { deliver } = createSubscription({
    accounts: [account],
    executionRepository: {
      async upsertExecution(input) {
        attempts.push(input.fill.id)
        if (attempts.length === 1) {
          throw providerError
        }
        return { inserted: true }
      },
    },
    logger: captured.logger,
  })

  await deliver(event)

  assert.equal(attempts.length, 2, "A definitely-unsent transport failure must receive exactly one bounded retry.")
  assert.equal(attempts[0], event.data.fillId, "The first attempt must use the broker-confirmed execution identity.")
  assert.equal(attempts[1], event.data.fillId, "The retry must reuse the exact same immutable execution identity.")
  assert.equal(captured.records.warn[0].persistenceStatus, "retrying", "The retry attempt must be observable.")
  assert.equal(captured.records.info[0].persistenceStatus, "succeeded", "The recovered upsert must be reported as persisted.")
})

it("never retries a MongoDB write with an unknown outcome", async () => {
  const { account, event } = createLiveFillFixture()
  const captured = createLogger()
  const ambiguousTransportError = Object.assign(
    new Error("MongoDB connection closed before command completed"),
    { outcomeUnknown: true },
  )
  const providerError = Object.assign(
    new Error("Database operation outcome is unknown", { cause: ambiguousTransportError }),
    { code: "DB_OPERATION_OUTCOME_UNKNOWN" },
  )
  let attempts = 0
  const { deliver } = createSubscription({
    accounts: [account],
    executionRepository: {
      async upsertExecution() {
        attempts += 1
        throw providerError
      },
    },
    logger: captured.logger,
  })

  await deliver(event)

  assert.equal(attempts, 1, "An ambiguous write must never be replayed by the Ledger subscriber.")
  assert.equal(captured.records.error[0].persistenceStatus, "failed", "The ambiguous outcome must remain explicitly failed/unknown.")
  assert.equal(captured.records.error[0].errorCode, "DB_OPERATION_OUTCOME_UNKNOWN", "The stable ambiguous-outcome code must be preserved.")
})
