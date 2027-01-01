import { randomUUID } from "node:crypto"

import {
  createHealthProbeFailure,
  HEALTH_COLLECTION,
  throwHealthProbeFailures,
} from "./ledger-storage-health-errors.js"

const HEALTH_CLEANUP_TIMEOUT_MS = 4_000
const LEDGER_COLLECTIONS = Object.freeze([
  ["orders", "ledger_orders"],
  ["positions", "ledger_positions"],
  ["positionRebuilds", "ledger_position_rebuilds"],
  ["syncCursors", "ledger_history_sync_cursors"],
  ["syncStatuses", "ledger_sync_status"],
])

function createHealthProbeRecord({ id, providerName = "mongodb" } = {}) {
  return {
    id,
    kind: `ledger-${providerName}-health-probe`,
    status: "created",
    createdAt: new Date().toISOString(),
  }
}

async function createHealthProbeRecordInDatabase({ database, record } = {}) {
  return database.create({
    collection: HEALTH_COLLECTION,
    record,
  })
}

async function verifyCreatedHealthProbeRecord({ database, id } = {}) {
  const stored = await database.readOne({
    collection: HEALTH_COLLECTION,
    id,
  })
  if (stored?.id !== id || stored.status !== "created") {
    throw new TypeError("Ledger storage health probe could not read its created record")
  }
}

async function updateHealthProbeRecord({ database, id } = {}) {
  const updated = await database.update({
    collection: HEALTH_COLLECTION,
    id,
    changes: {
      status: "updated",
      updatedAt: new Date().toISOString(),
    },
  })
  if (updated?.id !== id || updated.status !== "updated") {
    throw new TypeError("Ledger storage health probe update returned an invalid record")
  }
}

async function verifyUpdatedHealthProbeRecord({ database, id } = {}) {
  const stored = await database.readOne({
    collection: HEALTH_COLLECTION,
    id,
  })
  if (stored?.id !== id || stored.status !== "updated") {
    throw new TypeError("Ledger storage health probe could not verify its updated record")
  }
}

function createHealthOperationTimeoutError(operation) {
  const error = new Error(`Ledger storage health probe ${operation} operation timed out`)
  error.operation = operation
  return error
}

async function runBoundedOperation({ operation, action, deadline, timeoutMs } = {}) {
  const remainingMs = timeoutMs ?? Math.max(0, deadline - Date.now())
  if (remainingMs <= 0) {
    throw createHealthOperationTimeoutError(operation)
  }
  let timeout
  try {
    return await Promise.race([
      Promise.resolve().then(action),
      new Promise((...callbacks) => {
        const [, reject] = callbacks
        timeout = setTimeout(
          () => reject(createHealthOperationTimeoutError(operation)),
          remainingMs,
        )
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

async function deleteHealthProbeRecord({ database, id, created } = {}) {
  const deleted = await database.delete({
    collection: HEALTH_COLLECTION,
    id,
  })
  if (created && deleted !== true) {
    throw new Error("Ledger storage health probe record was not removed during cleanup")
  }
}



async function executeRemainingCrudProbeSteps({ database, id, deadline, onOperation } = {}) {
  const steps = [
    {
      operation: "read",
      action: () => verifyCreatedHealthProbeRecord({
        database,
        id,
      }),
    },
    {
      operation: "update",
      action: () => updateHealthProbeRecord({
        database,
        id,
      }),
    },
    {
      operation: "read-after-update",
      action: () => verifyUpdatedHealthProbeRecord({
        database,
        id,
      }),
    },
  ]
  for (const step of steps) {
    onOperation(step.operation)
    await runBoundedOperation({
      ...step,
      deadline,
    })
  }
}

async function cleanupHealthProbeRecord({ database, id, created } = {}) {
  await runBoundedOperation({
    operation: "delete",
    timeoutMs: HEALTH_CLEANUP_TIMEOUT_MS,
    action: () => deleteHealthProbeRecord({
      database,
      id,
      created,
    }),
  })
}



async function runCrudProbe({ database, deadline, onOperation, providerName = "mongodb" } = {}) {
  const id = `ledger-health-${randomUUID()}`
  let created = false
  let probeError
  let cleanupError
  let operation = "create"
  const reportOperation = (nextOperation) => {
    operation = nextOperation
    onOperation(operation)
  }
  try {
    reportOperation("create")
    const createdRecord = await runBoundedOperation({
      operation: "create",
      deadline,
      action: () => createHealthProbeRecordInDatabase({
        database,
        record: createHealthProbeRecord({
          id,
          providerName,
        }),
      }),
    })
    created = true
    if (createdRecord?.id !== id || createdRecord.status !== "created") {
      throw new TypeError("Ledger storage health probe create returned an invalid record")
    }
    await executeRemainingCrudProbeSteps({
      database,
      id,
      deadline,
      onOperation: reportOperation,
    })
  } catch (cause) {
    probeError = createHealthProbeFailure({
      operation: cause?.operation ?? operation,
      cause,
      providerName,
    })
  } finally {
    try {
      reportOperation("delete")
      await cleanupHealthProbeRecord({
        database,
        id,
        created,
      })
    } catch (cause) {
      cleanupError = createHealthProbeFailure({
        operation: "delete",
        cause,
        providerName,
      })
    }
  }
  throwHealthProbeFailures({ probeError,
cleanupError,
providerName })
}

async function readLedgerCollectionPresence({ database, deadline, onOperation } = {}) {
  const collections = []
  for (const [name, collection] of LEDGER_COLLECTIONS) {
    const operation = `read-${name}`
    onOperation(operation)
    const records = await runBoundedOperation({
      operation,
      deadline,
      action: () => database.readMany({
        collection,
        query: { limit: 1 },
      }),
    })
    if (!Array.isArray(records)) {
      throw new TypeError("Ledger storage health probe returned an invalid collection result")
    }
    collections.push([name, records.length > 0])
  }
  return Object.freeze(Object.fromEntries(collections))
}

export async function runStorageHealthProbe({ database, deadline, providerName, onOperation }) {
  await runCrudProbe({
    database,
    deadline,
    providerName,
    onOperation,
  })
  return readLedgerCollectionPresence({
    database,
    deadline,
    onOperation,
  })
}
