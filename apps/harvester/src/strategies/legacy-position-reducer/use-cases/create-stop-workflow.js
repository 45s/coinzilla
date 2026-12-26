import { createHash } from "node:crypto"
import { ensure, toResult } from "@coinzilla/utils"
import {
  createLegacyPositionReducerStopDecision,
  createLegacyPositionReducerStopState,
  latchLegacyPositionReducerStop,
} from "../domain/stop-decision.js"
import {
  isLegacyPositionReducerStopBlocker,
  LEGACY_POSITION_REDUCER_STOP_PRODUCER,
  LEGACY_POSITION_REDUCER_STOP_REASON,
  validateLegacyPositionReducerStopRaised,
} from "../domain/stop-safety-blocker.js"
import { recordSafetyBlockerRaised } from "../../../use-cases/record-safety-control-facts.js"
import { resolveLegacyPositionReducerStop } from "./resolve-stop.js"


function validateOperationalStateStore({ operationalStateStore } = {}) {
  ensure.object({
    value: operationalStateStore,
    name: "operationalStateStore",
    errMsg: "Legacy Position Reducer STOP workflow requires Operational State Store append/read capabilities",
  })
  ensure.function({
    value: operationalStateStore.append,
    name: "operationalStateStore.append",
    errMsg: "Legacy Position Reducer STOP workflow requires Operational State Store append/read capabilities",
  })
  ensure.function({
    value: operationalStateStore.readAll,
    name: "operationalStateStore.readAll",
    errMsg: "Legacy Position Reducer STOP workflow requires Operational State Store append/read capabilities",
  })
}

function resolveActiveLegacyPositionReducerBlocker({ records } = {}) {
  ensure.array({
    value: records,
    name: "records",
    errMsg: "Operational State Store records must be an array",
  })
  const resolvedBlockerIds = new Set(records
    .filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED")
    .map((record) => record.data?.blockerId))
  const activeBlockers = records.filter((record) =>
    record.factType === "SAFETY_BLOCKER_RAISED" &&
    record.data?.scope === "ACCOUNT" &&
    isLegacyPositionReducerStopBlocker(record) &&
    !resolvedBlockerIds.has(record.data?.blockerId)
  )
  if (activeBlockers.length > 1) {
    throw new Error("Multiple unresolved Legacy Position Reducer STOP blockers require manual reconciliation")
  }
  return activeBlockers[0]
}

function createRestoredStopState({ blocker } = {}) {
  if (!blocker) {
    return createLegacyPositionReducerStopState()
  }
  const reasonCode = blocker.data?.reason ?? "UNKNOWN_PERSISTED_STOP_REASON"
  const decision = createLegacyPositionReducerStopDecision({
    explanation: `A persisted Legacy Position Reducer safety blocker ${reasonCode} requires reconciliation and operator review.`,
  })
  return latchLegacyPositionReducerStop({
    state: createLegacyPositionReducerStopState(),
    decision,
  })
}

function normalizeOrderIdentity({ orderIdentity } = {}) {
  if (orderIdentity === undefined) {
    return null
  }
  ensure.object({
    value: orderIdentity,
    name: "orderIdentity",
    errMsg: "Legacy Position Reducer STOP evidence requires a canonical order identity",
  })
  ensure.nonEmptyString({
    value: orderIdentity.clientOrderId,
    name: "orderIdentity.clientOrderId",
    errMsg: "Legacy Position Reducer STOP evidence requires a canonical order identity",
  })
  if (orderIdentity.brokerOrderId !== undefined) {
    ensure.nonEmptyString({
      value: orderIdentity.brokerOrderId,
      name: "orderIdentity.brokerOrderId",
      errMsg: "Legacy Position Reducer STOP evidence requires a canonical order identity",
    })
  }
  return Object.freeze({
    clientOrderId: orderIdentity.clientOrderId,
    ...(orderIdentity.brokerOrderId === undefined
      ? {}
      : { brokerOrderId: orderIdentity.brokerOrderId }),
  })
}

function createStopEvidenceDigest({ explanation, orderIdentity } = {}) {
  return createHash("sha256")
    .update(JSON.stringify({
      reason: LEGACY_POSITION_REDUCER_STOP_REASON,
      explanation,
      orderIdentity,
    }))
    .digest("hex")
}

async function persistLegacyPositionReducerBlocker({
  operationalStateStore,
  explanation,
  orderIdentity,
} = {}) {
  const evidenceDigest = createStopEvidenceDigest({
    explanation,
    orderIdentity,
  })
  return recordSafetyBlockerRaised({
    operationalStateStore,
    producer: LEGACY_POSITION_REDUCER_STOP_PRODUCER,
    scope: "ACCOUNT",
    reason: LEGACY_POSITION_REDUCER_STOP_REASON,
    evidenceDigest,
    validateProducerReason: validateLegacyPositionReducerStopRaised,
  })
}

async function persistStopLatch({
  operationalStateStore,
  explanation,
  orderIdentity,
  current,
  setStopSnapshot,
  setSellAdmissionBlocked,
} = {}) {
  const decision = createLegacyPositionReducerStopDecision({ explanation })
  const normalizedIdentity = normalizeOrderIdentity({ orderIdentity })
  const persisted = await persistLegacyPositionReducerBlocker({
    operationalStateStore,
    explanation,
    orderIdentity: normalizedIdentity,
  })
  if (persisted?.ok !== true || persisted.data?.durable !== true) {
    return persisted?.ok === false
      ? persisted
      : toResult({
          error: new Error("Legacy Position Reducer STOP blocker was not durably acknowledged"),
        })
  }
  const stopState = latchLegacyPositionReducerStop({
    state: current.stopState,
    decision,
  })
  const { blockerId } = persisted.data.record.data
  setStopSnapshot({
    stopState,
    blockerId,
  })
  setSellAdmissionBlocked(false)
  return toResult({
    data: {
      durable: true,
      duplicate: persisted.data.duplicate === true,
      stopState,
      blockerId,
      record: persisted.data.record,
    },
  })
}

function createStopLatch({
  operationalStateStore,
  getStopSnapshot,
  setStopSnapshot,
  setBuyAdmissionBlocked,
  setBuyAdmissionBlockReason,
  setSellAdmissionBlocked,
  setSellAdmissionBlockReason,
  setRequiresControlledRestart,
} = {}) {
  let pendingLatch = null
  return async ({ explanation, orderIdentity } = {}) => {
    const current = getStopSnapshot()
    if (current.stopState.status === "STOPPED") {
      return toResult({
        data: {
          durable: true,
          duplicate: true,
          stopState: current.stopState,
          blockerId: current.blockerId,
        },
      })
    }
    if (pendingLatch) {
      return pendingLatch
    }
    setRequiresControlledRestart(false)
    setBuyAdmissionBlockReason(explanation)
    setBuyAdmissionBlocked(true)
    setSellAdmissionBlockReason("A durable STOP latch is pending; SELL admission remains closed until the safety decision is persisted.")
    setSellAdmissionBlocked(true)
    pendingLatch = persistStopLatch({
      operationalStateStore,
      explanation,
      orderIdentity,
      current,
      setStopSnapshot,
      setSellAdmissionBlocked,
    })
    try {
      return await pendingLatch
    } finally {
      pendingLatch = null
    }
  }
}


function createStopResolver({
  operationalStateStore,
  getStopSnapshot,
  setStopSnapshot,
  setBuyAdmissionBlocked,
  setBuyAdmissionBlockReason,
  setSellAdmissionBlocked,
  setSellAdmissionBlockReason,
  setRequiresControlledRestart,
  isAuthenticatedLocalOperatorIdentity,
  now,
} = {}) {
  return async (evidence = {}) => {
    const current = getStopSnapshot()
    if (current.stopState.status !== "STOPPED" || !current.blockerId) {
      return toResult({ error: new Error("Legacy Position Reducer has no persisted STOP blocker to resolve") })
    }
    const result = await resolveLegacyPositionReducerStop({
      ...evidence,
      operationalStateStore,
      blockerId: current.blockerId,
      stopState: current.stopState,
      isAuthenticatedLocalOperatorIdentity,
      now,
    })
    if (result.ok) {
      setStopSnapshot({
        stopState: result.data.stopState,
        blockerId: null,
      })
      setBuyAdmissionBlocked(true)
      setSellAdmissionBlocked(true)
      const restartReason = "The STOP blocker was resolved, but a controlled restart is required before new BUY or SELL orders can be admitted."
      setBuyAdmissionBlockReason(restartReason)
      setSellAdmissionBlockReason(restartReason)
      setRequiresControlledRestart(true)
    }
    return result
  }
}


function createLegacyPositionReducerStopWorkflowApi({
  operationalStateStore,
  getStopSnapshot,
  setStopSnapshot,
  setBuyAdmissionBlocked,
  setBuyAdmissionBlockReason,
  setSellAdmissionBlocked,
  setSellAdmissionBlockReason,
  setRequiresControlledRestart,
  getBuyAdmissionBlocked,
  getBuyAdmissionBlockReason,
  getSellAdmissionBlocked,
  getSellAdmissionBlockReason,
  getRequiresControlledRestart,
  isAuthenticatedLocalOperatorIdentity,
  now,
}) {
  return Object.freeze({
    latch: createStopLatch({
      operationalStateStore,
      getStopSnapshot,
      setStopSnapshot,
      setBuyAdmissionBlocked,
      setBuyAdmissionBlockReason,
      setSellAdmissionBlocked,
      setSellAdmissionBlockReason,
      setRequiresControlledRestart,
    }),
    resolve: createStopResolver({
      operationalStateStore,
      getStopSnapshot,
      setStopSnapshot,
      setBuyAdmissionBlocked,
      setBuyAdmissionBlockReason,
      setSellAdmissionBlocked,
      setSellAdmissionBlockReason,
      setRequiresControlledRestart,
      isAuthenticatedLocalOperatorIdentity,
      now,
    }),
    getStopState: () => getStopSnapshot().stopState,
    getState: () => getStopSnapshot().stopState,
    getBlockerId: () => getStopSnapshot().blockerId,
    isBuyAdmissionBlocked: getBuyAdmissionBlocked,
    getBuyAdmissionBlockReason,
    isSellAdmissionBlocked: getSellAdmissionBlocked,
    getSellAdmissionBlockReason,
    requiresControlledRestart: getRequiresControlledRestart,
  })
}

function createLegacyPositionReducerStopWorkflowState({ blocker }) {
  const initialStopState = createRestoredStopState({ blocker })
  let snapshot = {
    stopState: initialStopState,
    blockerId: blocker?.data?.blockerId ?? null,
  }
  let buyAdmissionBlocked = Boolean(blocker)
  let buyAdmissionBlockReason = initialStopState.decision?.explanation ?? null
  let sellAdmissionBlocked = false
  let sellAdmissionBlockReason = null
  let requiresControlledRestart = false
  const getStopSnapshot = () => snapshot
  const setStopSnapshot = (next) => {
    snapshot = Object.freeze(next)
  }
  const setBuyAdmissionBlocked = (blocked) => {
    buyAdmissionBlocked = blocked === true
  }
  const setBuyAdmissionBlockReason = (reason) => {
    buyAdmissionBlockReason = typeof reason === "string" ? reason : null
  }
  const setSellAdmissionBlocked = (blocked) => {
    sellAdmissionBlocked = blocked === true
    if (!sellAdmissionBlocked) {
      sellAdmissionBlockReason = null
    }
  }
  const setSellAdmissionBlockReason = (reason) => {
    sellAdmissionBlockReason = typeof reason === "string" ? reason : null
  }
  const setRequiresControlledRestart = (required) => {
    requiresControlledRestart = required === true
  }
  return {
    getStopSnapshot,
    setStopSnapshot,
    setBuyAdmissionBlocked,
    setBuyAdmissionBlockReason,
    setSellAdmissionBlocked,
    setSellAdmissionBlockReason,
    setRequiresControlledRestart,
    getBuyAdmissionBlocked: () => buyAdmissionBlocked,
    getBuyAdmissionBlockReason: () => buyAdmissionBlockReason,
    getSellAdmissionBlocked: () => sellAdmissionBlocked,
    getSellAdmissionBlockReason: () => sellAdmissionBlockReason,
    getRequiresControlledRestart: () => requiresControlledRestart,
  }
}
export async function createLegacyPositionReducerStopWorkflow({
  operationalStateStore,
  isAuthenticatedLocalOperatorIdentity,
  now = () => new Date(),
  restorePreviousSessionStop = true,
} = {}) {
  try {
    validateOperationalStateStore({
      operationalStateStore,
    })
    let blocker
    if (restorePreviousSessionStop === true) {
      const read = await operationalStateStore.readAll()
      if (read?.ok !== true || !Array.isArray(read.data?.records)) {
        return read?.ok === false
          ? read
          : toResult({
            error: new Error("Legacy Position Reducer STOP startup requires a verified Operational State Store snapshot"),
          })
      }
      blocker = resolveActiveLegacyPositionReducerBlocker({
        records: read.data.records,
      })
    }
    const state = createLegacyPositionReducerStopWorkflowState({ blocker })
    return toResult({
      data: createLegacyPositionReducerStopWorkflowApi({
        operationalStateStore,
        ...state,
        isAuthenticatedLocalOperatorIdentity,
        now,
      }),
    })
  } catch (error) {
    return toResult({ error })
  }
}
