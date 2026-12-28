import { toResult } from "@coinzilla/utils"
import {
  createOperationalStateStoreContext,
  createOperationalStateStoreCoordination,
  createOperationalStateStoreVerifier,
} from "./file-store-context.js"
import {
  createOperationalStateStoreInitializeIfEmpty,
  createOperationalStateStoreInitializer,
} from "./file-store-initialization.js"
import { createOperationalStateStoreAppender } from "./file-store-append.js"

function createOperationalStateStoreVerificationOperation({
  store,
  serialize,
  assertStoreWritable,
  syncStreams,
  verifyState,
}) {
  return () => serialize(async () => {
    try {
      assertStoreWritable()
      await syncStreams()
      const state = await verifyState()
      return toResult({
        data: {
          valid: true,
          durableWriteSupported: true,
          recordCount: state.records.length,
          lastCommittedSequence: state.manifest.sequence,
          lastCommittedDigest: state.manifest.lastCommittedDigest,
        },
      })
    } catch (error) {
      if (error.code !== "ENOENT") {
        if (!error.code) {
          error.code = "DURABLE_FACTS_INTEGRITY_FAILED"
        }
        store.writeBlocked = error
      }
      return toResult({ error })
    }
  })
}

function createOperationalStateStoreReadAllOperation({
  store,
  serialize,
  assertStoreWritable,
  syncStreams,
  verifyState,
}) {
  return () => serialize(async () => {
    try {
      assertStoreWritable()
      await syncStreams()
      const state = await verifyState()
      return toResult({
        data: {
          records: Object.freeze([...state.records]),
          durableWriteSupported: true,
          lastCommittedSequence: state.manifest.sequence,
          lastCommittedDigest: state.manifest.lastCommittedDigest,
        },
      })
    } catch (error) {
      if (error.code !== "ENOENT") {
        if (!error.code) {
          error.code = "DURABLE_FACTS_INTEGRITY_FAILED"
        }
        store.writeBlocked = error
      }
      return toResult({ error })
    }
  })
}

function createOperationalStateStoreOperations({ store }) {
  const coordination = createOperationalStateStoreCoordination({ store })
  const verifyState = createOperationalStateStoreVerifier({ store })
  const initialize = createOperationalStateStoreInitializer({ store,
...coordination,
verifyState })
  const initializeIfEmpty = createOperationalStateStoreInitializeIfEmpty({ store,
...coordination,
verifyState })
  const append = createOperationalStateStoreAppender({ store,
...coordination,
verifyState })
  const verify = createOperationalStateStoreVerificationOperation({ store,
...coordination,
verifyState })
  const readAll = createOperationalStateStoreReadAllOperation({ store,
...coordination,
verifyState })
  return Object.freeze({
    runtimeSessionId: store.runtimeSessionId,
    initialize,
    initializeIfEmpty,
    append,
    verify,
    readAll,
  })
}

export function createFileOperationalStateStore(options = {}) {
  const store = createOperationalStateStoreContext(options)
  return createOperationalStateStoreOperations({ store })
}
