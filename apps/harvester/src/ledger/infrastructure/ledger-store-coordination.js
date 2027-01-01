import { createLedgerExecutionRepository } from "./ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "./ledger-history-repositories.js"
import { createLedgerStorageStatusReader } from "./prepare-ledger-persistence.js"
import { createProjectionConvergenceReader } from "./ledger-projection-convergence.js"
import {
  createCompositeCursorRepository,
  createCompositeExecutionRepository,
  createCompositeOrderRepository,
} from "./ledger-composite-repositories.js"

const DEFAULT_SQLITE_HEALTH_TIMEOUT_MS = 4_000

function createNotConfiguredStatus({ provider } = {}) {
  return Object.freeze({
    state: "not_configured",
    configured: false,
    provider,
    databaseName: null,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    collections: null,
    errorCode: null,
  })
}

function resolveStoreHealthState({ configured, connected } = {}) {
  if (configured.length === 0 || connected.length === 0) {
    return "unavailable"
  }
  return connected.length === configured.length ? "connected" : "degraded"
}

function createUnavailableRequiredStoreStatus({ provider, databaseName } = {}) {
  return Object.freeze({
    state: "unavailable",
    configured: true,
    provider,
    databaseName: databaseName ?? null,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    collections: null,
    errorCode: "LEDGER_REQUIRED_STORE_UNAVAILABLE",
    failedOperation: "initialize",
    diagnostic: null,
  })
}

function createStoreStatusReader({ ledgerPersistence, orderHistoryPersistence, sqliteStatusReader, requiredStores = [] } = {}) {
  return async function getStorageStatus() {
    const [mongodb, sqlite] = await Promise.all([
      ledgerPersistence?.getStorageStatus?.()
        ?? (requiredStores.includes("mongodb")
          ? createUnavailableRequiredStoreStatus({
            provider: "mongodb",
            databaseName: ledgerPersistence?.databaseName,
          })
          : createNotConfiguredStatus({ provider: "mongodb" })),
      sqliteStatusReader
        ? sqliteStatusReader()
        : orderHistoryPersistence?.getStorageStatus?.()
          ?? (requiredStores.includes("sqlite")
            ? createUnavailableRequiredStoreStatus({
              provider: "sqlite",
              databaseName: orderHistoryPersistence?.databaseName,
            })
            : createNotConfiguredStatus({ provider: "sqlite" })),
    ])
    const configured = [mongodb, sqlite].filter((status) => status.configured === true)
    const connected = configured.filter((status) => status.state === "connected")
    return Object.freeze({
      state: resolveStoreHealthState({
        configured,
        connected,
      }),
      stores: Object.freeze({
        mongodb,
        sqlite,
      }),
      configuredStoreCount: configured.length,
      connectedStoreCount: connected.length,
    })
  }
}

function createStores({ ledgerPersistence, orderHistoryPersistence, logger, requiredStores } = {}) {
  const stores = []
  if (requiredStores.includes("mongodb")
    && ledgerPersistence?.available === true
    && ledgerPersistence.positionRepository
    && ledgerPersistence.orderRepository
    && ledgerPersistence.cursorRepository
    && ledgerPersistence.executionRepository) {
    stores.push({
      name: "mongodb",
      ...ledgerPersistence,
    })
  }
  const database = requiredStores.includes("sqlite") ? orderHistoryPersistence?.database : null
  if (database && database.state !== "closed" && typeof database.create === "function") {
    const repositories = createLedgerHistoryRepositories({ database })
    const sqliteExecutionRepository = createLedgerExecutionRepository({ database })
    const sqliteStatusReader = createLedgerStorageStatusReader({
      database,
      databaseName: orderHistoryPersistence.databaseName ?? "harvester.db",
      timeoutMs: DEFAULT_SQLITE_HEALTH_TIMEOUT_MS,
      logger,
      providerName: "sqlite",
      required: false,
    })
    stores.push({
      name: "sqlite",
      executionRepository: sqliteExecutionRepository,
      orderRepository: repositories.orderRepository,
      cursorRepository: repositories.cursorRepository,
      positionRepository: repositories.positionRepository,
      getStorageStatus: sqliteStatusReader,
    })
  }
  return stores
}

function resolveCoordinatorStoreHealthState({ status, stores, missingRequiredStores } = {}) {
  if (missingRequiredStores.length === 0) {
    return status.state
  }
  return stores.length > 0 ? "degraded" : "unavailable"
}

function assertRequiredStoreConfiguration({ requiredStores } = {}) {
  const validStores = Array.isArray(requiredStores)
    && requiredStores.every((name) => ["mongodb", "sqlite"].includes(name))
    && new Set(requiredStores).size === requiredStores.length
  if (!validStores) {
    throw new TypeError("Ledger store requirements must contain unique mongodb/sqlite store names")
  }
}

function resolveMissingRequiredStores({ requiredStores, stores } = {}) {
  return requiredStores.filter((name) => !stores.some((store) => store.name === name))
}

function createCoordinatorStorageStatusReader({
  baseStatusReader,
  requiredStores,
  missingRequiredStores,
  stores,
} = {}) {
  return async function getStorageStatus(input) {
    const status = await baseStatusReader(input)
    return Object.freeze({
      ...status,
      requiredStores: Object.freeze([...requiredStores]),
      missingRequiredStores: Object.freeze([...missingRequiredStores]),
      state: resolveCoordinatorStoreHealthState({
        status,
        stores,
        missingRequiredStores,
      }),
    })
  }
}

function createUnavailableStoreCoordinator({ missingRequiredStores, getStorageStatus } = {}) {
  return Object.freeze({
    available: false,
    code: missingRequiredStores.length > 0
      ? "LEDGER_REQUIRED_STORE_UNAVAILABLE"
      : "LEDGER_STORES_DISABLED",
    missingRequiredStores: Object.freeze([...missingRequiredStores]),
    getStorageStatus,
  })
}

function createAvailableStoreCoordinator({ stores, requiredStores, missingRequiredStores, getStorageStatus } = {}) {
  const primary = stores.find((store) => store.name === "mongodb") ?? stores[0]
  const positionRepositories = stores.map((store) => store.positionRepository)
  const orderRepository = createCompositeOrderRepository({ stores })
  const cursorRepository = createCompositeCursorRepository({
    stores,
    orderRepository,
  })
  return Object.freeze({
    available: true,
    code: missingRequiredStores.length > 0 ? "LEDGER_REQUIRED_STORE_UNAVAILABLE" : null,
    stores: Object.freeze(stores),
    requiredStores: Object.freeze([...requiredStores]),
    missingRequiredStores: Object.freeze([...missingRequiredStores]),
    positionRepositories: Object.freeze(positionRepositories),
    positionRepository: primary.positionRepository,
    executionRepository: createCompositeExecutionRepository({
      stores,
      primary,
    }),
    orderRepository,
    cursorRepository,
    getStorageStatus,
    getProjectionConvergence: createProjectionConvergenceReader({ stores }),
  })
}

export function createLedgerStoreCoordinator({
  ledgerPersistence,
  orderHistoryPersistence,
  requiredStores = ["mongodb"],
  logger,
} = {}) {
  assertRequiredStoreConfiguration({ requiredStores })
  const stores = createStores({
    ledgerPersistence,
    orderHistoryPersistence,
    requiredStores,
    logger,
  })
  const missingRequiredStores = resolveMissingRequiredStores({
    requiredStores,
    stores,
  })
  const baseStatusReader = createStoreStatusReader({
    ledgerPersistence: requiredStores.includes("mongodb") ? ledgerPersistence : null,
    orderHistoryPersistence: requiredStores.includes("sqlite") ? orderHistoryPersistence : null,
    sqliteStatusReader: stores.find((store) => store.name === "sqlite")?.getStorageStatus,
    requiredStores,
  })
  const getStorageStatus = createCoordinatorStorageStatusReader({
    baseStatusReader,
    requiredStores,
    missingRequiredStores,
    stores,
  })
  if (stores.length === 0) {
    return createUnavailableStoreCoordinator({
      missingRequiredStores,
      getStorageStatus,
    })
  }
  return createAvailableStoreCoordinator({
    stores,
    requiredStores,
    missingRequiredStores,
    getStorageStatus,
  })
}
