import { PersistenceConfigurationError } from "./persistence-config.js"

export const HARVESTER_PERSISTENCE_CAPABILITIES = Object.freeze({
  sqlite: Object.freeze({
    recordCrud: true,
    uniqueRecordIdentity: true,
    atomicWrites: true,
    transactions: true,
    idempotentOperations: false,
    readAfterWrite: true,
    consistentReads: true,
    crashConsistency: true,
    recoveryReplay: false,
    persistenceHealth: true,
    gracefulClose: true,
    relationalMigrations: true,
    transactionalMigrations: true,
    durableAppend: false,
    orderedAppend: false,
    verifiedCheckpoint: false,
  }),
  mongodb: Object.freeze({
    recordCrud: true,
    uniqueRecordIdentity: true,
    atomicWrites: true,
    transactions: false,
    idempotentOperations: false,
    readAfterWrite: true,
    consistentReads: true,
    crashConsistency: false,
    recoveryReplay: false,
    persistenceHealth: true,
    gracefulClose: true,
    relationalMigrations: false,
    transactionalMigrations: false,
    durableAppend: false,
    orderedAppend: false,
    verifiedCheckpoint: false,
  }),
  jsonl: Object.freeze({
    recordCrud: false,
    uniqueRecordIdentity: false,
    atomicWrites: false,
    transactions: false,
    idempotentOperations: false,
    readAfterWrite: false,
    consistentReads: true,
    crashConsistency: true,
    recoveryReplay: true,
    persistenceHealth: true,
    gracefulClose: true,
    relationalMigrations: false,
    transactionalMigrations: false,
    durableAppend: true,
    orderedAppend: true,
    verifiedCheckpoint: true,
  }),
})

export const HARVESTER_PERSISTENCE_REQUIREMENTS = Object.freeze({
  tradingHistory: Object.freeze([
    "recordCrud",
    "uniqueRecordIdentity",
    "atomicWrites",
    "readAfterWrite",
    "consistentReads",
    "persistenceHealth",
    "gracefulClose",
    "relationalMigrations",
    "transactionalMigrations",
  ]),
  ledger: Object.freeze([
    "recordCrud",
    "uniqueRecordIdentity",
    "atomicWrites",
    "readAfterWrite",
    "consistentReads",
    "persistenceHealth",
    "gracefulClose",
  ]),
  operationalState: Object.freeze([
    "durableAppend",
    "orderedAppend",
    "verifiedCheckpoint",
    "recoveryReplay",
    "crashConsistency",
    "persistenceHealth",
    "gracefulClose",
  ]),
})

/**
 * Reject an adapter that cannot satisfy the selected persistence responsibility.
 *
 * @param {{profileName: string, providerName: string}} input
 * @returns {Readonly<object>}
 */
export function assertHarvesterPersistenceCapabilities({ profileName, providerName } = {}) {
  const requirements = HARVESTER_PERSISTENCE_REQUIREMENTS[profileName]
  const capabilities = HARVESTER_PERSISTENCE_CAPABILITIES[providerName]
  if (!requirements || !capabilities) {
    throw new PersistenceConfigurationError(
      `Unknown persistence profile/provider combination: ${profileName}/${providerName}.`,
      { code: "HARVESTER_PERSISTENCE_CAPABILITY_UNKNOWN",
profile: profileName },
    )
  }
  const missing = requirements.filter((capability) => capabilities[capability] !== true)
  if (missing.length > 0) {
    throw new PersistenceConfigurationError(
      `Provider "${providerName}" cannot satisfy "${profileName}"; missing capabilities: ${missing.join(", ")}.`,
      { code: "HARVESTER_PERSISTENCE_CAPABILITY_UNSUPPORTED",
profile: profileName },
    )
  }
  return capabilities
}
