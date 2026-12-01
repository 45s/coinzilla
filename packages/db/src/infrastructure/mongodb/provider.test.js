import assert from "node:assert/strict"
import test from "node:test"

import {
  createDatabase,
  DatabaseConflictError,
  DatabaseOperationOutcomeUnknownError,
  DatabaseProviderError,
  DatabaseTransactionOutcomeUnknownError,
  DatabaseTransactionUnsupportedError,
} from "../../index.js"
import { createMongoProvider } from "./provider.js"
import { runDatabaseProviderConformanceTests } from "../../../test-support/provider-conformance.js"

function createProviderTransport({ options, calls, sequenceCalls, transports, commandHandler }) {
  const transport = {
    options,
    connected: false,
    closed: false,
    get state() {
      return this.closed ? "closed" : "connected"
    },
    async connect() {
      this.connected = true
      this.closed = false
    },
    async command(input) {
      if (this.closed) {
        const error = new Error("MongoDB transport is not connected")
        error.outcomeUnknown = false
        throw error
      }
      calls.push(input.body)
      sequenceCalls.push(input.sequences ?? [])
      return commandHandler
        ? commandHandler({
            ...input.body,
            body: input.body,
            sequences: input.sequences ?? [],
            callCount: calls.length,
            transport: this,
          })
        : { ok: 1,
n: 1 }
    },
    async close() {
      this.closed = true
    },
  }
  transports.push(transport)
  return transport
}

function createProviderHarness({
  topology = "standalone",
  transactionSupported = false,
  sessionsSupported = transactionSupported,
  uri = "mongodb://localhost:27017/app",
  commandHandler,
  handshake = async () => ({
    topology,
    transactionSupported,
    sessionsSupported,
    primary: null,
  }),
} = {}) {
  const calls = []
  const sequenceCalls = []
  const transports = []
  let randomValue = 0
  const provider = createMongoProvider({
    uri,
    transportFactory: (options) => createProviderTransport({
      options,
      calls,
      sequenceCalls,
      transports,
      commandHandler,
    }),
    handshake,
    randomBytes: (length) => Buffer.alloc(length, ++randomValue),
  })
  return { provider,
calls,
sequenceCalls,
transports }
}

function createPrimaryDiscoveryTransport({ options, attempts }) {
  const transport = {
    options,
    closed: false,
    async connect() {},
    async command() {
      return { ok: 1 }
    },
    async close() {
      this.closed = true
    },
  }
  attempts.push(transport)
  return transport
}

function createPrimaryDiscoveryHarness({
  primaryResponses,
  host = "seed",
  port = 27017,
  directConnection = false,
}) {
  const attempts = []
  let responseIndex = 0
  const provider = createMongoProvider({
    host,
    port,
    directConnection,
    transportFactory: (options) => createPrimaryDiscoveryTransport({
      options,
      attempts,
    }),
    handshake: async () => {
      const index = Math.min(responseIndex, primaryResponses.length - 1)
      responseIndex += 1
      return primaryResponses[index]
    },
  })
  return {
    provider,
    attempts,
  }
}

function noOperation() {}

function assertMongoProviderOptionRejected({ options, expected }) {
  assert.throws(
    () => createMongoProvider({ host: "localhost",
...options }),
    expected,
  )
}

test("MongoDB provider validates connection and injected dependency options", () => {
  const invalidOptions = [
    { options: { host: "" },
expected: /host/ },
    { options: { port: 0 },
expected: /port/ },
    { options: { databaseName: "" },
expected: /databaseName/ },
    { options: { databaseName: "bad$name" },
expected: /unsupported character/ },
    { options: { databaseName: "x".repeat(64) },
expected: /63-byte/ },
    { options: { appName: 42 },
expected: /appName must be a well-formed string/ },
    { options: { username: "" },
expected: /username/ },
    { options: { username: "álîçé",
password: "secret" },
expected: /username/ },
    { options: { username: "alice" },
expected: /password/ },
    { options: { password: "secret" },
expected: /requires a username/ },
    {
      options: {
        authMechanism: "PLAIN",
      },
      expected: /requires a username/,
    },
    { options: { directConnection: "true" },
expected: /directConnection/ },
    { options: { uri: "mongodb+srv://cluster0.example.com/app",
directConnection: true },
expected: /directConnection.*SRV|SRV.*directConnection/i },
    { options: { replicaSet: "" },
expected: /replicaSet/ },
    { options: { username: "alice",
password: "secret",
authMechanism: "PLAIN" },
expected: /authMechanism/ },
    { options: { authSource: "bad$name" },
expected: /authSource/ },
    { options: { connectTimeoutMS: 0 },
expected: /connectTimeoutMS/ },
    { options: { socketTimeoutMS: Number.POSITIVE_INFINITY },
expected: /socketTimeoutMS/ },
    { options: { tls: [] },
expected: /TLS options/ },
    { options: { transportFactory: "not-a-function" },
expected: /transportFactory/ },
    { options: { handshake: "not-a-function" },
expected: /handshake/ },
    { options: { randomBytes: "not-a-function" },
expected: /randomBytes/ },
  ]
  for (const invalidOption of invalidOptions) {
    assertMongoProviderOptionRejected(invalidOption)
  }
})

test("MongoDB provider normalizes TLS enablement and disabled TLS options", () => {
  assert.doesNotThrow(() => createMongoProvider({
    host: "localhost",
    tls: true,
  }))
  assert.doesNotThrow(() => createMongoProvider({
    host: "localhost",
    tls: false,
  }))
  assert.doesNotThrow(() => createMongoProvider({
    host: "localhost",
    tls: { rejectUnauthorized: false },
  }))
})

test("MongoDB provider parses IPv6 and hostname primary redirects", async () => {
  const ipv6 = createPrimaryDiscoveryHarness({
    primaryResponses: [
      {
        topology: "replicaSet",
        primary: "[::1]:27018",
      },
      {
        topology: "replicaSet",
        primary: null,
      },
    ],
  })
  await ipv6.provider.connect()
  assert.equal(ipv6.attempts.length, 2)
  assert.equal(ipv6.attempts[0].closed, true)
  assert.equal(ipv6.attempts[1].options.host, "::1")
  assert.equal(ipv6.attempts[1].options.port, 27018)
  await ipv6.provider.close()

  const hostname = createPrimaryDiscoveryHarness({
    primaryResponses: [
      {
        topology: "replicaSet",
        primary: "primary.example",
      },
      {
        topology: "replicaSet",
        primary: null,
      },
    ],
  })
  await hostname.provider.connect()
  assert.equal(hostname.attempts[1].options.host, "primary.example")
  assert.equal(hostname.attempts[1].options.port, 27017)
  await hostname.provider.close()
})

test("MongoDB provider rejects malformed replica-set primary addresses", async () => {
  const invalidPrimaries = [
    {
      primary: 42,
      expected: /non-empty string/,
    },
    {
      primary: "[::1",
      expected: /IPv6 address is invalid/,
    },
    {
      primary: "[::1]:0",
      expected: /port is invalid/,
    },
    {
      primary: "localhost:65536",
      expected: /port is invalid/,
    },
    {
      primary: "localhost:abc",
      expected: /port is invalid/,
    },
    {
      primary: "seed:27017",
      expected: /current non-primary seed/,
    },
  ]
  for (const invalid of invalidPrimaries) {
    const harness = createPrimaryDiscoveryHarness({
      primaryResponses: [{
        topology: "replicaSet",
        primary: invalid.primary,
      }],
    })
    await assert.rejects(
      harness.provider.connect(),
      (error) => error instanceof DatabaseProviderError
        && invalid.expected.test(error.cause?.message ?? ""),
    )
  }
})

test("MongoDB provider rejects looping replica-set primary addresses", async () => {
  const redirectLoop = createPrimaryDiscoveryHarness({
    primaryResponses: [
      {
        topology: "replicaSet",
        primary: "one.example:27017",
      },
      {
        topology: "replicaSet",
        primary: "two.example:27017",
      },
      {
        topology: "replicaSet",
        primary: "three.example:27017",
      },
      {
        topology: "replicaSet",
        primary: "four.example:27017",
      },
    ],
  })
  await assert.rejects(
    redirectLoop.provider.connect(),
    (error) => error instanceof DatabaseProviderError
      && /exceeded the redirect limit/.test(error.cause?.message ?? ""),
  )
})


test("MongoDB provider coalesces connects and makes close idempotent", async () => {
  const harness = createProviderHarness()
  await Promise.all([
    harness.provider.connect(),
    harness.provider.connect(),
  ])
  assert.equal(harness.transports.length, 1)
  await harness.provider.connect()
  await Promise.all([
    harness.provider.close(),
    harness.provider.close(),
  ])
  assert.equal(harness.transports[0].closed, true)
  await assert.rejects(harness.provider.connect(), /closed/)
  await harness.provider.close()
})

test("MongoDB provider rejects invalid operation callbacks and unsupported operations", async () => {
  const harness = createProviderHarness({ transactionSupported: true })
  await assert.rejects(
    harness.provider.execute({
      operation: "create",
      input: {
        collection: "people",
        record: { id: "before-connect" },
      },
    }),
    /must be connected/,
  )
  await harness.provider.connect()
  await assert.rejects(
    harness.provider.withTransaction(null),
    /transaction callback is required/,
  )
  await assert.rejects(
    harness.provider.withReadTransaction(null),
    /read transaction callback is required/,
  )
  await assert.rejects(
    harness.provider.execute({ operation: "unknown" }),
    /Unsupported MongoDB CRUD operation/,
  )
  await assert.rejects(
    harness.provider.withTransaction(() => harness.provider.withTransaction(noOperation)),
    DatabaseTransactionUnsupportedError,
  )
  await harness.provider.close()
})

const transactionDocument = {
  _id: "transaction-record",
  data: {
    __coinzilla_key_aWQ: "transaction-record",
    __coinzilla_key_bmFtZQ: "Ada",
  },
}

function createTransactionCrudCommandHandler(commands) {
  return async (body) => {
    commands.push(body)
    if (body.find || body.aggregate) {
      return {
        ok: 1,
        cursor: {
          id: 0,
          firstBatch: [transactionDocument],
        },
      }
    }
    return {
      ok: 1,
      n: 1,
      nModified: 1,
    }
  }
}

test("MongoDB transaction facade tracks every CRUD operation", async () => {
  const commands = []
  const harness = createProviderHarness({
    transactionSupported: true,
    commandHandler: createTransactionCrudCommandHandler(commands),
  })
  await harness.provider.connect()

  try {
    const result = await harness.provider.withTransaction(async (transaction) => {
      await transaction.create({
        collection: "people",
        record: {
          id: "transaction-record",
          name: "Ada",
        },
      })
      const one = await transaction.readOne({
        collection: "people",
        id: "transaction-record",
      })
      const many = await transaction.readMany({
        collection: "people",
      })
      await transaction.update({
        collection: "people",
        id: "transaction-record",
        changes: {
          name: "Ada Lovelace",
        },
      })
      await transaction.delete({
        collection: "people",
        id: "transaction-record",
      })
      return {
        one,
        many,
      }
    })

    assert.equal(result.one.id, "transaction-record")
    assert.deepEqual(result.many, [{
      id: "transaction-record",
      name: "Ada",
    }])
    assert.ok(commands.some((body) => body.insert))
    assert.ok(commands.some((body) => body.find))
    assert.ok(commands.some((body) => body.aggregate))
    assert.ok(commands.some((body) => body.update))
    assert.ok(commands.some((body) => body.delete))
  } finally {
    await harness.provider.close()
  }
})

test("MongoDB read transaction drains and preserves failed reads", async () => {
  const harness = createProviderHarness({
    commandHandler: async () => {
      throw new Error("read command failed")
    },
  })
  await harness.provider.connect()

  await assert.rejects(
    harness.provider.withReadTransaction((transaction) => transaction.readOne({
      collection: "people",
      id: "missing",
    })),
    (error) => error instanceof DatabaseProviderError
      && error.cause?.message === "read command failed",
  )
  await harness.provider.close()
})

test("MongoDB provider preserves callback failures when abort is rejected", async () => {
  let abortAttempts = 0
  const harness = createProviderHarness({
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.abortTransaction) {
        abortAttempts += 1
        return {
          ok: 0,
          code: 999,
          errmsg: "abort rejected",
        }
      }
      return { ok: 1 }
    },
  })
  await harness.provider.connect()
  const callbackError = new Error("transaction callback failed")

  await assert.rejects(
    harness.provider.withTransaction(async (transaction) => {
      await transaction.create({
        collection: "people",
        record: { id: "abort-rejected" },
      })
      throw callbackError
    }),
    (error) => error === callbackError,
  )
  assert.equal(abortAttempts, 1)
  await harness.provider.close()
})

test("MongoDB provider retries close after a transport cleanup failure", async () => {
  const harness = createProviderHarness()
  await harness.provider.connect()
  const [transport] = harness.transports
  const originalClose = transport.close.bind(transport)
  let closeAttempts = 0
  transport.close = async () => {
    closeAttempts += 1
    if (closeAttempts === 1) {
      throw new Error("first close failed")
    }
    return originalClose()
  }
  await assert.rejects(
    harness.provider.close(),
    (error) => error instanceof DatabaseProviderError
      && error.cause?.message === "first close failed",
  )
  await harness.provider.close()
  assert.equal(closeAttempts, 2)
})

test("MongoDB provider closes a transport after connection and handshake failure", async () => {
  const handshakeFailure = new Error("handshake failed")
  const closeFailure = new Error("cleanup failed")
  const provider = createMongoProvider({
    host: "localhost",
    transportFactory: () => ({
      async connect() {},
      async command() {
        return { ok: 1 }
      },
      async close() {
        throw closeFailure
      },
    }),
    handshake: async () => {
      throw handshakeFailure
    },
  })
  await assert.rejects(
    provider.connect(),
    (error) => error instanceof DatabaseProviderError
      && error.cause instanceof AggregateError
      && error.cause.errors.includes(handshakeFailure)
      && error.cause.errors.includes(closeFailure),
  )
  await provider.close()
})

test("MongoDB provider close waits for an in-progress connection", async () => {
  let releaseConnect
  const connectGate = new Promise((resolve) => {
    releaseConnect = resolve
  })
  let transport
  const provider = createMongoProvider({
    host: "localhost",
    transportFactory: () => {
      transport = {
        closed: false,
        async connect() {
          await connectGate
        },
        async command() {
          return { ok: 1 }
        },
        async close() {
          this.closed = true
        },
      }
      return transport
    },
    handshake: async () => ({
      topology: "standalone",
      transactionSupported: false,
    }),
  })
  const connecting = provider.connect()
  const closing = provider.close()
  releaseConnect()
  await Promise.all([connecting, closing])
  assert.equal(transport.closed, true)
  await assert.rejects(provider.connect(), /closed/)
})

test("MongoDB transaction command queue rejects commands after the first failure", async () => {
  const harness = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: (body) => body.insert
      ? {
          ok: 0,
          code: 123,
          errmsg: "first transaction command failed",
        }
      : { ok: 1 },
  })
  await harness.provider.connect()
  await assert.rejects(
    harness.provider.withTransaction(async (transaction) => {
      await Promise.all([
        transaction.create({
          collection: "people",
          record: { id: "one" },
        }),
        transaction.create({
          collection: "people",
          record: { id: "two" },
        }),
      ])
    }),
    (error) => error instanceof DatabaseProviderError
      && /first transaction command failed/.test(error.cause?.message ?? ""),
  )
  await harness.provider.close()
})

test("MongoDB provider is usable through createDatabase on standalone servers", async () => {
  const { provider, calls, transports } = createProviderHarness()
  const database = createDatabase({ provider })
  await database.connect()

  try {
    const record = { id: "person-1",
name: "Ada" }
    assert.deepEqual(
      await database.create({ collection: "people",
record }),
      record,
    )
    assert.match(calls[0].insert, /^coinzilla_/)
    await assert.rejects(
      database.transaction(() => "must not run"),
      (error) => error instanceof DatabaseTransactionUnsupportedError
        && error.code === "DB_TRANSACTION_UNSUPPORTED"
        && error.context?.topology === undefined,
    )
  } finally {
    await database.close()
  }

  assert.equal(transports[0].closed, true)
})


test("MongoDB standalone supports provider-neutral single-operation reads without sessions", async () => {
  const { provider, calls } = createProviderHarness({
    commandHandler: async (body) => {
      if (body.find === "coinzilla_cGVvcGxl") {
        return { ok: 1,
cursor: { id: 0,
firstBatch: [] } }
      }
      if (body.aggregate === "coinzilla_cGVvcGxl") {
        return { ok: 1,
cursor: { id: 0,
firstBatch: [] } }
      }
      return { ok: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    assert.equal(await database.readOne({
      collection: "people",
      id: "missing",
    }), null)
    assert.deepEqual(await database.readMany({
      collection: "people",
    }), [])
    assert.equal(calls.length, 2)
    assert.equal(calls.every((body) => body.lsid === undefined), true)
  } finally {
    await database.close()
  }
})

test("MongoDB read transaction boundary rejects mutations and multiple logical reads", async () => {
  const { provider } = createProviderHarness({
    commandHandler: async (body) => {
      if (body.find === "coinzilla_cGVvcGxl") {
        return { ok: 1,
cursor: { id: 0,
firstBatch: [] } }
      }
      return { ok: 1,
cursor: { id: 0,
firstBatch: [] } }
    },
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.withReadTransaction(async (transaction) => {
        await transaction.readOne({ collection: "people",
id: "one" })
        await transaction.readMany({ collection: "people" })
      }),
      /one provider-neutral read operation/,
    )
    await assert.rejects(
      provider.withReadTransaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "one" },
      })),
      /cannot execute mutations/,
    )
    await assert.rejects(
      provider.withReadTransaction((transaction) => transaction.update({
        collection: "people",
        id: "one",
        changes: { name: "Ada" },
      })),
      /cannot execute mutations/,
    )
    await assert.rejects(
      provider.withReadTransaction((transaction) => transaction.delete({
        collection: "people",
        id: "one",
      })),
      /cannot execute mutations/,
    )
  } finally {
    await provider.close()
  }
})

test("MongoDB provider uses one logical session across replica-set transaction commands", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    const result = await database.transaction(async (transaction) => {
      await transaction.create({
        collection: "people",
        record: { id: "transaction-1",
name: "Ada" },
      })
      return "committed"
    })

    assert.equal(result, "committed")
    const insert = calls.find((body) => body.insert === "coinzilla_cGVvcGxl")
    const commit = calls.find((body) => body.commitTransaction === 1)
    assert.ok(insert.lsid)
    assert.equal(insert.autocommit, false)
    assert.equal(insert.startTransaction, true)
    assert.equal(insert.txnNumber, 1n)
    assert.equal(insert.lsid.id.subtype, 4)
    assert.deepEqual(commit.lsid, insert.lsid)
    assert.equal(commit.txnNumber, insert.txnNumber)
    assert.equal(commit.autocommit, false)
    assert.deepEqual(commit.writeConcern, { w: "majority",
wtimeout: 10000 })
  } finally {
    await database.close()
  }
})

test("MongoDB sharded transactions forward the latest recovery token on commit", async () => {
  const recoveryTokens = [
    { shard: "shard-1",
generation: 1 },
    { shard: "shard-2",
generation: 2 },
  ]
  let insertCount = 0
  const { provider, calls } = createProviderHarness({
    topology: "sharded",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.insert) {
        insertCount += 1
        return { ok: 1,
n: 1,
recoveryToken: recoveryTokens[insertCount - 1] }
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await database.transaction(async (transaction) => {
      await transaction.create({
        collection: "people",
        record: { id: "sharded-1" },
      })
      await transaction.create({
        collection: "people",
        record: { id: "sharded-2" },
      })
    })
    const commit = calls.find((body) => body.commitTransaction === 1)
    assert.deepEqual(commit.recoveryToken, recoveryTokens[1])
    assert.deepEqual(commit.writeConcern, { w: "majority",
wtimeout: 10000 })
  } finally {
    await database.close()
  }
})

test("MongoDB sharded commit retries with the latest recovery token", async () => {
  const recoveryTokens = [
    { shard: "shard-1",
generation: 1 },
    { shard: "shard-2",
generation: 2 },
    { shard: "shard-3",
generation: 3 },
  ]
  let commitAttempts = 0
  const commitTokens = []
  const { provider } = createProviderHarness({
    topology: "sharded",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.insert) {return { ok: 1,
n: 1,
recoveryToken: recoveryTokens[0] }}
      if (body.commitTransaction === 1) {
        commitAttempts += 1
        commitTokens.push(body.recoveryToken)
        if (commitAttempts === 1) {
          return {
            ok: 1,
            writeConcernError: { code: 64,
errmsg: "write concern timed out" },
            recoveryToken: recoveryTokens[1],
          }
        }
        return { ok: 1,
recoveryToken: recoveryTokens[2] }
      }
      return { ok: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await database.transaction((transaction) => transaction.create({
      collection: "people",
      record: { id: "sharded-commit-retry" },
    }))
    assert.equal(commitTokens.length, 2)
    assert.deepEqual(commitTokens[0], recoveryTokens[0])
    assert.deepEqual(commitTokens[1], recoveryTokens[1])
  } finally {
    await database.close()
  }
})

test("MongoDB sharded transaction abort forwards the latest recovery token", async () => {
  const recoveryToken = { shard: "shard-1",
generation: 3 }
  const callbackError = new Error("abort requested")
  const { provider, calls } = createProviderHarness({
    topology: "sharded",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.insert) {return { ok: 1,
n: 1,
recoveryToken }}
      return { ok: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction(async (transaction) => {
        await transaction.create({
          collection: "people",
          record: { id: "sharded-abort" },
        })
        throw callbackError
      }),
      (error) => error === callbackError,
    )
    const abort = calls.find((body) => body.abortTransaction === 1)
    assert.deepEqual(abort.recoveryToken, recoveryToken)
  } finally {
    await database.close()
  }
})

test("MongoDB sharded transactions fail closed when a successful response omits recoveryToken", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "sharded",
    transactionSupported: true,
    commandHandler: async (body) => body.insert
      ? { ok: 1,
n: 1 }
      : { ok: 1 },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "missing-recovery-token" },
      })),
      (error) => {
        let current = error
        while (current) {
          if (current.message?.includes("recoveryToken")) {return true}
          current = current.cause
        }
        return false
      },
    )
    assert.equal(calls.some((body) => body.commitTransaction === 1), false)
  } finally {
    await database.close()
  }
})

test("MongoDB provider reports an ambiguous commit outcome instead of claiming rollback", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.commitTransaction === 1) {
        throw Object.assign(new Error("connection lost after commit was sent"), { outcomeUnknown: true })
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "ambiguous-1" },
      })),
      (error) => error instanceof DatabaseTransactionOutcomeUnknownError
        && error.code === "DB_TRANSACTION_OUTCOME_UNKNOWN",
    )
    assert.equal(calls.filter((body) => body.commitTransaction === 1).length, 3)
  } finally {
    await database.close()
  }
})

test("MongoDB does not report a definitely-unsent commit as outcome-unknown", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.commitTransaction === 1) {
        throw Object.assign(new Error("commit rejected before send"), {
          outcomeUnknown: false,
        })
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "unsent-commit" },
      })),
      (error) => error instanceof DatabaseProviderError
        && !(error instanceof DatabaseTransactionOutcomeUnknownError),
    )
    assert.equal(calls.filter((body) => body.commitTransaction === 1).length, 1)
  } finally {
    await database.close()
  }
})

test("MongoDB provider aborts failed transactions and preserves callback failures", async () => {
  const callbackError = new Error("business operation failed")
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.find === "coinzilla_cGVvcGxl") {
        return { ok: 1,
cursor: { id: 0,
firstBatch: [] } }
      }
      return { ok: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction(async (transaction) => {
        await transaction.readOne({ collection: "people",
id: "missing" })
        throw callbackError
      }),
      (error) => error === callbackError,
    )
    assert.equal(calls.some((body) => body.abortTransaction === 1), true)
    assert.equal(calls.some((body) => body.commitTransaction === 1), false)
  } finally {
    await database.close()
  }
})



test("MongoDB ignores abort errors and preserves the original callback failure", async () => {
  const callbackError = new Error("callback failed")
  const abortError = new Error("abort connection failed")
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.abortTransaction === 1) {throw abortError}
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction(async (transaction) => {
        await transaction.create({
          collection: "people",
          record: { id: "abort-error" },
        })
        throw callbackError
      }),
      (error) => error === callbackError,
    )
    assert.equal(calls.filter((body) => body.abortTransaction === 1).length, 1)
  } finally {
    await database.close()
  }
})

test("MongoDB sharded abort retries with the latest recovery token", async () => {
  const recoveryTokens = [
    { shard: "shard-1",
generation: 1 },
    { shard: "shard-2",
generation: 2 },
    { shard: "shard-3",
generation: 3 },
  ]
  const abortTokens = []
  const callbackError = new Error("callback failed")
  const { provider } = createProviderHarness({
    topology: "sharded",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.insert) {return { ok: 1,
n: 1,
recoveryToken: recoveryTokens[0] }}
      if (body.abortTransaction === 1) {
        abortTokens.push(body.recoveryToken)
        if (abortTokens.length === 1) {
          return {
            ok: 1,
            writeConcernError: { code: 64,
errmsg: "write concern timed out" },
            recoveryToken: recoveryTokens[1],
          }
        }
        return { ok: 1,
recoveryToken: recoveryTokens[2] }
      }
      return { ok: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction(async (transaction) => {
        await transaction.create({
          collection: "people",
          record: { id: "sharded-abort-retry" },
        })
        throw callbackError
      }),
      (error) => error === callbackError,
    )
    assert.equal(abortTokens.length, 2)
    assert.deepEqual(abortTokens[0], recoveryTokens[0])
    assert.deepEqual(abortTokens[1], recoveryTokens[1])
  } finally {
    await database.close()
  }
})

test("MongoDB retries a retryable abort once and preserves the callback failure", async () => {
  const callbackError = new Error("callback failed")
  let abortAttempts = 0
  const { provider } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.abortTransaction === 1) {
        abortAttempts += 1
        if (abortAttempts === 1) {
          throw Object.assign(new Error("abort reply lost"), { outcomeUnknown: true })
        }
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction(async (transaction) => {
        await transaction.create({
          collection: "people",
          record: { id: "abort-retry" },
        })
        throw callbackError
      }),
      (error) => error === callbackError,
    )
    assert.equal(abortAttempts, 2)
  } finally {
    await database.close()
  }
})

test("MongoDB provider waits for in-flight standalone CRUD before closing its socket", async () => {
  let releaseWrite
  let markWriteStarted
  const writeStarted = new Promise((resolve) => {
    markWriteStarted = resolve
  })
  const writeGate = new Promise((resolve) => {
    releaseWrite = resolve
  })
  const { provider, transports } = createProviderHarness({
    commandHandler: async (body) => {
      if (body.insert === "coinzilla_cGVvcGxl") {
        markWriteStarted()
        await writeGate
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  const creating = database.create({
    collection: "people",
    record: { id: "in-flight-crud" },
  })
  await writeStarted
  const closing = database.close()

  assert.equal(database.state, "closing")
  assert.equal(transports[0].closed, false)
  releaseWrite()
  await Promise.all([creating, closing])

  assert.equal(transports[0].closed, true)
  assert.equal(database.state, "closed")
})

test("MongoDB provider isolates concurrent transactions and drains them before close", async () => {
  let releaseWrite
  let markWriteStarted
  const writeStarted = new Promise((resolve) => {
    markWriteStarted = resolve
  })
  const writeGate = new Promise((resolve) => {
    releaseWrite = resolve
  })
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.insert === "coinzilla_cGVvcGxl") {
        markWriteStarted()
        await writeGate
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  const first = database.transaction((transaction) => transaction.create({
    collection: "people",
    record: { id: "concurrent-1" },
  }))
  await writeStarted
  const second = database.transaction((transaction) => transaction.create({
    collection: "people",
    record: { id: "concurrent-2" },
  }))
  const closing = database.close()

  assert.equal(database.state, "closing")
  assert.equal(transports[0].closed, false)
  releaseWrite()
  await Promise.all([first, second, closing])

  const inserts = calls.filter((body) => body.insert === "coinzilla_cGVvcGxl")
  assert.equal(inserts.length, 2)
  assert.notDeepEqual(inserts[0].lsid, inserts[1].lsid)
  assert.equal(transports[0].closed, true)
  assert.equal(database.state, "closed")
})


test("MongoDB directConnection rejects a replica-set secondary instead of silently redirecting", async () => {
  const transports = []
  const provider = createMongoProvider({
    uri: "mongodb://secondary:27017/app?directConnection=true",
    transportFactory: (options) => {
      const transport = {
        options,
        closed: false,
        async connect() {},
        async command() {
          return { ok: 1 }
        },
        async close() {
          this.closed = true
        },
      }
      transports.push(transport)
      return transport
    },
    handshake: async () => ({
      topology: "replicaSet",
      primary: "primary.example:27017",
      transactionSupported: true,
    }),
  })

  await assert.rejects(
    provider.connect(),
    (error) => error.cause?.message.includes("directConnection target is not the writable"),
  )
  assert.equal(transports.length, 1)
  assert.equal(transports[0].closed, true)
  await provider.close()
})

test("MongoDB provider follows replica-set primary discovery and closes the seed socket", async () => {
  const hosts = []
  const transports = []
  let handshakes = 0
  const provider = createMongoProvider({
    uri: "mongodb://seed:27017/app",
    transportFactory: (options) => {
      hosts.push([options.host, options.port])
      const transport = {
        closed: false,
        async connect() {},
        async command() {
          return { ok: 1 }
        },
        async close() {
          this.closed = true
        },
      }
      transports.push(transport)
      return transport
    },
    handshake: async () => {
      handshakes += 1
      return handshakes === 1
        ? { topology: "replicaSet",
primary: "primary.example:27018",
transactionSupported: true }
        : { topology: "replicaSet",
primary: null,
transactionSupported: true }
    },
  })

  await provider.connect()
  await provider.close()

  assert.deepEqual(hosts, [["seed", 27017], ["primary.example", 27018]])
  assert.equal(transports[0].closed, true)
  assert.equal(transports[1].closed, true)
})


function matchesConformanceDocument({ document, filter }) {
  const conditions = filter.$and ?? []
  return conditions.every((condition) => {
    const [[path, expected]] = Object.entries(condition)
    const key = path.slice("data.".length)
    const exists = Object.hasOwn(document.data, key)
    if (expected && expected.$type === 10) {
      return exists && document.data[key] === null
    }
    return exists && document.data[key] === expected
  })
}

function scalarRank(value) {
  if (value === undefined || value === null) { return 0 }
  if (typeof value === "boolean") { return 1 }
  if (typeof value === "number") { return 2 }
  if (typeof value === "string") { return 3 }
  return 4
}

function compareScalar({ left, right }) {
  const rank = scalarRank(left) - scalarRank(right)
  if (rank !== 0) { return rank }
  if (left === undefined || left === null) { return 0 }
  if (typeof left === "number" || typeof left === "string") {
    if (left < right) { return -1 }
    if (left > right) { return 1 }
    return 0
  }
  if (typeof left === "boolean") { return Number(left) - Number(right) }
  return 0
}

function resolveSortField({ expression, isTypeKey }) {
  if (isTypeKey) {
    return expression?.$switch?.branches?.[0]?.case?.$in?.[0]?.$type
  }
  return expression?.$cond?.[2]?.$ifNull?.[0]
}

function compareConformanceDocuments({ left, right, sortFields, additions }) {
  for (const [sortKey, direction] of sortFields) {
    const expression = additions[sortKey]
    const isTypeKey = sortKey.includes("SortType")
    const fieldPath = resolveSortField({ expression,
isTypeKey })
    const field = typeof fieldPath === "string" ? fieldPath.slice("$data.".length) : null
    const leftValue = field ? left.data[field] : undefined
    const rightValue = field ? right.data[field] : undefined
    const comparison = isTypeKey
      ? scalarRank(leftValue) - scalarRank(rightValue)
      : compareScalar({ left: leftValue,
right: rightValue })
    if (comparison !== 0) {
      return comparison * direction
    }
  }
  if (left._id < right._id) { return -1 }
  if (left._id > right._id) { return 1 }
  return 0
}

function sortConformanceDocuments({ documents, pipeline }) {
  const additions = pipeline.find((stage) => stage.$addFields)?.$addFields ?? {}
  const sort = pipeline.find((stage) => stage.$sort)?.$sort ?? { _id: 1 }
  const sortFields = Object.entries(sort).filter(([key]) => key !== "_id")
  documents.sort((...items) => compareConformanceDocuments({
    left: items[0],
    right: items[1],
    sortFields,
    additions,
  }))
}

function createInsertResult({ records, body, sequences }) {
  const documents = sequences.find((sequence) => sequence.identifier === "documents")?.documents
    ?? body.documents
    ?? []
  for (const document of documents) {
    if (records.has(document._id)) {
      return {
        ok: 1,
        n: 0,
        writeErrors: [{ code: 11000,
errmsg: "duplicate key" }],
      }
    }
    records.set(document._id, structuredClone(document))
  }
  return { ok: 1,
n: documents.length }
}

function createFindResult({ records, body }) {
  const document = records.get(body.filter._id)
  return {
    ok: 1,
    cursor: {
      id: 0,
      firstBatch: document ? [{
        _id: document._id,
        data: structuredClone(document.data),
      }] : [],
    },
  }
}

function createAggregateResult({ records, body }) {
  let documents = [...records.values()].filter((document) => matchesConformanceDocument({
    document,
    filter: body.pipeline[0].$match,
  }))
  sortConformanceDocuments({ documents,
pipeline: body.pipeline })
  const skip = body.pipeline.find((stage) => stage.$skip)?.$skip ?? 0
  const limit = body.pipeline.find((stage) => stage.$limit)?.$limit
  documents = documents.slice(skip, limit === undefined ? undefined : skip + limit)
  return {
    ok: 1,
    cursor: {
      id: 0,
      firstBatch: documents.map((document) => ({
        _id: document._id,
        data: structuredClone(document.data),
      })),
    },
  }
}

function createUpdateResult({ records, body }) {
  const document = records.get(body.query._id)
  if (!document) {
    return { ok: 1,
value: null }
  }
  for (const [path, value] of Object.entries(body.update.$set)) {
    const [root, key] = path.split(".")
    if (root === "data") {
      document.data[key] = structuredClone(value)
    }
  }
  return {
    ok: 1,
    value: {
      _id: document._id,
      data: structuredClone(document.data),
    },
  }
}

function createDeleteResult({ records, body }) {
  const removed = records.delete(body.deletes[0].q._id)
  return { ok: 1,
n: Number(removed) }
}

function createConformanceMongoServer(store) {
  return async function command({ body, sequences = [] }) {
    const collection = body.insert ?? body.find ?? body.aggregate ?? body.findAndModify ?? body.delete
    const records = store.get(collection) ?? new Map()
    store.set(collection, records)
    if (body.insert) {
      return createInsertResult({ records,
body,
sequences })
    }
    if (body.find) {
      return createFindResult({ records,
body })
    }
    if (body.aggregate) {
      return createAggregateResult({ records,
body })
    }
    if (body.findAndModify) {
      return createUpdateResult({ records,
body })
    }
    if (body.delete) {
      return createDeleteResult({ records,
body })
    }
    throw new Error(`Unsupported conformance command: ${Object.keys(body)[0]}`)
  }
}

const conformanceStores = new Map()
runDatabaseProviderConformanceTests({
  name: "MongoDB provider (deterministic protocol fixture)",
  createDatabase: ({ storageKey }) => {
    let store = conformanceStores.get(storageKey)
    if (!store) {
      store = new Map()
      conformanceStores.set(storageKey, store)
    }
    const command = createConformanceMongoServer(store)
    return createDatabase({
      provider: createMongoProvider({
        host: "mongodb-fixture",
        databaseName: "conformance",
        transportFactory: () => ({
          async connect() {},
          command: ({ body, sequences }) => command({ body,
sequences }),
          async close() {},
        }),
        handshake: async () => ({
          topology: "standalone",
          transactionSupported: false,
          sessionsSupported: false,
          primary: null,
        }),
      }),
    })
  },
  cleanupStorage: ({ storageKey }) => {
    conformanceStores.delete(storageKey)
  },
})


test("MongoDB transactions serialize commands and wait for all transaction CRUD before commit", async () => {
  const events = []
  let activeCommands = 0
  let maximumConcurrentCommands = 0
  const { provider } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async ({ body, sequences }) => {
      if (body.insert) {
        activeCommands += 1
        maximumConcurrentCommands = Math.max(maximumConcurrentCommands, activeCommands)
        events.push(`insert-start:${sequences[0].documents[0]._id}`)
        await new Promise((resolve) => setTimeout(resolve, 5))
        events.push(`insert-end:${sequences[0].documents[0]._id}`)
        activeCommands -= 1
        return { ok: 1,
n: 1 }
      }
      if (body.commitTransaction) {
        events.push("commit")
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await database.transaction(async (transaction) => {
      await Promise.all([
        transaction.create({ collection: "people",
record: { id: "serial-1" } }),
        transaction.create({ collection: "people",
record: { id: "serial-2" } }),
      ])
    })
    assert.equal(maximumConcurrentCommands, 1)
    assert.equal(events.at(-1), "commit")
    assert.ok(events.indexOf("insert-end:serial-1") < events.indexOf("insert-start:serial-2"))
    assert.ok(events.indexOf("insert-end:serial-2") < events.indexOf("commit"))
  } finally {
    await database.close()
  }
})

test("MongoDB transactions reject synchronous callbacks that start unawaited CRUD", async () => {
  const events = []
  const { provider } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.insert) {events.push("insert")}
      if (body.abortTransaction) {events.push("abort")}
      if (body.commitTransaction) {events.push("commit")}
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => {
        transaction.create({ collection: "people",
record: { id: "unawaited" } })
        return "callback returned before CRUD settled"
      }),
      /asynchronous.*CRUD|await.*CRUD/i,
    )
    assert.deepEqual(events, ["insert", "abort"])
  } finally {
    await database.close()
  }
})


test("MongoDB commit treats an explicit write concern rejection as a confirmed provider failure", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.commitTransaction) {
        return {
          ok: 1,
          writeConcernError: { code: 79,
errmsg: "invalid write concern" },
          errorLabels: [],
        }
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "known-commit-failure" },
      })),
      (error) => error.code === "DB_PROVIDER_OPERATION_FAILED",
    )
    assert.equal(calls.filter((body) => body.commitTransaction === 1).length, 1)
    assert.equal(calls.filter((body) => body.abortTransaction === 1).length, 1)
  } finally {
    await database.close()
  }
})


test("MongoDB retries only ambiguous write-concern timeouts and reports exhaustion", async () => {
  let attempts = 0
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.commitTransaction) {
        attempts += 1
        return {
          ok: 1,
          writeConcernError: {
            code: 64,
            codeName: "WriteConcernTimeout",
            errmsg: "replication acknowledgement timed out",
          },
        }
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "write-concern-timeout" },
      })),
      (error) => error instanceof DatabaseTransactionOutcomeUnknownError,
    )
    assert.equal(attempts, 3)
    assert.equal(calls.filter((body) => body.commitTransaction === 1).length, 3)
  } finally {
    await database.close()
  }
})

test("MongoDB retries commit after a RetryableWriteError label", async () => {
  let commitAttempts = 0
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.commitTransaction === 1) {
        commitAttempts += 1
        if (commitAttempts === 1) {
          return {
            ok: 0,
            code: 91,
            errmsg: "not primary",
            errorLabels: ["RetryableWriteError"],
          }
        }
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await database.transaction((transaction) => transaction.create({
      collection: "people",
      record: { id: "retryable-commit" },
    }))
    assert.equal(calls.filter((body) => body.commitTransaction === 1).length, 2)
  } finally {
    await database.close()
  }
})

test("MongoDB treats MaxTimeMSExpired during commit as an unknown result after bounded retries", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.commitTransaction === 1) {
        return {
          ok: 0,
          code: 50,
          codeName: "MaxTimeMSExpired",
          errmsg: "commit time limit expired",
        }
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "commit-timeout" },
      })),
      (error) => error instanceof DatabaseTransactionOutcomeUnknownError,
    )
    assert.equal(calls.filter((body) => body.commitTransaction === 1).length, 3)
  } finally {
    await database.close()
  }
})

test("MongoDB preserves an ambiguous commit outcome after a lost reply and a later NoSuchTransaction", async () => {
  let commitAttempts = 0
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    commandHandler: async (body) => {
      if (body.commitTransaction) {
        commitAttempts += 1
        if (commitAttempts === 1) {throw Object.assign(new Error("reply lost after commit request"), { outcomeUnknown: true })}
        return { ok: 0,
code: 251,
errmsg: "NoSuchTransaction" }
      }
      return { ok: 1,
n: 1 }
    },
  })
  const database = createDatabase({ provider })
  await database.connect()

  try {
    await assert.rejects(
      database.transaction((transaction) => transaction.create({
        collection: "people",
        record: { id: "uncertain-commit" },
      })),
      (error) => error instanceof DatabaseTransactionOutcomeUnknownError,
    )
    assert.equal(calls.filter((body) => body.commitTransaction === 1).length, 3)
  } finally {
    await database.close()
  }
})


test("MongoDB directConnection rejects a replica-set secondary instead of enabling unsupported writes", async () => {
  const transports = []
  const provider = createMongoProvider({
    uri: "mongodb://secondary:27017/app?directConnection=true",
    transportFactory: () => {
      const transport = {
        closed: false,
        async connect() {},
        async command() { return { ok: 1 } },
        async close() { this.closed = true },
      }
      transports.push(transport)
      return transport
    },
    handshake: async () => ({
      topology: "replicaSet",
      primary: "primary.example:27017",
      transactionSupported: true,
      sessionsSupported: true,
    }),
  })

  await assert.rejects(
    provider.connect(),
    (error) => error.cause?.message.includes("directConnection target is not the writable replica-set primary"),
  )
  assert.equal(transports[0].closed, true)
})


test("MongoDB provider rejects passwords configured without a username", () => {
  assert.throws(
    () => createMongoProvider({
      host: "localhost",
      password: "secret",
    }),
    /password requires a username/i,
  )
})


test("MongoDB provider rejects invalid explicit database names before connecting", () => {
  assert.throws(
    () => createMongoProvider({
      host: "localhost",
      databaseName: "bad/name",
    }),
    /databaseName.*unsupported character/i,
  )
})


test("MongoDB provider rejects database names beyond the portable 63-byte limit", () => {
  assert.throws(
    () => createMongoProvider({
      host: "localhost",
      databaseName: "d".repeat(64),
    }),
    /databaseName.*63-byte/i,
  )
})

test("MongoDB URI authSource defaults to the URI database when databaseName is explicitly overridden", async () => {
  let handshakeOptions
  const provider = createMongoProvider({
    uri: "mongodb://alice:secret@localhost/original",
    databaseName: "override",
    transportFactory: () => ({
      async connect() {},
      async command() {
        throw new Error("The injected handshake must own handshake commands")
      },
      async close() {},
    }),
    handshake: async (options) => {
      handshakeOptions = options
      return {
        topology: "standalone",
        transactionSupported: false,
        sessionsSupported: false,
        primary: null,
      }
    },
  })

  await provider.connect()
  try {
    assert.equal(
      handshakeOptions.databaseName,
      "override",
      "The explicit databaseName option must override the URI database",
    )
    assert.equal(
      handshakeOptions.authSource,
      "original",
      "The URI database remains the default authentication database when databaseName overrides only the target database",
    )
  } finally {
    await provider.close()
  }
})

test("MongoDB URI authSource remains explicit when databaseName is overridden", async () => {
  let handshakeOptions
  const provider = createMongoProvider({
    uri: "mongodb://alice:secret@localhost/original?authSource=security",
    databaseName: "override",
    transportFactory: () => ({
      async connect() {},
      async command() {
        throw new Error("The injected handshake must own handshake commands")
      },
      async close() {},
    }),
    handshake: async (options) => {
      handshakeOptions = options
      return {
        topology: "standalone",
        transactionSupported: false,
        sessionsSupported: false,
        primary: null,
      }
    },
  })

  await provider.connect()
  try {
    assert.equal(handshakeOptions.databaseName, "override")
    assert.equal(handshakeOptions.authSource, "security")
  } finally {
    await provider.close()
  }
})

function createAtlasSeedFallbackHarness() {
  const attempts = []
  const handshakes = []
  const closedTransports = []
  const provider = createMongoProvider({
    uri: "mongodb+srv://alice:secret@cluster0.example.com/ledger?authSource=uri-auth",
    dnsResolver: {
      async resolveSrv(name) {
        assert.equal(name, "_mongodb._tcp.cluster0.example.com", "Provider must resolve the official MongoDB SRV service name")
        return [
          {
            name: "node-1.example.com.",
            port: 27017,
          },
          {
            name: "node-2.example.com.",
            port: 27018,
          },
        ]
      },
      async resolveTxt(name) {
        assert.equal(name, "cluster0.example.com", "Provider must query TXT against the original SRV hostname")
        return [["authSource=txt-auth&replicaSet=atlas-rs"]]
      },
    },
    transportFactory: (options) => {
      attempts.push(options)
      return {
        async connect() {
          if (options.host === "node-1.example.com") {
            throw new Error("first SRV seed is unavailable")
          }
        },
        async command() {
          return { ok: 1 }
        },
        async close() {
          closedTransports.push(options.host)
        },
      }
    },
    handshake: async (options) => {
      handshakes.push(options)
      return {
        topology: "replicaSet",
        transactionSupported: false,
        sessionsSupported: false,
        primary: null,
      }
    },
  })
  return {
    provider,
    attempts,
    handshakes,
    closedTransports,
  }
}

test("MongoDB provider resolves Atlas SRV seeds, applies TXT defaults, and falls back after a seed connection failure", async () => {
  const {
    provider,
    attempts,
    handshakes,
    closedTransports,
  } = createAtlasSeedFallbackHarness()
  await provider.connect()
  assert.deepEqual(
    attempts.map(({ host, port }) => ({
      host,
      port,
    })),
    [
      {
        host: "node-1.example.com",
        port: 27017,
      },
      {
        host: "node-2.example.com",
        port: 27018,
      },
    ],
    "Provider must attempt discovered SRV seeds in order until one connects",
  )
  assert.equal(Boolean(attempts[0].tls), true, "SRV discovery must enable TLS by default")
  assert.deepEqual(closedTransports, ["node-1.example.com"], "Failed seed transports must be closed before trying the next seed")
  assert.equal(handshakes[0].authSource, "uri-auth", "Explicit URI authSource must override TXT defaults")
  assert.equal(handshakes[0].replicaSet, "atlas-rs", "TXT replicaSet must be passed to topology validation")
  await provider.close()
})


test("MongoDB Atlas write concern is sent on supported write commands", async () => {
  const { provider, calls } = createProviderHarness({
    uri: "mongodb://localhost:27017/app?w=majority&journal=true&wtimeoutMS=5000",
  })
  await provider.connect()

  try {
    await provider.execute({
      operation: "create",
      input: {
        collection: "people",
        record: { id: "durable" },
      },
    })
    await provider.execute({
      operation: "update",
      input: {
        collection: "people",
        id: "durable",
        changes: {
          status: "active",
        },
      },
    })
    await provider.execute({
      operation: "delete",
      input: {
        collection: "people",
        id: "durable",
      },
    })

    assert.equal(calls.length, 3)
    for (const command of calls) {
      assert.deepEqual(command.writeConcern, {
        w: "majority",
        j: true,
        wtimeout: 5000,
      }, "Configured URI write concern must be translated to every supported MongoDB write command")
    }
    await assert.rejects(provider.execute({
      operation: "readOne",
      input: {
        collection: "people",
        id: "durable",
      },
    }))
    assert.equal(Object.hasOwn(calls[3], "writeConcern"), false,
      "Read commands must not inherit the configured write concern")
  } finally {
    await provider.close()
  }
})

test("MongoDB retryable writes reuse one session and transaction number after a retryable server error", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true&w=majority",
    commandHandler: async (body) => {
      if (body.insert && calls.length === 1) {
        return {
          ok: 0,
          code: 91,
          errmsg: "primary stepped down",
          errorLabels: ["RetryableWriteError"],
        }
      }
      return {
        ok: 1,
        n: 1,
      }
    },
  })
  await provider.connect()

  try {
    await provider.execute({
      operation: "create",
      input: {
        collection: "people",
        record: { id: "retryable" },
      },
    })

    assert.equal(calls.length, 2, "A retryable server response must cause exactly one retry")
    assert.deepEqual(calls[1].lsid, calls[0].lsid,
      "Both attempts must carry the same logical session identifier")
    assert.equal(calls[1].txnNumber, calls[0].txnNumber,
      "Both attempts must carry the same transaction number")
    assert.equal(transports.length, 2,
      "A retryable write must reconnect and rediscover the writable primary before retrying")
  } finally {
    await provider.close()
  }
})

test("MongoDB retryable writes fall back to one ordinary write on standalone servers", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "standalone",
    sessionsSupported: false,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
  })
  await provider.connect()

  try {
    await provider.execute({
      operation: "create",
      input: {
        collection: "people",
        record: { id: "standalone" },
      },
    })

    assert.equal(calls.length, 1,
      "Standalone deployments must execute a write once without retry metadata")
    assert.equal(Object.hasOwn(calls[0], "lsid"), false,
      "Standalone deployments must not receive retryable-write session metadata")
    assert.equal(transports.length, 1,
      "A successful standalone write must not trigger reconnection")
  } finally {
    await provider.close()
  }
})

test("MongoDB retryable writes do not retry a non-retryable server error", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
    commandHandler: async () => ({
      ok: 0,
      code: 121,
      errmsg: "document validation failed",
      errorLabels: [],
    }),
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "invalid" },
        },
      }),
      (error) => error instanceof DatabaseProviderError
        && error.cause?.message.includes("document validation failed"),
      "A non-retryable server error must propagate to the caller",
    )
    assert.equal(calls.length, 1,
      "A server response without RetryableWriteError must not be retried")
    assert.equal(transports.length, 1,
      "A non-retryable server error must not reconnect the provider")
  } finally {
    await provider.close()
  }
})


test("MongoDB retryable writes retry an interrupted sent command with the same transaction identity", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
    commandHandler: async () => {
      if (calls.length === 1) {
        const error = new Error("MongoDB socket closed after dispatch")
        error.outcomeUnknown = true
        throw error
      }
      return {
        ok: 1,
        n: 1,
      }
    },
  })
  await provider.connect()

  try {
    await provider.execute({
      operation: "delete",
      input: {
        collection: "people",
        id: "network-retry",
      },
    })

    assert.equal(calls.length, 2,
      "A sent network failure must be retried once when retryable writes are eligible")
    assert.deepEqual(calls[1].lsid, calls[0].lsid)
    assert.equal(calls[1].txnNumber, calls[0].txnNumber)
    assert.equal(transports.length, 2,
      "The retry must reconnect and rediscover a writable primary")
  } finally {
    await provider.close()
  }
})

test("MongoDB retryWrites=false omits retry metadata and never reconnects for a retryable response", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=false",
    commandHandler: async () => ({
      ok: 0,
      code: 91,
      errmsg: "primary stepped down",
      errorLabels: ["RetryableWriteError"],
    }),
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "retry-disabled" },
        },
      }),
      (error) => error instanceof DatabaseProviderError,
    )
    assert.equal(calls.length, 1)
    assert.equal(Object.hasOwn(calls[0], "lsid"), false)
    assert.equal(transports.length, 1)
  } finally {
    await provider.close()
  }
})


test("MongoDB provider reconnects before reading through a closed transport", async () => {
  const { provider, calls, transports } = createProviderHarness({
    commandHandler: async () => ({
      ok: 1,
      cursor: {
        id: 0,
        firstBatch: [],
      },
    }),
  })
  await provider.connect()
  transports[0].closed = true

  try {
    const result = await provider.execute({
      operation: "readOne",
      input: {
        collection: "people",
        id: "after-close",
      },
    })

    assert.equal(result, null,
      "A read after transport closure must reconnect and preserve the read result")
    assert.equal(transports.length, 2,
      "A closed transport must be replaced before the next read")
    assert.equal(calls.length, 1,
      "The read must be sent once on the replacement transport")
  } finally {
    await provider.close()
  }
})

test("MongoDB provider safely retries a read interrupted by transport closure", async () => {
  const { provider, calls, transports } = createProviderHarness({
    commandHandler: async ({ callCount, transport }) => {
      if (callCount === 1) {
        transport.closed = true
        const error = new Error("MongoDB connection closed before read completed")
        error.outcomeUnknown = false
        throw error
      }
      return {
        ok: 1,
        cursor: {
          id: 0,
          firstBatch: [],
        },
      }
    },
  })
  await provider.connect()

  try {
    const result = await provider.execute({
      operation: "readOne",
      input: {
        collection: "people",
        id: "interrupted-read",
      },
    })

    assert.equal(result, null,
      "A read interrupted by a closed transport must be retried after reconnection")
    assert.equal(calls.length, 2,
      "The interrupted read must be issued once more on the replacement transport")
    assert.equal(transports.length, 2,
      "An interrupted read must establish exactly one replacement transport")
  } finally {
    await provider.close()
  }
})

test("MongoDB concurrent reads share one recovery connection", async () => {
  const { provider, calls, transports } = createProviderHarness({
    commandHandler: async () => ({
      ok: 1,
      cursor: {
        id: 0,
        firstBatch: [],
      },
    }),
  })
  await provider.connect()
  transports[0].closed = true

  try {
    const results = await Promise.all(["one", "two"].map((id) => provider.execute({
      operation: "readOne",
      input: {
        collection: "people",
        id,
      },
    })))

    assert.deepEqual(results, [null, null],
      "Concurrent reads must both complete after the shared transport recovery")
    assert.equal(transports.length, 2,
      "Concurrent operations observing one closed transport must share a single reconnect")
    assert.equal(calls.length, 2,
      "Each concurrent read must execute once after recovery")
  } finally {
    await provider.close()
  }
})

test("MongoDB provider recovers after an ambiguous write without replaying it", async () => {
  const { provider, calls, transports } = createProviderHarness({
    uri: "mongodb://localhost:27017/app?retryWrites=false",
    commandHandler: async ({ body, transport }) => {
      if (body.insert) {
        transport.closed = true
        const error = new Error("MongoDB connection closed after write dispatch")
        error.outcomeUnknown = true
        throw error
      }
      return {
        ok: 1,
        cursor: {
          id: 0,
          firstBatch: [],
        },
      }
    },
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "ambiguous-write" },
        },
      }),
      (error) => error instanceof DatabaseOperationOutcomeUnknownError,
      "A write interrupted after dispatch must retain its unknown-outcome error",
    )
    assert.equal(calls.length, 1,
      "An ambiguous write must never be replayed when retryable writes are disabled")
    assert.equal(transports.length, 2,
      "The provider must reconnect for future operations without replaying the ambiguous write")

    const result = await provider.execute({
      operation: "readOne",
      input: {
        collection: "people",
        id: "ambiguous-write",
      },
    })
    assert.equal(result, null,
      "A subsequent read must succeed using the replacement transport")
    assert.equal(calls.length, 2,
      "Only the subsequent read may add another command after the ambiguous write")
  } finally {
    await provider.close()
  }
})

test("MongoDB provider retries a write only when transport confirms it was not sent", async () => {
  const { provider, calls, transports } = createProviderHarness({
    uri: "mongodb://localhost:27017/app?retryWrites=false",
    commandHandler: async ({ callCount, transport }) => {
      if (callCount === 1) {
        transport.closed = true
        const error = new Error("MongoDB socket rejected the command before dispatch")
        error.outcomeUnknown = false
        throw error
      }
      return {
        ok: 1,
        n: 1,
      }
    },
  })
  await provider.connect()

  try {
    const result = await provider.execute({
      operation: "create",
      input: {
        collection: "people",
        record: { id: "definitely-unsent" },
      },
    })

    assert.deepEqual(result, { id: "definitely-unsent" },
      "A definitely-unsent create must return the normal created record after one safe retry")
    assert.equal(calls.length, 2,
      "A definitely-unsent write may be replayed exactly once after reconnecting")
    assert.equal(transports.length, 2,
      "A definitely-unsent write must use one replacement transport")
  } finally {
    await provider.close()
  }
})

test("MongoDB provider can recover on a later operation after reconnection fails", async () => {
  let handshakeCount = 0
  const { provider, transports } = createProviderHarness({
    handshake: async () => {
      handshakeCount += 1
      if (handshakeCount === 2) {
        throw new Error("replacement handshake failed")
      }
      return {
        topology: "standalone",
        transactionSupported: false,
        sessionsSupported: false,
        primary: null,
      }
    },
    commandHandler: async () => ({
      ok: 1,
      cursor: {
        id: 0,
        firstBatch: [],
      },
    }),
  })
  await provider.connect()
  transports[0].closed = true

  try {
    await assert.rejects(
      provider.execute({
        operation: "readOne",
        input: {
          collection: "people",
          id: "first-recovery",
        },
      }),
      (error) => error?.cause?.message.includes("replacement handshake failed"),
      "A failed reconnect must preserve the connection failure as the provider error cause",
    )
    const result = await provider.execute({
      operation: "readOne",
      input: {
        collection: "people",
        id: "second-recovery",
      },
    })

    assert.equal(result, null,
      "A later operation must be able to retry recovery after the first reconnect failed")
    assert.equal(handshakeCount, 3,
      "The provider must attempt a fresh handshake on the later operation")
    assert.equal(transports.length, 3,
      "A failed replacement transport must be discarded before another recovery attempt")
  } finally {
    await provider.close()
  }
})


test("MongoDB read transactions recover a closed transport before executing the read", async () => {
  const { provider, calls, transports } = createProviderHarness({
    commandHandler: async () => ({
      ok: 1,
      cursor: {
        id: 0,
        firstBatch: [],
      },
    }),
  })
  await provider.connect()
  transports[0].closed = true

  try {
    const result = await provider.withReadTransaction((transaction) => transaction.readOne({
      collection: "people",
      id: "read-transaction",
    }))

    assert.equal(result, null,
      "A read transaction must reconnect before issuing its single read operation")
    assert.equal(transports.length, 2,
      "A read transaction must use the replacement transport after closure")
    assert.equal(calls.length, 1,
      "The read transaction's command must execute exactly once")
  } finally {
    await provider.close()
  }
})


test("MongoDB provider does not implicitly connect when starting a transaction", async () => {
  const { provider, transports } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    sessionsSupported: true,
  })

  await assert.rejects(
    provider.withTransaction(async () => "not-connected"),
    (error) => error instanceof Error && error.message.includes("must be connected"),
    "A transaction must preserve the explicit provider-connect lifecycle",
  )
  assert.equal(transports.length, 0,
    "Starting a transaction before connect must not create a transport implicitly")
})


test("MongoDB transaction commit inherits configured URI write concern", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    uri: "mongodb://localhost:27017/app?w=2&journal=true&wtimeoutMS=2500",
  })
  await provider.connect()

  try {
    await provider.withTransaction(async (transaction) => {
      await transaction.create({
        collection: "people",
        record: { id: "transaction-write-concern" },
      })
    })

    const commit = calls.find((command) => command.commitTransaction === 1)
    assert.deepEqual(commit.writeConcern, {
      w: 2,
      j: true,
      wtimeout: 2500,
    })
  } finally {
    await provider.close()
  }
})


test("MongoDB retryable writes preserve the first error when the retry reports NoWritesPerformed", async () => {
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
    commandHandler: async () => {
      if (calls.length === 1) {
        return {
          ok: 0,
          code: 91,
          errmsg: "first attempt requires retry",
          errorLabels: ["RetryableWriteError"],
        }
      }
      return {
        ok: 0,
        code: 91,
        errmsg: "retry attempt performed no write",
        errorLabels: ["NoWritesPerformed"],
      }
    },
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "no-writes-performed" },
        },
      }),
      (error) => error instanceof DatabaseProviderError
        && error.cause?.message === "first attempt requires retry",
    )
    assert.equal(calls.length, 2,
      "NoWritesPerformed on the retry must not trigger a third attempt")
  } finally {
    await provider.close()
  }
})

test("MongoDB retryable writes report an unknown outcome when the second network attempt fails", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
    commandHandler: async () => {
      const error = new Error("MongoDB connection interrupted")
      error.outcomeUnknown = true
      throw error
    },
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "second-attempt-failure" },
        },
      }),
      (error) => error instanceof DatabaseOperationOutcomeUnknownError,
    )
    assert.equal(calls.length, 2,
      "A failed retry must not cause more than one retry attempt")
  } finally {
    await provider.close()
    assert.equal(transports.every((transport) => transport.closed), true,
      "Both the failed and replacement transports must be closed")
  }
})

test("MongoDB retryable writes do not retry a definitely-unsent transport failure", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
    commandHandler: async () => {
      const error = new Error("MongoDB request was rejected before dispatch")
      error.outcomeUnknown = false
      throw error
    },
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "not-dispatched" },
        },
      }),
      (error) => error instanceof DatabaseProviderError,
    )
    assert.equal(calls.length, 1,
      "A definitely-unsent command must not be replayed by the retry layer")
    assert.equal(transports.length, 1)
  } finally {
    await provider.close()
  }
})

test("MongoDB retryable writes do not retry duplicate-key conflicts", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
    commandHandler: async () => ({
      ok: 1,
      n: 0,
      writeErrors: [{
        code: 11000,
        errmsg: "duplicate key",
      }],
      errorLabels: [],
    }),
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "duplicate" },
        },
      }),
      (error) => error instanceof DatabaseConflictError,
    )
    assert.equal(calls.length, 1)
    assert.equal(transports.length, 1)
  } finally {
    await provider.close()
  }
})

test("MongoDB retryable writes use distinct session identities for concurrent writes", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
  })
  await provider.connect()

  try {
    await Promise.all(["one", "two", "three"].map((id) => provider.execute({
      operation: "create",
      input: {
        collection: "people",
        record: { id },
      },
    })))

    assert.equal(calls.length, 3)
    assert.notDeepEqual(calls[0].lsid, calls[1].lsid)
    assert.notDeepEqual(calls[1].lsid, calls[2].lsid)
    assert.equal(
      new Set(calls.map((command) => command.txnNumber.toString())).size,
      3,
      "Concurrent logical writes must receive distinct transaction numbers",
    )
  } finally {
    await provider.close()
    assert.equal(transports.every((transport) => transport.closed), true)
  }
})

test("MongoDB write concern timeout remains an ambiguous write outcome without retry labels", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true&w=majority&wtimeoutMS=10",
    commandHandler: async () => ({
      ok: 1,
      n: 1,
      writeConcernError: {
        code: 64,
        errmsg: "waiting for replication timed out",
      },
    }),
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.execute({
        operation: "create",
        input: {
          collection: "people",
          record: { id: "write-concern-timeout" },
        },
      }),
      (error) => error instanceof DatabaseOperationOutcomeUnknownError,
    )
    assert.equal(calls.length, 1,
      "A write-concern timeout without RetryableWriteError must not be retried")
    assert.equal(transports.length, 1)
  } finally {
    await provider.close()
  }
})


test("MongoDB concurrent retryable writes share one reconnection without sharing session identity", async () => {
  const { provider, calls, transports } = createProviderHarness({
    topology: "replicaSet",
    sessionsSupported: true,
    uri: "mongodb://localhost:27017/app?retryWrites=true",
    commandHandler: async () => {
      if (calls.length <= 2) {
        return {
          ok: 0,
          code: 91,
          errmsg: "primary stepped down",
          errorLabels: ["RetryableWriteError"],
        }
      }
      return {
        ok: 1,
        n: 1,
      }
    },
  })
  await provider.connect()

  try {
    await Promise.all(["concurrent-one", "concurrent-two"].map((id) => provider.execute({
      operation: "create",
      input: {
        collection: "people",
        record: { id },
      },
    })))

    assert.equal(calls.length, 4)
    assert.equal(transports.length, 2,
      "Concurrent retryable writes must await one shared reconnection")
    assert.notDeepEqual(calls[0].lsid, calls[1].lsid,
      "Each logical write must retain its own implicit session")
    assert.ok(calls.slice(2).some((command) => command.lsid === calls[0].lsid),
      "The first logical write must reuse its original session on retry")
    assert.ok(calls.slice(2).some((command) => command.lsid === calls[1].lsid),
      "The second logical write must reuse its original session on retry")
    assert.ok(calls.slice(2).some((command) => command.txnNumber === calls[0].txnNumber))
    assert.ok(calls.slice(2).some((command) => command.txnNumber === calls[1].txnNumber))
  } finally {
    await provider.close()
    assert.equal(transports.every((transport) => transport.closed), true)
  }
})

test("MongoDB transaction abort applies configured write concern", async () => {
  const callbackError = new Error("abort transaction")
  const { provider, calls } = createProviderHarness({
    topology: "replicaSet",
    transactionSupported: true,
    uri: "mongodb://localhost:27017/app?w=majority&journal=true&wtimeoutMS=4000",
  })
  await provider.connect()

  try {
    await assert.rejects(
      provider.withTransaction(async (transaction) => {
        await transaction.create({
          collection: "people",
          record: { id: "abort-write-concern" },
        })
        throw callbackError
      }),
      (error) => error === callbackError,
    )
    const abort = calls.find((command) => command.abortTransaction === 1)
    assert.deepEqual(abort.writeConcern, {
      w: "majority",
      j: true,
      wtimeout: 4000,
    })
  } finally {
    await provider.close()
  }
})

test("MongoDB provider forwards URI appName to handshake", async () => {
  let handshakeOptions
  const provider = createMongoProvider({
    uri: "mongodb://localhost/app?appName=Ledger",
    transportFactory: () => ({
      async connect() {},
      async command() {
        return { ok: 1 }
      },
      async close() {},
    }),
    handshake: async (options) => {
      handshakeOptions = options
      return {
        topology: "standalone",
        transactionSupported: false,
        sessionsSupported: false,
        primary: null,
      }
    },
  })

  await provider.connect()
  assert.equal(handshakeOptions.appName, "Ledger")
  await provider.close()
})

test("MongoDB provider gives explicit appName precedence over the URI", async () => {
  let handshakeOptions
  const provider = createMongoProvider({
    uri: "mongodb://localhost/app?appName=UriName",
    appName: "ExplicitName",
    transportFactory: () => ({
      async connect() {},
      async command() {
        return { ok: 1 }
      },
      async close() {},
    }),
    handshake: async (options) => {
      handshakeOptions = options
      return {
        topology: "standalone",
        transactionSupported: false,
        sessionsSupported: false,
        primary: null,
      }
    },
  })

  await provider.connect()
  assert.equal(handshakeOptions.appName, "ExplicitName")
  await provider.close()
})
