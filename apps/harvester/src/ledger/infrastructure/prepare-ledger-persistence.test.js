import assert from "node:assert/strict"
import { it } from "node:test"
import { prepareLedgerPersistence } from "./prepare-ledger-persistence.js"

function createStoredRecordOperations(storedRecords) {
  const keyFor = ({ collection, id }) => [collection, id].join(":")
  return {
    async create({ collection, record }) {
      storedRecords.set(keyFor({
        collection,
        id: record.id,
      }), { ...record })
      return { ...record }
    },
    async readOne({ collection, id }) {
      const record = storedRecords.get(keyFor({
        collection,
        id,
      }))
      return record ? { ...record } : null
    },
    async update({ collection, id, changes }) {
      const key = keyFor({
        collection,
        id,
      })
      const record = storedRecords.get(key)
      if (!record) {
        return null
      }
      const updated = {
        ...record,
        ...changes,
      }
      storedRecords.set(key, updated)
      return { ...updated }
    },
    async delete({ collection, id }) {
      return storedRecords.delete(keyFor({
        collection,
        id,
      }))
    },
  }
}

function createDatabaseDouble({ connectError } = {}) {
  const calls = {
    connected: false,
    closed: false,
    records: {},
  }
  const storedRecords = new Map()
  return {
    calls,
    async connect() {
      if (connectError) {
        throw connectError
      }
      calls.connected = true
    },
    async close() {
      calls.closed = true
    },
    async readMany({ collection }) {
      if (calls.readFailure === collection) {
        throw calls.readFailureError ?? new Error("private driver detail")
      }
      return calls.records?.[collection] ?? []
    },
    ...createStoredRecordOperations(storedRecords),
  }
}

it("reports an explicit unavailable state when MongoDB is not configured", async () => {
  const result = await prepareLedgerPersistence({
    env: {},
  })

  assert.equal(result.available, false, "Ledger persistence must not pretend MongoDB is available when its URI is absent.")
  assert.equal(result.code, "LEDGER_MONGODB_NOT_CONFIGURED", "The missing MongoDB configuration must have a stable diagnostic code.")
  const status = await result.getStorageStatus()
  assert.equal(status.state, "not_configured", "The health contract must distinguish missing configuration from a failed connection.")
  assert.equal(status.configured, false, "A missing URI must not be reported as configured.")
})

it("composes Ledger repositories over the configured provider-neutral MongoDB database", async () => {
  const database = createDatabaseDouble()
  const calls = []
  const result = await prepareLedgerPersistence({
    env: {
      HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017",
      HARVESTER_LEDGER_MONGODB_DATABASE: "coinzilla_test_ledger",
    },
    createDatabase: ({ provider }) => {
      calls.push(provider)
      return database
    },
    createMongoProvider: (options) => options,
  })

  assert.equal(result.available, true, "A healthy MongoDB connection must prepare Ledger persistence.")
  assert.equal(database.calls.connected, true, "The MongoDB provider must be connected before repositories are exposed.")
  assert.equal(calls[0].uri, "mongodb://localhost:27017", "The configured MongoDB URI must reach the provider adapter.")
  assert.equal(calls[0].databaseName, "coinzilla_test_ledger", "The Ledger database name must be configurable.")
  assert.equal(result.executionRepository.upsertExecution, undefined, "The compact Ledger composition must not expose permanent per-fill writes.")
  assert.equal(typeof result.executionRepository.listExecutions, "function", "Legacy execution records remain readable for migration diagnostics.")
  database.calls.records.ledger_positions = [{ id: "position-1" }]
  const status = await result.getStorageStatus()
  assert.equal(status.state, "connected", "A successful live read against compact Ledger collections must prove MongoDB is reachable.")
  assert.equal(status.databaseName, "coinzilla_test_ledger", "The health response must identify the selected database without exposing its URI.")
  assert.equal(status.collections.positions, true, "The health response must report actual compact position-record presence.")
  assert.equal(status.collections.orders, false, "An empty collection must be distinct from an unavailable database.")
  assert.equal(typeof status.latencyMs, "number", "The health response must include the measured probe latency.")
  await result.close()
  assert.equal(database.calls.closed, true, "Ledger persistence must expose an explicit resource close operation.")
})

it("keeps Harvester startup available when MongoDB connection fails", async () => {
  const database = createDatabaseDouble({
    connectError: Object.assign(new Error(
      "Connection failed for mongodb+srv://ledger-user:private-password@cluster.example/coinzilla?token=private-token",
    ), {
      code: "MONGO_UNAVAILABLE",
    }),
  })
  const result = await prepareLedgerPersistence({
    env: {
      HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017",
    },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
  })

  assert.equal(result.available, false, "A MongoDB outage must make Ledger explicitly unavailable without blocking Harvester.")
  assert.equal(result.code, "LEDGER_MONGODB_UNAVAILABLE", "The persistence failure must expose a stable safe Ledger error code instead of the provider-specific driver code.")
  assert.equal(database.calls.closed, true, "A failed MongoDB connection must close its partial resource.")
  const status = await result.getStorageStatus()
  assert.equal(status.state, "initialization_failed", "A failed initial connection must remain explicitly uninitialized.")
  assert.equal(status.errorCode, "LEDGER_MONGODB_UNAVAILABLE", "A safe stable code must be returned instead of the raw driver error.")
  assert.equal(status.failedOperation, "initialize", "Connection failures must identify the failed initialization stage.")
  assert.equal(status.diagnostic.errorName, "Error", "Initialization failures must retain their safe error type.")
  assert.equal(status.diagnostic.causeChain.some((entry) => entry.code === "MONGO_UNAVAILABLE"), true, "The provider cause code must remain actionable.")
  const serializedStatus = JSON.stringify(status)
  assert.equal(serializedStatus.includes("private-password"), false, "Initialization diagnostics must redact MongoDB URI credentials.")
  assert.equal(serializedStatus.includes("private-token"), false, "Initialization diagnostics must redact MongoDB URI query secrets.")
})


it("reports an unavailable health probe without exposing raw MongoDB errors", async () => {
  const database = createDatabaseDouble()
  database.calls.readFailure = "ledger_positions"
  database.calls.readFailureError = Object.assign(new Error(
    "MongoDB authentication failed for mongodb+srv://ledger-user:private-password@cluster.example/coinzilla?retryWrites=true&token=private-token",
    { cause: Object.assign(new Error("authentication rejected"), { code: "AUTH_FAILED" }) },
  ), { code: 13 })
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
  })

  const status = await result.getStorageStatus()
  assert.equal(status.state, "unavailable", "A failed round-trip probe must not report MongoDB connected.")
  assert.equal(status.errorCode, "LEDGER_MONGODB_HEALTH_CHECK_FAILED", "The health response must use a safe stable failure code.")
  assert.equal(status.failedOperation, "read-positions", "The health response must identify the failed collection operation.")
  assert.equal(status.diagnostic.errorName, "Error", "The health response must identify the underlying driver failure type.")
  assert.equal(status.diagnostic.causeChain.some((entry) => entry.message.includes("REDACTED_MONGODB_URI")), true, "The sanitized cause chain must retain a safe explanation of the failed URI operation.")
  assert.equal(status.diagnostic.causeChain.some((entry) => entry.code === "AUTH_FAILED"), true, "Nested driver causes and error codes must remain actionable.")
  const serializedStatus = JSON.stringify(status)
  assert.equal(serializedStatus.includes("private-password"), false, "MongoDB URI passwords must never reach the API DTO.")
  assert.equal(serializedStatus.includes("private-token"), false, "MongoDB URI query secrets must never reach the API DTO.")
})


it("bounds MongoDB health checks and reports timeouts as unavailable", async () => {
  const database = createDatabaseDouble()
  database.readMany = () => new Promise(() => {})
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
    healthCheckTimeoutMs: 5,
  })

  const status = await result.getStorageStatus()
  assert.equal(status.state, "unavailable", "A MongoDB health probe that exceeds its bound must not report connected.")
  assert.equal(status.errorCode, "LEDGER_MONGODB_HEALTH_CHECK_FAILED", "A health timeout must use the safe health-check error code.")
})

it("recovers the reported MongoDB state after a transient health-check failure", async () => {
  const database = createDatabaseDouble()
  database.calls.readFailure = "ledger_positions"
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
  })

  const unavailable = await result.getStorageStatus()
  database.calls.readFailure = null
  const connected = await result.getStorageStatus()

  assert.equal(unavailable.state, "unavailable", "A failed database read must be visible as unavailable.")
  assert.equal(connected.state, "connected", "A later successful round-trip must restore the connected state.")
})

it("preserves the original MongoDB connection failure and exposes safe diagnostics in the Ledger health response", async () => {
  const dnsFailure = Object.assign(new Error("SRV lookup failed for _mongodb._tcp.cluster0.example.com"), {
    code: "ESERVFAIL",
  })
  const providerFailure = Object.assign(new Error("MongoDB provider connection failed"), {
    code: "DB_PROVIDER_ERROR",
    cause: dnsFailure,
  })
  const database = createDatabaseDouble({ connectError: providerFailure })
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb+srv://user:secret@cluster0.example.com/ledger" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
  })

  assert.equal(result.cause, providerFailure, "The original provider failure and nested DNS cause must remain available for process diagnostics")
  const status = await result.getStorageStatus()
  assert.equal(status.errorCode, "LEDGER_MONGODB_UNAVAILABLE", "The health DTO must retain its stable safe error code")
  assert.ok(JSON.stringify(status).includes("SRV lookup failed"), "The health DTO must expose the actionable DNS cause chain without hiding the provider failure")
  assert.equal(JSON.stringify(status).includes("secret"), false, "The health DTO must never expose MongoDB credentials")
})


function createCrudProbeDatabase({ operations, records } = {}) {
  const database = createDatabaseDouble()
  database.create = async ({ collection, record }) => {
    operations.push(["create", collection, record.id])
    records.set(record.id, { ...record })
    return { ...record }
  }
  database.readOne = async ({ collection, id }) => {
    operations.push(["read", collection, id])
    return records.has(id) ? { ...records.get(id) } : null
  }
  database.update = async ({ collection, id, changes }) => {
    operations.push(["update", collection, id])
    const updated = {
      ...records.get(id),
      ...changes,
    }
    records.set(id, updated)
    return { ...updated }
  }
  database.delete = async ({ collection, id }) => {
    operations.push(["delete", collection, id])
    return records.delete(id)
  }
  return database
}

it("proves MongoDB CRUD with a disposable probe record and logs the successful round-trip", async () => {
  const records = new Map()
  const operations = []
  const logs = []
  const database = createCrudProbeDatabase({
    operations,
    records,
  })
  const logger = {
    info: (entry) => logs.push({
      level: "info",
      ...entry,
    }),
    error: (entry) => logs.push({
      level: "error",
      ...entry,
    }),
  }
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
    logger,
  })
  const status = await result.getStorageStatus()

  assert.equal(status.state, "connected", "A successful CRUD probe must report MongoDB connected.")
  assert.deepEqual(operations.map(([operation]) => operation),
    ["create", "read", "update", "read", "delete"],
    "The health probe must verify all CRUD operations in order.")
  assert.equal(operations[0][1], "ledger_health_probes",
    "Disposable health records must use an isolated collection.")
  assert.equal(records.size, 0, "A successful health probe must leave no synthetic record behind.")
  const successLog = logs.find((entry) =>
    entry.message === "Ledger MongoDB CRUD health probe succeeded")
  assert.equal(successLog.operation, "create-read-update-read-delete",
    "The success log must identify the CRUD round-trip that was verified.")
  assert.equal(successLog.probeCollection, "ledger_health_probes",
    "The success log must identify the isolated probe collection.")
  assert.deepEqual(successLog.collections, {
    positions: false,
    orders: false,
    positionRebuilds: false,
    syncCursors: false,
    syncStatuses: false,
  }, "The success log must include the observed compact Ledger collection-presence result.")
})


it("logs the failed CRUD operation with a redacted cause and still removes the probe record", async () => {
  const records = new Map()
  const operations = []
  const logs = []
  const database = createCrudProbeDatabase({
    operations,
    records,
  })
  database.update = async () => {
    operations.push(["update", "ledger_health_probes"])
    throw Object.assign(
      new Error("write failed for mongodb+srv://user:super-secret@cluster.example/ledger"),
      { code: "MONGO_WRITE_FAILED" },
    )
  }
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
    logger: {
      info: (entry) => logs.push(entry),
      error: (entry) => logs.push(entry),
    },
  })

  const status = await result.getStorageStatus()
  const failure = logs.find((entry) => entry.message === "Ledger MongoDB CRUD health probe failed")
  assert.equal(status.state, "unavailable", "A failed MongoDB update must make the health probe unavailable.")
  assert.ok(operations.some(([operation]) => operation === "delete"),
    "The health probe must attempt cleanup after an earlier CRUD failure.")
  assert.equal(records.size, 0, "A failed CRUD step must not leave its disposable record behind when cleanup succeeds.")
  assert.equal(failure.operation, "update", "The error log must identify the exact failed CRUD operation.")
  assert.ok(JSON.stringify(failure).includes("MONGO_WRITE_FAILED"),
    "The error log must retain the provider's stable failure code in its cause chain.")
  assert.equal(JSON.stringify(failure).includes("super-secret"), false,
    "The error log must redact credentials embedded in a MongoDB URI.")
})

it("logs cleanup failure and preserves both the probe and cleanup causes", async () => {
  const records = new Map()
  const operations = []
  const logs = []
  const database = createCrudProbeDatabase({
    operations,
    records,
  })
  database.update = async () => {
    operations.push(["update", "ledger_health_probes"])
    throw Object.assign(new Error("update denied"), { code: "MONGO_UPDATE_DENIED" })
  }
  database.delete = async () => {
    operations.push(["delete", "ledger_health_probes"])
    throw Object.assign(new Error("delete denied"), { code: "MONGO_DELETE_DENIED" })
  }
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
    logger: {
      info: (entry) => logs.push(entry),
      error: (entry) => logs.push(entry),
    },
  })

  const status = await result.getStorageStatus()
  const failure = logs.find((entry) => entry.message === "Ledger MongoDB CRUD health probe failed")
  assert.equal(status.state, "unavailable", "A cleanup failure must not report MongoDB health as successful.")
  assert.equal(operations.at(-1)[0], "delete", "The probe must attempt deletion after verifying the record.")
  assert.equal(records.size, 1, "A failed delete must remain visible as a cleanup failure instead of being reported as cleaned.")
  assert.equal(failure.operation, "delete", "The error log must identify the cleanup operation that failed.")
  assert.equal(failure.errorCode, "LEDGER_MONGODB_HEALTH_PROBE_CLEANUP_FAILED",
    "Cleanup failures must have a stable structured error code.")
  assert.ok(JSON.stringify(failure).includes("MONGO_UPDATE_DENIED"),
    "The error log must preserve the original CRUD provider cause.")
  assert.ok(JSON.stringify(failure).includes("MONGO_DELETE_DENIED"),
    "The error log must also preserve the cleanup provider cause.")
})


it("attempts cleanup when a CRUD operation exceeds the health deadline", async () => {
  const records = new Map()
  const operations = []
  const database = createCrudProbeDatabase({
    operations,
    records,
  })
  database.readOne = async () => {
    operations.push(["read", "ledger_health_probes"])
    return new Promise(() => {})
  }
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
    healthCheckTimeoutMs: 5,
    logger: {
      info() {},
      error() {},
    },
  })

  const status = await result.getStorageStatus()
  assert.equal(status.state, "unavailable", "A CRUD operation that exceeds the shared health deadline must fail the probe.")
  assert.equal(operations.at(-1)[0], "delete",
    "The probe must attempt bounded cleanup even after an earlier CRUD operation times out.")
  assert.equal(records.size, 0, "The timed-out probe must not leave a record when cleanup succeeds.")
})


it("cleans up a record when MongoDB create returns an invalid stored representation", async () => {
  const records = new Map()
  const operations = []
  const database = createCrudProbeDatabase({
    operations,
    records,
  })
  database.create = async ({ collection, record }) => {
    operations.push(["create", collection, record.id])
    records.set(record.id, { ...record })
    return {
      id: record.id,
      status: "invalid",
    }
  }
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
    logger: {
      info() {},
      error() {},
    },
  })

  const status = await result.getStorageStatus()
  assert.equal(status.state, "unavailable", "An invalid create response must fail the health probe.")
  assert.equal(operations.at(-1)[0], "delete",
    "A record created before response validation must still be deleted.")
  assert.equal(records.size, 0, "Invalid create responses must not leave dummy data behind.")
})

it("allows bounded MongoDB cleanup to complete when Atlas write latency exceeds 500ms", async () => {
  const records = new Map()
  const operations = []
  const database = createCrudProbeDatabase({
    operations,
    records,
  })
  const deleteRecord = database.delete
  database.delete = async (input) => {
    await new Promise((resolve) => setTimeout(resolve, 600))
    return deleteRecord(input)
  }
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
  })

  const status = await result.getStorageStatus()
  assert.equal(status.state, "connected", "A successful delete taking longer than the old 500ms cleanup limit must not be misreported as a MongoDB outage.")
  assert.equal(records.size, 0, "The delayed cleanup must still remove the disposable health record.")
  assert.equal(operations.at(-1)[0], "delete", "The successful probe must finish by deleting its disposable record.")
})

it("closes a partially initialized Ledger database through the persistence lifecycle", async () => {
  const calls = { connected: false,
closed: false }
  const database = {
    state: "open",
    async connect() {
      calls.connected = true
    },
    async close() {
      calls.closed = true
      this.state = "closed"
    },
  }
  const result = await prepareLedgerPersistence({
    env: { HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017" },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
    logger: { info() {},
error() {} },
  })
  assert.equal(calls.connected, true)
  assert.equal(calls.closed, true)
  assert.equal(result.available, false)
  assert.equal(result.state, "initialization_failed")
})


it("reports resource cleanup failures instead of resolving a successful close", async () => {
  const database = createDatabaseDouble()
  database.close = async () => {
    throw new Error("database close failed")
  }
  const result = await prepareLedgerPersistence({
    env: {
      HARVESTER_LEDGER_MONGODB_URI: "mongodb://localhost:27017",
    },
    createDatabase: () => database,
    createMongoProvider: () => ({}),
  })

  assert.equal(result.available, true)
  await assert.rejects(
    result.close(),
    (error) => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 1)
      assert.equal(error.errors[0].message, "database close failed")
      return true
    },
  )
})
