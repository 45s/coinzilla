import assert from "node:assert/strict"
import test from "node:test"
import { isAuthenticatedLocalOperatorIdentity } from "../../infrastructure/security/local-operator-identity.js"
import {
  parseLegacyPositionReducerStopArguments,
  runLegacyPositionReducerStopCommand,
} from "../../../scripts/legacy-position-reducer-stop.js"
import {
  parseRecoverySellerStopArguments,
  runRecoverySellerStopCommand,
} from "../../../scripts/recovery-seller-stop.js"

const blockerId = "b".repeat(64)
const actionId = "lpr-stop-action-001"
const resolutionReason = "Cause fixed and authoritative reconciliation completed"

function createArguments({ causeFixed = true } = {}) {
  const args = [
    "--context",
    "legacy-position-reducer-stop-evidence.json",
    "--operator-id",
    "operator-45s",
    "--action-id",
    actionId,
    "--resolution-reason",
    resolutionReason,
  ]
  if (causeFixed) {
    args.push("--cause-fixed")
  }
  return args
}

function createContext() {
  return {
    runtimeSessionId: "lpr-stop-cli-test-session",
    blockerId,
    reconciliation: {
      source: "AUTHORITATIVE_ACCOUNT_RECONCILIATION",
      scope: "ACCOUNT",
      status: "READY",
      allConfiguredMarketsAudited: true,
      configuredMarkets: ["BTCUSDT"],
      auditedMarkets: ["BTCUSDT"],
      reconciliationId: "lpr-stop-cli-audit",
      capturedAt: new Date().toISOString(),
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


function createResolvedRecord() {
  return {
    factType: "SAFETY_BLOCKER_RESOLVED",
    factId: "safety-blocker-resolved:test",
    data: {
      blockerId,
      operatorId: "operator-45s",
      operatorAuthMethod: "OS_ACCOUNT",
      actionId,
      resolutionReason,
      actionBlockerIds: [blockerId],
      evidenceDigest: "c".repeat(64),
    },
  }
}

function createOperationalStateStore(record) {
  return {
    readAll: async () => ({
      ok: true,
      data: {
        records: [record],
      },
    }),
  }
}

function createWorkflowHarness({ activeBlockerId, record, state }) {
  return {
    getBlockerId: () => activeBlockerId,
    resolve: async (evidence) => {
      state.resolveCalls += 1
      state.receivedEvidence = evidence
      return {
        ok: true,
        data: {
          record,
          evidenceDigest: record.data.evidenceDigest,
        },
      }
    },
    requiresControlledRestart: () => true,
    isBuyAdmissionBlocked: () => true,
    isSellAdmissionBlocked: () => true,
  }
}

function createHarness({ activeBlockerId = blockerId } = {}) {
  const state = {
    receivedEvidence: null,
    resolveCalls: 0,
    createStoreCalls: 0,
  }
  const record = createResolvedRecord()
  const operationalStateStore = createOperationalStateStore(record)
  const workflow = createWorkflowHarness({
    activeBlockerId,
    record,
    state,
  })
  return {
    record,
    workflow,
    operationalStateStore,
    get receivedEvidence() {
      return state.receivedEvidence
    },
    get resolveCalls() {
      return state.resolveCalls
    },
    get createStoreCalls() {
      return state.createStoreCalls
    },
    createStore: async () => {
      state.createStoreCalls += 1
      return operationalStateStore
    },
    createWorkflow: async () => ({
      ok: true,
      data: workflow,
    }),
  }
}
test("authenticates the local OS account before attempting Legacy Position Reducer STOP resolution", async () => {
  const harness = createHarness()
  const output = []
  const errors = []
  const exitCode = await runLegacyPositionReducerStopCommand({
    args: createArguments(),
    printIdentity: () => {},
    getUserInfo: () => ({ username: "operator-45s" }),
    readContext: async () => JSON.stringify(createContext()),
    createStore: harness.createStore,
    createWorkflow: harness.createWorkflow,
    writeOutput: (value) => output.push(value),
    writeError: (value) => errors.push(value),
  })

  assert.equal(exitCode, 0, errors.join("; "))
  assert.equal(isAuthenticatedLocalOperatorIdentity(harness.receivedEvidence.operatorIdentity), true)
  assert.equal(harness.receivedEvidence.operatorId, "operator-45s")
  assert.equal(harness.receivedEvidence.operatorIdentity.authMethod, "OS_ACCOUNT")
  assert.equal(harness.receivedEvidence.actionId, actionId)
  assert.equal(harness.receivedEvidence.causeFixed, true)
})

test("reports durable STOP resolution while keeping readiness blocked and not resuming", async () => {
  const harness = createHarness()
  const output = []
  const exitCode = await runLegacyPositionReducerStopCommand({
    args: createArguments(),
    printIdentity: () => {},
    getUserInfo: () => ({ username: "operator-45s" }),
    readContext: async () => JSON.stringify(createContext()),
    createStore: harness.createStore,
    createWorkflow: harness.createWorkflow,
    writeOutput: (value) => output.push(value),
    writeError: () => {},
  })
  const summary = JSON.parse(output[0])

  assert.equal(exitCode, 0)
  assert.equal(summary.data.durableReadbackVerified, true)
  assert.equal(summary.data.readiness, "BLOCKED")
  assert.equal(summary.data.requiresControlledRestart, true)
  assert.deepEqual(summary.data.admissionBlocked, {
    buy: true,
    sell: true,
  })
  assert.equal(summary.data.runtimeStateReset, false)
  assert.equal(summary.data.tradingResumed, false)
})

test("rejects a mismatched OS account before reading evidence or creating the store", async () => {
  const harness = createHarness()
  let readContextCalls = 0
  const exitCode = await runLegacyPositionReducerStopCommand({
    args: createArguments(),
    printIdentity: () => {},
    getUserInfo: () => ({ username: "different-user" }),
    readContext: async () => {
      readContextCalls += 1
      return JSON.stringify(createContext())
    },
    createStore: harness.createStore,
    createWorkflow: harness.createWorkflow,
    writeOutput: () => {},
    writeError: () => {},
  })

  assert.equal(exitCode, 1)
  assert.equal(readContextCalls, 0)
  assert.equal(harness.createStoreCalls, 0)
  assert.equal(harness.resolveCalls, 0)
})

test("rejects stale blocker identity without invoking the resolver", async () => {
  const harness = createHarness({ activeBlockerId: "d".repeat(64) })
  const exitCode = await runLegacyPositionReducerStopCommand({
    args: createArguments(),
    printIdentity: () => {},
    getUserInfo: () => ({ username: "operator-45s" }),
    readContext: async () => JSON.stringify(createContext()),
    createStore: harness.createStore,
    createWorkflow: harness.createWorkflow,
    writeOutput: () => {},
    writeError: () => {},
  })

  assert.equal(exitCode, 1)
  assert.equal(harness.resolveCalls, 0)
})

test("requires explicit cause-fixed confirmation and rejects unknown authentication flags", async () => {
  assert.throws(() => parseLegacyPositionReducerStopArguments(createArguments({ causeFixed: false })), /cause-fixed/)
  assert.throws(
    () => parseLegacyPositionReducerStopArguments([...createArguments(), "--operator-auth-method", "OS_ACCOUNT"]),
    /Unknown argument/,
  )
})


test("prints source identity before parsing and keeps --version side-effect-free", async () => {
  const calls = []
  const identityOutput = []
  const errors = []
  const exitCode = await runLegacyPositionReducerStopCommand({
    args: ["--version"],
    printIdentity: ({ packageRoot: resolvedPackageRoot, repositoryRoot: resolvedRepositoryRoot, scriptName, stdout }) => {
      calls.push("identity")
      assert.ok(resolvedPackageRoot)
      assert.ok(resolvedRepositoryRoot)
      assert.equal(scriptName, "legacy-position-reducer:stop")
      stdout.write("identity\\n")
    },
    identityStdout: {
      write: (value) => identityOutput.push(value),
    },
    getUserInfo: () => {
      calls.push("authentication")
      throw new Error("Authentication must not run for --version")
    },
    readContext: async () => {
      calls.push("evidence")
      throw new Error("Evidence must not be read for --version")
    },
    createStore: async () => {
      calls.push("store")
      throw new Error("Store must not be created for --version")
    },
    createWorkflow: async () => {
      calls.push("workflow")
      throw new Error("Workflow must not be created for --version")
    },
    writeOutput: () => calls.push("output"),
    writeError: (value) => errors.push(value),
  })

  assert.equal(exitCode, 0)
  assert.deepEqual(calls, ["identity"])
  assert.deepEqual(identityOutput, ["identity\\n"])
  assert.deepEqual(errors, [])
  assert.equal(parseLegacyPositionReducerStopArguments(["--version"]).version, true)
  assert.throws(
    () => parseLegacyPositionReducerStopArguments(["--version", "--help"]),
    /must be used alone/,
  )
})

test("keeps historical Recovery Seller CLI exports as explicit aliases", () => {
  assert.equal(
    parseRecoverySellerStopArguments,
    parseLegacyPositionReducerStopArguments,
  )
  assert.equal(
    runRecoverySellerStopCommand,
    runLegacyPositionReducerStopCommand,
  )
})
