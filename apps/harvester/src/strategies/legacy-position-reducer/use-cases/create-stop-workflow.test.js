import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { createFileOperationalStateStore } from "../../../infrastructure/operational-state/create-file-store.js"
import { createLegacyPositionReducerStopWorkflow as createLegacyPositionReducerStopWorkflowUseCase } from "./create-stop-workflow.js"
import {
  authenticateLocalOperator,
  isAuthenticatedLocalOperatorIdentity,
} from "../../../infrastructure/security/local-operator-identity.js"
import { recordSafetyBlockerRaised as recordSafetyBlockerRaisedUseCase } from "../../../use-cases/record-safety-control-facts.js"
import { validateLegacyPositionReducerStopRaised } from "../domain/stop-safety-blocker.js"

const recordSafetyBlockerRaised = (options) => recordSafetyBlockerRaisedUseCase({
  ...options,
  validateProducerReason: validateLegacyPositionReducerStopRaised,
})

async function createLegacyPositionReducerStopWorkflow(options) {
  return createLegacyPositionReducerStopWorkflowUseCase({
    ...options,
    isAuthenticatedLocalOperatorIdentity,
  })
}

async function createStore(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-lpr-stop-workflow-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const store = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "lpr-stop-workflow-test-session",
    now: () => new Date("2026-11-19T00:00:00.000Z"),
  })
  const initialized = await store.initialize()
  assert.equal(initialized.ok, true)
  return store
}

function createHistoricalStopStore({
  producer,
  reason = "RECOVERY_SELLER_UNEXPECTED_CONDITION",
  evidenceDigest = "a".repeat(64),
} = {}) {
  const blockerId = createHash("sha256")
    .update(["ACCOUNT", "", reason, evidenceDigest].join("\0"))
    .digest("hex")
  const raisedRecord = {
    factId: `safety-blocker-raised:${blockerId}`,
    factType: "SAFETY_BLOCKER_RAISED",
    data: {
      blockerId,
      ...(producer ? { producer } : {}),
      scope: "ACCOUNT",
      symbol: null,
      reason,
      evidenceDigest,
    },
  }
  const records = [raisedRecord]
  const operationalStateStore = {
    readAll: async () => ({
      ok: true,
      data: {
        records: [...records],
      },
    }),
    append: async (fact) => {
      const existing = records.find((record) => record.factId === fact.factId)
      if (existing) {
        return {
          ok: true,
          data: {
            durable: true,
            duplicate: true,
            record: existing,
          },
        }
      }
      const record = {
        ...fact,
        data: structuredClone(fact.data),
      }
      records.push(record)
      return {
        ok: true,
        data: {
          durable: true,
          record,
        },
      }
    },
  }
  return {
    blockerId,
    operationalStateStore,
  }
}


async function createWorkflow(t) {
  const operationalStateStore = await createStore(t)
  const created = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })
  assert.equal(created.ok, true, created.errors?.[0]?.message)
  return {
    operationalStateStore,
    workflow: created.data,
  }
}


function validResolutionEvidence({ blockerId } = {}) {
  const operatorId = "operator-45s"
  const actionId = "lpr-stop-reset-2"
  const resolutionReason = "Cause fixed and authoritative reconciliation completed"
  const operatorIdentity = authenticateLocalOperator({
    operatorId,
    getUserInfo: () => ({ username: operatorId }),
  })
  return {
    operatorIdentity,
    operatorId,
    actionId,
    resolutionReason,
    causeFixed: true,
    reconciliation: {
      source: "AUTHORITATIVE_ACCOUNT_RECONCILIATION",
      scope: "ACCOUNT",
      status: "READY",
      allConfiguredMarketsAudited: true,
      configuredMarkets: ["BTCUSDT"],
      auditedMarkets: ["BTCUSDT"],
      reconciliationId: "lpr-stop-audit-20261127",
      capturedAt: new Date().toISOString(),
      operatorId,
      operatorAuthMethod: "OS_ACCOUNT",
      actionId,
      resolutionReason,
      blockerIds: blockerId ? [blockerId] : [],
      ordersReconciled: true,
      fillsReconciled: true,
      balancesReconciled: true,
      unresolvedOrderCount: 0,
      unresolvedFillCount: 0,
      balanceDiscrepancyCount: 0,
    },
    accounting: {
      verified: true,
      portfolioConsistent: true,
      legacyConsistent: true,
      reservationsConsistent: true,
    },
  }
}
test("persists an LPR investment STOP before exposing the stopped state", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  const result = await workflow.latch({
    explanation: "The LPR BUY acknowledgement timed out",
    orderIdentity: {
      clientOrderId: "lpr-buy-unknown",
    },
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.durable, true)
  assert.equal(workflow.getStopState().status, "STOPPED")
  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.getBuyAdmissionBlockReason(), "The LPR BUY acknowledgement timed out")
  assert.equal(workflow.getSellAdmissionBlockReason(), null)
  assert.equal(workflow.isSellAdmissionBlocked(), false,
    "A durably persisted LPR STOP blocks BUY admission but leaves the first SELL gate available.")
  assert.equal(workflow.getBlockerId(), result.data.blockerId)
  const read = await operationalStateStore.readAll()
  assert.equal(
    read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RAISED").length,
    1,
  )
})

test("restores historical Recovery Seller STOP facts only through the compatibility boundary", async () => {
  const { blockerId, operationalStateStore } = createHistoricalStopStore({
    producer: "RECOVERY_SELLER_STOP_WORKFLOW",
  })

  const restored = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })

  assert.equal(restored.ok, true, restored.errors?.[0]?.message)
  assert.equal(restored.data.getStopState().status, "STOPPED")
  assert.equal(restored.data.getBlockerId(), blockerId)
})

test("restores explicitly untagged historical Recovery Seller STOP facts only at the compatibility boundary", async () => {
  const reason = "RECOVERY_SELLER_UNEXPECTED_CONDITION"
  const evidenceDigest = "b".repeat(64)
  const { blockerId, operationalStateStore } = createHistoricalStopStore({
    reason,
    evidenceDigest,
  })

  const restored = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })

  assert.equal(restored.ok, true, restored.errors?.[0]?.message)
  assert.equal(restored.data.getStopState().status, "STOPPED")
  assert.equal(restored.data.getBlockerId(), blockerId)
})

test("restores a persisted LPR STOP and does not append a duplicate blocker", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  const first = await workflow.latch({
    explanation: "The LPR SELL outcome is unknown",
  })
  const restored = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })
  const duplicate = await restored.data.latch({
    explanation: "A later market event cannot replace the first STOP",
  })
  const read = await operationalStateStore.readAll()

  assert.equal(first.ok, true)
  assert.equal(restored.ok, true)
  assert.equal(restored.data.getStopState().status, "STOPPED")
  assert.equal(restored.data.isBuyAdmissionBlocked(), true)
  assert.equal(restored.data.getBuyAdmissionBlockReason(),
    "A persisted Legacy Position Reducer safety blocker LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION requires reconciliation and operator review.")
  assert.equal(restored.data.isSellAdmissionBlocked(), false,
    "A restored durable STOP must leave the first recovery SELL independently eligible.")
  assert.equal(restored.data.getBlockerId(), first.data.blockerId)
  assert.equal(duplicate.data.duplicate, true)
  assert.equal(
    read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RAISED").length,
    1,
  )
})

test("clears LPR STOP only after explicit operator evidence is durably recorded", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  await workflow.latch({
    explanation: "The LPR BUY acknowledgement is unresolved",
  })

  const blockerId = workflow.getBlockerId()
  const result = await workflow.resolve(validResolutionEvidence({ blockerId }))
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(workflow.getStopState().status, "CLEAR")
  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.isSellAdmissionBlocked(), true)
  assert.equal(workflow.getBuyAdmissionBlockReason(),
    "The STOP blocker was resolved, but a controlled restart is required before new BUY or SELL orders can be admitted.")
  assert.equal(workflow.getSellAdmissionBlockReason(),
    "The STOP blocker was resolved, but a controlled restart is required before new BUY or SELL orders can be admitted.")
  assert.equal(workflow.requiresControlledRestart(), true)
  assert.equal(workflow.getBlockerId(), null)
  assert.equal(
    read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length,
    1,
  )
  const raisedRecord = read.data.records.find((entry) => entry.factType === "SAFETY_BLOCKER_RAISED")
  assert.equal(raisedRecord.data.producer, "LEGACY_POSITION_REDUCER_STOP_WORKFLOW")
  assert.equal(raisedRecord.data.reason, "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION")
  const resolvedRecord = read.data.records.find((entry) => entry.factType === "SAFETY_BLOCKER_RESOLVED")
  assert.equal(resolvedRecord.data.operatorId, "operator-45s")
  assert.equal(resolvedRecord.data.operatorAuthMethod, "OS_ACCOUNT")
  assert.equal(resolvedRecord.data.actionId, "lpr-stop-reset-2")
  assert.equal(resolvedRecord.data.resolutionReason, "Cause fixed and authoritative reconciliation completed")
  assert.deepEqual(resolvedRecord.data.actionBlockerIds, [blockerId])
})
 
test("keeps LPR BUY and SELL admission blocked after durable STOP resolution", async (t) => {
  const { workflow } = await createWorkflow(t)
  await workflow.latch({ explanation: "The LPR BUY acknowledgement is unresolved" })
  const blockerId = workflow.getBlockerId()

  const result = await workflow.resolve(validResolutionEvidence({ blockerId }))

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.isSellAdmissionBlocked(), true)
  assert.equal(workflow.requiresControlledRestart(), true)
})

 
test("rejects forged OS-account identity when resolving Legacy Position Reducer STOP", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  await workflow.latch({ explanation: "The LPR BUY acknowledgement is unresolved" })
  const blockerId = workflow.getBlockerId()
  const evidence = validResolutionEvidence({ blockerId })
  evidence.operatorIdentity = {
    operatorId: evidence.operatorId,
    authMethod: "OS_ACCOUNT",
  }

  const result = await workflow.resolve(evidence)
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /authenticated operating-system operator identity/)
  assert.equal(workflow.getStopState().status, "STOPPED")
  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.isSellAdmissionBlocked(), false)
  assert.equal(workflow.getBlockerId(), blockerId)
  assert.equal(read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length, 0)
})

test("rejects non-authoritative reconciliation evidence for Legacy Position Reducer STOP resolution", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  await workflow.latch({ explanation: "The LPR BUY acknowledgement is unresolved" })
  const blockerId = workflow.getBlockerId()
  const evidence = validResolutionEvidence({ blockerId })
  evidence.reconciliation.source = "USER_SUPPLIED"

  const result = await workflow.resolve(evidence)
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /authoritative account reconciliation/)
  assert.equal(workflow.getStopState().status, "STOPPED")
  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.isSellAdmissionBlocked(), false)
  assert.equal(workflow.getBlockerId(), blockerId)
  assert.equal(read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length, 0)
})


test("keeps account admission blocked when durable STOP resolution persistence fails", async (t) => {
  const operationalStateStore = await createStore(t)
  let failResolution = false
  const guardedStore = {
    append: async (record) => {
      if (failResolution && record.factType === "SAFETY_BLOCKER_RESOLVED") {
        return {
          ok: false,
          errors: [new Error("durable resolution unavailable")],
        }
      }
      return operationalStateStore.append(record)
    },
    readAll: operationalStateStore.readAll.bind(operationalStateStore),
    verify: operationalStateStore.verify.bind(operationalStateStore),
  }
  const created = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore: guardedStore,
  })
  assert.equal(created.ok, true, created.errors?.[0]?.message)
  const workflow = created.data
  const latched = await workflow.latch({
    explanation: "The LPR BUY acknowledgement is unresolved",
  })
  assert.equal(latched.ok, true, latched.errors?.[0]?.message)
  const blockerId = workflow.getBlockerId()

  failResolution = true
  const result = await workflow.resolve(validResolutionEvidence({ blockerId }))
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, false)
  assert.equal(workflow.getStopState().status, "STOPPED")
  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.isSellAdmissionBlocked(), false,
    "A failed resolution must preserve the durable STOP without reclassifying it as unverified.")
  assert.equal(workflow.getBlockerId(), blockerId)
  assert.equal(
    read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length,
    0,
  )
})


test("keeps LPR STOP clear when its blocker cannot be durably persisted", async () => {
  const store = {
    append: async () => ({
      ok: false,
      errors: [new Error("durable store unavailable")],
    }),
    readAll: async () => ({
      ok: true,
      data: { records: [] },
    }),
  }
  const created = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore: store,
  })
  const result = await created.data.latch({
    explanation: "The LPR submission outcome is unknown",
  })

  assert.equal(result.ok, false)
  assert.equal(created.data.getStopState().status, "CLEAR")
  assert.equal(created.data.isBuyAdmissionBlocked(), true)
  assert.equal(created.data.isSellAdmissionBlocked(), true)
  assert.equal(created.data.getBlockerId(), null)
})


test("closes LPR BUY and SELL admission before awaiting durable STOP persistence", async (t) => {
  const operationalStateStore = await createStore(t)
  const append = operationalStateStore.append.bind(operationalStateStore)
  const finishAppends = []
  let appendCount = 0
  let markAppendStarted
  const appendStarted = new Promise((resolve) => {
    markAppendStarted = resolve
  })
  const delayedStore = {
    append: (record) => new Promise((resolve) => {
      appendCount += 1
      finishAppends.push(() => append(record).then(resolve))
      markAppendStarted()
    }),
    readAll: operationalStateStore.readAll.bind(operationalStateStore),
  }
  const created = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore: delayedStore,
  })
  assert.equal(created.ok, true, created.errors?.[0]?.message)
  const workflow = created.data

  const pending = workflow.latch({
    explanation: "The LPR submission outcome is not yet durable",
  })
  const duplicatePending = workflow.latch({
    explanation: "A concurrent caller cannot create a second account STOP",
  })

  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.getBuyAdmissionBlockReason(), "The LPR submission outcome is not yet durable")
  assert.equal(workflow.isSellAdmissionBlocked(), true,
    "SELL admission must remain closed while STOP persistence is pending.")
  assert.equal(workflow.getSellAdmissionBlockReason(),
    "A durable STOP latch is pending; SELL admission remains closed until the safety decision is persisted.")
  assert.equal(workflow.getStopState().status, "CLEAR")
  await appendStarted
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(appendCount, 1)
  await Promise.all(finishAppends.map((finish) => finish()))
  const [result, duplicateResult] = await Promise.all([pending, duplicatePending])

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(duplicateResult.ok, true, duplicateResult.errors?.[0]?.message)
  assert.equal(workflow.getStopState().status, "STOPPED")
  assert.equal(workflow.isBuyAdmissionBlocked(), true)
  assert.equal(workflow.isSellAdmissionBlocked(), false,
    "After durable acknowledgement, only the LPR BUY gate remains blocked.")
  assert.equal(workflow.getBlockerId(), result.data.blockerId)
  const read = await operationalStateStore.readAll()
  assert.equal(
    read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RAISED").length,
    1,
  )
})

test("rejects reserved LPR STOP reasons from a user-data producer", async (t) => {
  const operationalStateStore = await createStore(t)
  for (const reason of [
    "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
    "RECOVERY_SELLER_UNEXPECTED_CONDITION",
  ]) {
    const raised = await recordSafetyBlockerRaised({
      operationalStateStore,
      producer: "USER_DATA_EVENT_HANDLER",
      scope: "ACCOUNT",
      reason,
      evidenceDigest: "a".repeat(64),
    })
    assert.equal(raised.ok, false, "A user-data event cannot persist a reserved LPR STOP reason.")
    assert.match(raised.errors[0].message, /ambiguous producer provenance/i)
  }
  const read = await operationalStateStore.readAll()
  assert.equal(read.data.records.some((record) => record.factType === "SAFETY_BLOCKER_RAISED"), false,
    "Reserved STOP reasons must not be available to either restart workflow.")
})

test("rejects stale reconciliation evidence before resolving Legacy Position Reducer STOP", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  await workflow.latch({ explanation: "The LPR BUY acknowledgement is unresolved" })
  const blockerId = workflow.getBlockerId()
  const evidence = validResolutionEvidence({ blockerId })
  evidence.reconciliation.capturedAt = "2026-01-01T00:00:00.000Z"

  const result = await workflow.resolve(evidence)
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /fresh authoritative account reconciliation/)
  assert.equal(read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length, 0)
})

test("rejects incomplete configured-market reconciliation before resolving Legacy Position Reducer STOP", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  await workflow.latch({ explanation: "The LPR BUY acknowledgement is unresolved" })
  const blockerId = workflow.getBlockerId()
  const evidence = validResolutionEvidence({ blockerId })
  evidence.reconciliation.configuredMarkets = ["BTCUSDT", "ETHUSDT"]

  const result = await workflow.resolve(evidence)
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /every configured market/)
  assert.equal(read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length, 0)
})

test("rejects inconsistent accounting before resolving Legacy Position Reducer STOP", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  await workflow.latch({ explanation: "The LPR BUY acknowledgement is unresolved" })
  const blockerId = workflow.getBlockerId()
  const evidence = validResolutionEvidence({ blockerId })
  evidence.accounting.reservationsConsistent = false

  const result = await workflow.resolve(evidence)
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /verified Portfolio, legacy, and reservation accounting/)
  assert.equal(read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length, 0)
})

test("requires cause-fixed acknowledgement before resolving Legacy Position Reducer STOP", async (t) => {
  const { operationalStateStore, workflow } = await createWorkflow(t)
  await workflow.latch({ explanation: "The LPR BUY acknowledgement is unresolved" })
  const blockerId = workflow.getBlockerId()
  const evidence = validResolutionEvidence({ blockerId })
  evidence.causeFixed = false

  const result = await workflow.resolve(evidence)
  const read = await operationalStateStore.readAll()

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /cause-fixed acknowledgement/)
  assert.equal(read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length, 0)
})


test("starts a fresh LPR STOP state without reading previous-session STOP facts when process recovery is disabled", async () => {
  let previousSessionReads = 0
  const operationalStateStore = {
    append: async (fact) => ({
      ok: true,
      data: {
        durable: true,
        record: {
          ...fact,
          data: {
            ...fact.data,
            blockerId: "current-session-lpr-stop",
          },
        },
      },
    }),
    readAll: async () => {
      previousSessionReads += 1
      throw new Error("Previous-session state must not be read for LPR STOP restoration")
    },
  }

  const created = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
    restorePreviousSessionStop: false,
  })

  assert.equal(created.ok, true, created.errors?.[0]?.message)
  assert.equal(previousSessionReads, 0,
    "A fresh process with process-restart recovery disabled must not inspect prior-session LPR STOP facts.")
  assert.equal(created.data.getStopState().status, "CLEAR")
  assert.equal(created.data.isBuyAdmissionBlocked(), false)
  assert.equal(created.data.getBuyAdmissionBlockReason(), null)
  assert.equal(created.data.isSellAdmissionBlocked(), false)
  assert.equal(created.data.getSellAdmissionBlockReason(), null)

  const currentSessionStop = await created.data.latch({
    explanation: "A safety failure occurred in the current LPR process session.",
  })

  assert.equal(currentSessionStop.ok, true, currentSessionStop.errors?.[0]?.message)
  assert.equal(created.data.getStopState().status, "STOPPED")
  assert.equal(created.data.isBuyAdmissionBlocked(), true,
    "Ignoring prior-session state must not disable STOP protection raised during this process session.")
  assert.equal(created.data.getBuyAdmissionBlockReason(),
    "A safety failure occurred in the current LPR process session.")
  assert.equal(created.data.isSellAdmissionBlocked(), false)
})


test("fails closed when startup finds multiple unresolved LPR STOP blockers", async () => {
  const { operationalStateStore } = createHistoricalStopStore()
  const read = await operationalStateStore.readAll()
  const [firstBlocker] = read.data.records
  const secondBlockerId = "b".repeat(64)
  operationalStateStore.readAll = async () => ({
    ok: true,
    data: {
      records: [
        firstBlocker,
        {
          ...firstBlocker,
          factId: `safety-blocker-raised:${secondBlockerId}`,
          data: {
            ...firstBlocker.data,
            blockerId: secondBlockerId,
            evidenceDigest: "b".repeat(64),
          },
        },
      ],
    },
  })

  const created = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })

  assert.equal(created.ok, false)
  assert.match(created.errors[0].message, /Multiple unresolved Legacy Position Reducer STOP blockers/)
})

test("rejects LPR STOP resolution when no durable blocker exists", async (t) => {
  const { workflow } = await createWorkflow(t)

  const result = await workflow.resolve(validResolutionEvidence())

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /has no persisted STOP blocker to resolve/)
})

test("returns an Operational State Store read exception when restoring LPR STOP", async () => {
  const created = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore: {
      append: async () => ({ ok: true }),
      readAll: async () => {
        throw new Error("Operational State Store read failed.")
      },
    },
  })

  assert.equal(created.ok, false)
  assert.match(created.errors[0].message, /Operational State Store read failed/)
})
