import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  authenticateLocalOperator,
  isAuthenticatedLocalOperatorIdentity,
} from "../../../infrastructure/security/local-operator-identity.js"
import { createLegacyPositionReducerStopDecision, createLegacyPositionReducerStopState, latchLegacyPositionReducerStop } from "../../../domain/strategies/recovery-seller/stop-decision.js"
import {
  canonicalStringifyOperationalStateValue,
  digestOperationalStateRecord,
} from "../../../infrastructure/operational-state/operational-state-canonical.js"
import { createFileOperationalStateStore } from "../../../infrastructure/operational-state/create-file-store.js"
import { createManifestCheckpoint } from "../../../infrastructure/operational-state/record-validation.js"
import { resolveLegacyPositionReducerStop, resolveRecoverySellerStop } from "./resolve-stop.js"


function createValidEvidence({ blockerId }) {
  const operatorId = "operator-45s"
  const actionId = "lpr-stop-reset-1"
  const resolutionReason = "Cause fixed and authoritative reconciliation completed"
  const operatorIdentity = authenticateLocalOperator({
    operatorId,
    getUserInfo: () => ({ username: operatorId }),
  })
  return {
    operatorIdentity,
    operatorId,
    isAuthenticatedLocalOperatorIdentity,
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
      reconciliationId: "lpr-stop-account-audit-1",
      capturedAt: new Date().toISOString(),
      operatorId,
      operatorAuthMethod: operatorIdentity.authMethod,
      actionId,
      resolutionReason,
      blockerIds: [blockerId],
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


async function createStore(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-lpr-stop-resolution-"))
  t.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const store = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "lpr-stop-resolution-test-session",
    now: () => new Date("2026-11-19T00:00:00.000Z"),
  })
  const initialized = await store.initialize()
  assert.equal(initialized.ok, true, "The isolated Operational State Store must initialize for this test.")
  return {
    directory,
    store,
  }
}

async function appendHistoricalStopBlocker({
  directory,
  store,
  evidenceDigest,
}) {
  const priorState = await store.readAll()
  assert.equal(priorState.ok, true, priorState.errors?.[0]?.message)
  const manifestText = await readFile(path.join(directory, "manifest.jsonl"), "utf8")
  const manifest = manifestText.trim().split("\n").map((line) => JSON.parse(line))
  const priorRecord = priorState.data.records.at(-1)
  const reason = "RECOVERY_SELLER_UNEXPECTED_CONDITION"
  const blockerId = createHash("sha256")
    .update(["ACCOUNT", "", reason, evidenceDigest].join("\0"))
    .digest("hex")
  const recordBody = {
    formatVersion: 1,
    schemaVersion: 1,
    sequence: (BigInt(priorRecord.sequence) + 1n).toString(),
    factId: `safety-blocker-raised:${blockerId}`,
    factType: "SAFETY_BLOCKER_RAISED",
    runtimeSessionId: store.runtimeSessionId,
    recordedAt: new Date(Date.parse(priorRecord.recordedAt) + 1).toISOString(),
    previousDigest: priorRecord.digest,
    data: {
      blockerId,
      producer: "RECOVERY_SELLER_STOP_WORKFLOW",
      scope: "ACCOUNT",
      symbol: null,
      reason,
      evidenceDigest,
    },
  }
  const record = {
    ...recordBody,
    digest: digestOperationalStateRecord(recordBody),
  }
  const checkpoint = createManifestCheckpoint({
    schemaVersion: 1,
    record,
    previousManifestDigest: manifest.at(-1).digest,
  })
  await appendFile(
    path.join(directory, "facts.jsonl"),
    `${canonicalStringifyOperationalStateValue(record)}\n`,
    "utf8",
  )
  await appendFile(
    path.join(directory, "manifest.jsonl"),
    `${canonicalStringifyOperationalStateValue(checkpoint)}\n`,
    "utf8",
  )
  const verified = await store.verify()
  assert.equal(verified.ok, true, verified.errors?.[0]?.message)
  return {
    blockerId,
    record,
  }
}

async function createStoppedBlocker(t) {
  const { directory, store } = await createStore(t)
  const evidenceDigest = "a".repeat(64)
  const blocker = await appendHistoricalStopBlocker({
    directory,
    store,
    evidenceDigest,
  })
  const stopState = latchLegacyPositionReducerStop({
    state: createLegacyPositionReducerStopState(),
    decision: createLegacyPositionReducerStopDecision({
      explanation: "An unexpected LPR execution outcome requires reconciliation",
    }),
  })
  return {
    operationalStateStore: store,
    blockerId: blocker.blockerId,
    stopState,
  }
}

test("persists an explicit operator STOP resolution before returning a clear state", async (t) => {
  const fixture = await createStoppedBlocker(t)
  const result = await resolveLegacyPositionReducerStop({
    ...fixture,
    ...createValidEvidence({ blockerId: fixture.blockerId }),
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.deepEqual(result.data.stopState, {
    status: "CLEAR",
    decision: null,
  }, "The in-memory STOP may clear only after the durable resolution is acknowledged.")
  assert.equal(result.data.record.factType, "SAFETY_BLOCKER_RESOLVED")
  assert.equal(result.data.record.data.resolution, "OPERATOR_ACTION")
  assert.equal(result.data.record.data.resolvedBy, "operator:operator-45s:lpr-stop-reset-1")
})

test("does not persist or clear STOP when reconciliation or accounting evidence is incomplete", async (t) => {
  const fixture = await createStoppedBlocker(t)
  const evidence = createValidEvidence({ blockerId: fixture.blockerId })
  const result = await resolveLegacyPositionReducerStop({
    ...fixture,
    ...evidence,
    reconciliation: {
      ...evidence.reconciliation,
      unresolvedOrderCount: 1,
    },
  })

  assert.equal(result.ok, false, "Unresolved exchange orders must keep RS STOP active.")
  assert.equal(result.data, undefined)
  const read = await fixture.operationalStateStore.readAll()
  assert.equal(
    read.data.records.filter((record) => record.factType === "SAFETY_BLOCKER_RESOLVED").length,
    0,
    "A failed evidence check must not append a resolution fact.",
  )
})

test("does not clear STOP when the Operational State Store cannot durably record the resolution", async (t) => {
  const fixture = await createStoppedBlocker(t)
  const evidence = createValidEvidence({ blockerId: fixture.blockerId })
  const result = await resolveLegacyPositionReducerStop({
    ...fixture,
    ...evidence,
    operationalStateStore: {
      append: async () => ({
        ok: false,
        errors: [new Error("durable store unavailable")],
      }),
      readAll: async () => ({
        ok: true,
        data: {
          records: [{
            factType: "SAFETY_BLOCKER_RAISED",
            data: {
              blockerId: fixture.blockerId,
              producer: "RECOVERY_SELLER_STOP_WORKFLOW",
              scope: "ACCOUNT",
              symbol: null,
              reason: "RECOVERY_SELLER_UNEXPECTED_CONDITION",
              evidenceDigest: "a".repeat(64),
            },
          }],
        },
      }),
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /durable store unavailable/)
})

test("retains the historical Recovery Seller STOP resolver as an explicit compatibility alias", () => {
  assert.equal(resolveRecoverySellerStop, resolveLegacyPositionReducerStop)
})
