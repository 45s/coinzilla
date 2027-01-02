import assert from "node:assert/strict"
import test from "node:test"
import { subscribeLiveLedgerExecutions } from "./subscribe-live-ledger-executions.js"

const account = {
  environment: "testnet",
  providerIdentity: {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  },
  broker: {
    getExchangeMarkets: async () => ({
      ok: true,
      data: [],
    }),
  },
}

const event = {
  name: "execution.fill_applied",
  data: {
    environment: "testnet",
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
    symbol: "DOGEUSDT",
    tradeId: "100",
    brokerOrderId: "200",
    fillId: "binance-primary:binance:DOGEUSDT:100",
  },
}

function createLogger() {
  const records = {
    info: [],
    warn: [],
    error: [],
  }
  return {
    records,
    logger: Object.fromEntries(Object.keys(records).map((level) => [
      level,
      (record) => records[level].push(record),
    ])),
  }
}

function createEventBus() {
  let handler
  let unsubscribed = false
  return {
    eventBus: {
      subscribe({ handler: nextHandler }) {
        handler = nextHandler
        return {
          ok: true,
          subscription: {
            unsubscribe() {
              unsubscribed = true
            },
          },
        }
      },
      async flush() {},
    },
    async deliver(nextEvent = event) {
      return handler(nextEvent)
    },
    isUnsubscribed() {
      return unsubscribed
    },
  }
}

test("routes live fill events through the canonical broker-history synchronizer without writing individual fills", async () => {
  const calls = []
  const captured = createLogger()
  const bus = createEventBus()
  const { unsubscribe } = subscribeLiveLedgerExecutions({
    eventBus: bus.eventBus,
    accounts: [account],
    synchronization: {
      start(input) {
        calls.push(input)
        return {
          status: "started",
          runId: "sync-1",
        }
      },
    },
    logger: captured.logger,
  })

  await bus.deliver()

  assert.deepEqual(calls, [account])
  assert.equal(captured.records.info[0].synchronizationStatus, "started")
  assert.equal(captured.records.info[0].tradeId, "100")
  await unsubscribe()
  assert.equal(bus.isUnsubscribed(), true)
})

test("routes live fills by account identity without market fields and rejects unknown accounts", async () => {
  const calls = []
  const captured = createLogger()
  const bus = createEventBus()
  const { unsubscribe } = subscribeLiveLedgerExecutions({
    eventBus: bus.eventBus,
    accounts: [account],
    synchronization: {
      start(input) {
        calls.push(input)
        return { status: "started" }
      },
    },
    logger: captured.logger,
  })

  await bus.deliver({
    ...event,
    data: {
      ...event.data,
      symbol: undefined,
    },
  })
  await bus.deliver({
    ...event,
    data: {
      ...event.data,
      accountId: "unknown-account",
    },
  })

  assert.equal(calls.length, 1)
  assert.equal(captured.records.warn.length, 1)
  await unsubscribe()
})

test("waits for an in-flight synchronization trigger before unsubscribing", async () => {
  let resolveStart
  const bus = createEventBus()
  const { unsubscribe } = subscribeLiveLedgerExecutions({
    eventBus: bus.eventBus,
    accounts: [account],
    synchronization: {
      start() {
        return new Promise((resolve) => {
          resolveStart = resolve
        })
      },
    },
  })

  await bus.deliver()
  const closing = unsubscribe()
  resolveStart({ status: "started" })
  await closing
  assert.equal(bus.isUnsubscribed(), true)
})

test("logs a failed synchronization safely and tolerates a throwing logger", async () => {
  const bus = createEventBus()
  const { unsubscribe } = subscribeLiveLedgerExecutions({
    eventBus: bus.eventBus,
    accounts: [account],
    synchronization: {
      async start() {
        throw new Error("private broker failure")
      },
    },
    logger: {
      error() {
        throw new Error("logger unavailable")
      },
    },
  })

  await bus.deliver()
  await unsubscribe()
  assert.equal(bus.isUnsubscribed(), true)
})

test("does not route an ambiguous account match or an incomplete fill event", async () => {
  const calls = []
  const bus = createEventBus()
  const duplicateAccount = {
    ...account,
    environment: "live",
  }
  const captured = createLogger()
  const { unsubscribe } = subscribeLiveLedgerExecutions({
    eventBus: bus.eventBus,
    accounts: [account, duplicateAccount],
    synchronization: {
      start(input) {
        calls.push(input)
        return { status: "started" }
      },
    },
    logger: captured.logger,
  })

  await bus.deliver({
    ...event,
    data: {
      ...event.data,
      environment: undefined,
    },
  })
  await bus.deliver({
    ...event,
    data: {
      ...event.data,
      tradeId: undefined,
    },
  })

  assert.equal(calls.length, 0)
  assert.equal(captured.records.warn.length, 2)
  await unsubscribe()
})

test("includes a credential-redacted error message when live-fill history synchronization cannot start", async () => {
  const bus = createEventBus()
  const captured = createLogger()
  const { unsubscribe } = subscribeLiveLedgerExecutions({
    eventBus: bus.eventBus,
    accounts: [account],
    synchronization: {
      async start() {
        throw new TypeError(
          "Broker history reader is missing getCanonicalOrder; apiKey=super-secret-value",
          { cause: new Error("Underlying broker adapter failure; token=another-secret-value") },
        )
      },
    },
    logger: captured.logger,
  })

  await bus.deliver()
  await unsubscribe()

  assert.equal(captured.records.error[0].errorName, "TypeError")
  assert.equal(captured.records.error[0].errorMessage,
    "Broker history reader is missing getCanonicalOrder; apiKey=[REDACTED]",
    "Live-fill synchronization failures must retain actionable, credential-redacted messages.")
  assert.equal(captured.records.error[0].errorCauseMessage,
    "Underlying broker adapter failure; token=[REDACTED]",
    "Live-fill synchronization failures must retain credential-redacted cause details.")
})

test("rejects an EventBus subscription without a usable unsubscribe handle", () => {
  assert.throws(() => subscribeLiveLedgerExecutions({
    eventBus: {
      subscribe: () => ({
        ok: true,
        subscription: {},
      }),
    },
    accounts: [account],
    synchronization: {
      start: async () => ({ status: "started" }),
    },
  }), /subscription could not be created/)
})
