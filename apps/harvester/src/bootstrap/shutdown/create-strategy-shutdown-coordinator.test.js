import assert from "node:assert/strict"
import nodeTest from "node:test"

import { createStrategyShutdownCoordinator } from "./create-strategy-shutdown-coordinator.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[create-strategy-shutdown-coordinator.test.js] ${name}`, ...testArgs)
}

function createSafeSnapshotParticipant({ strategyId, getSafetySnapshot } = {}) {
  const participant = {
    strategyId,
    beginShutdown() {},
    waitUntilSafe: async () => ({ ok: true }),
    isSafeToShutdown: () => true,
  }
  if (getSafetySnapshot) {
    participant.getSafetySnapshot = getSafetySnapshot
  }
  return participant
}

function deferred() {
  let resolve
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise
  })
  return {
    promise,
    resolve,
  }
}

test("activates every strategy gate synchronously before starting safety work", async () => {
  const calls = []
  const coordinator = createStrategyShutdownCoordinator({
    participants: ["CONSERVATIVE", "RECOVERY_SELLER"].map((strategyId) => ({
      strategyId,
      beginShutdown: () => calls.push(`gate:${strategyId}`),
      waitUntilSafe: async () => {
        calls.push(`wait:${strategyId}`)
        return { ok: true }
      },
      isSafeToShutdown: () => true,
    })),
  })

  coordinator.beginShutdown()
  assert.deepEqual(
    calls,
    ["gate:CONSERVATIVE", "gate:RECOVERY_SELLER"],
    "Every strategy gate must activate synchronously before any safety wait starts.",
  )
  await coordinator.waitUntilSafe()
  assert.deepEqual(
    calls,
    [
      "gate:CONSERVATIVE",
      "gate:RECOVERY_SELLER",
      "wait:CONSERVATIVE",
      "wait:RECOVERY_SELLER",
    ],
    "The coordinator must wait for each strategy only after activating every gate.",
  )
})

test("uses the remaining coordinated shutdown deadline instead of resetting the participant timeout", async () => {
  let capturedTimeoutMs
  const coordinator = createStrategyShutdownCoordinator({
    timeoutMs: 120_000,
    setTimeoutFn: (...args) => {
      const [callback, timeoutMs] = args
      capturedTimeoutMs = timeoutMs
      callback()
      return 1
    },
    clearTimeoutFn: () => undefined,
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: () => new Promise(() => {}),
      isSafeToShutdown: () => false,
    }],
  })

  await assert.rejects(
    coordinator.waitUntilSafe({ timeoutMs: 2_500 }),
    (error) => {
      assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
      assert.equal(error.shutdownDiagnostics.strategyBlockers[0].status, "TIMED_OUT")
      return true
    },
  )

  assert.equal(capturedTimeoutMs, 2_500,
    "A later proof phase must use only the remaining shared deadline, never a fresh participant timeout.")
})

test("retries the begin phase after a participant gate fails", async () => {
  let beginAttempts = 0
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {
        beginAttempts += 1
        if (beginAttempts === 1) {
          throw new Error("first shutdown gate attempt failed")
        }
      },
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown: () => true,
    }],
  })

  await assert.rejects(
    coordinator.waitUntilSafe(),
    (error) => {
      assert.equal(error.code, "STRATEGY_SHUTDOWN_BEGIN_FAILED")
      assert.match(
        error.shutdownDiagnostics.strategyBlockers[0].message,
        /first shutdown gate attempt failed/,
      )
      return true
    },
  )
  const result = await coordinator.waitUntilSafe()

  assert.equal(result.ok, true)
  assert.equal(beginAttempts, 2)
})

test("waits for all strategy participants concurrently", async () => {
  const conservative = deferred()
  const legacyPositionReducer = deferred()
  const started = []
  const coordinator = createStrategyShutdownCoordinator({
    participants: [
      {
        strategyId: "CONSERVATIVE",
        beginShutdown() {},
        waitUntilSafe: () => {
          started.push("CONSERVATIVE")
          return conservative.promise
        },
        isSafeToShutdown: () => true,
      },
      {
        strategyId: "RECOVERY_SELLER",
        beginShutdown() {},
        waitUntilSafe: () => {
          started.push("RECOVERY_SELLER")
          return legacyPositionReducer.promise
        },
        isSafeToShutdown: () => true,
      },
    ],
  })

  const waiting = coordinator.waitUntilSafe()
  await Promise.resolve()
  assert.deepEqual(
    started,
    ["CONSERVATIVE", "RECOVERY_SELLER"],
    "The coordinator must start all strategy safety checks without serially waiting for one.",
  )
  conservative.resolve({ ok: true })
  legacyPositionReducer.resolve({ ok: true })
  assert.equal(
    (await waiting).ok,
    true,
    "The coordinator must resolve only after every strategy participant proves safety.",
  )
})

test("fails closed with the exact strategy and market blockers when one participant is unsafe", async () => {
  const coordinator = createStrategyShutdownCoordinator({
    participants: [
      {
        strategyId: "CONSERVATIVE",
        beginShutdown() {},
        waitUntilSafe: async () => ({ ok: true }),
        isSafeToShutdown: () => true,
      },
      {
        strategyId: "RECOVERY_SELLER",
        beginShutdown() {},
        waitUntilSafe: async () => {
          throw new Error("Recovery SELL state is UNKNOWN")
        },
        isSafeToShutdown: () => false,
        getSafetySnapshot: () => ({
          markets: [{
            symbol: "LINKUSDT",
            status: "UNSAFE",
            blockers: ["RECOVERY_SELL_UNKNOWN"],
          }],
        }),
      },
    ],
  })

  await assert.rejects(
    coordinator.waitUntilSafe(),
    (error) => {
      assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
      const [blocker] = error.shutdownDiagnostics.strategyBlockers
      assert.equal(blocker.strategyId, "RECOVERY_SELLER")
      assert.equal(blocker.markets[0].symbol, "LINKUSDT")
      assert.deepEqual(blocker.markets[0].blockers, ["RECOVERY_SELL_UNKNOWN"])
      return true
    },
    "The coordinator must report the exact unsafe strategy, market and recovery SELL blocker.",
  )
})

test("does not treat duplicate strategy registrations as independent policies", () => {
  const participant = {
    strategyId: "CONSERVATIVE",
    beginShutdown() {},
    waitUntilSafe: async () => ({ ok: true }),
    isSafeToShutdown: () => true,
  }
  assert.throws(
    () => createStrategyShutdownCoordinator({
      participants: [participant, participant],
    }),
    /strategyId values must be unique/,
    "The coordinator must reject duplicate strategy IDs instead of applying one policy twice.",
  )
})

test("exposes immutable registered strategy identities for final owned-order safety checks", () => {
  const coordinator = createStrategyShutdownCoordinator({
    participants: ["CONSERVATIVE", "RECOVERY_SELLER"].map((strategyId) =>
      createSafeSnapshotParticipant({ strategyId })),
  })

  const strategyIds = coordinator.getRegisteredStrategyIds()

  assert.deepEqual(strategyIds, ["CONSERVATIVE", "RECOVERY_SELLER"])
  assert.equal(Object.isFrozen(strategyIds), true, "Registered strategy identities must be immutable.")
})

test("an empty participant list is safe at the coordinator level", () => {
  const coordinator = createStrategyShutdownCoordinator()
  assert.equal(
    coordinator.isSafeToShutdown(),
    true,
    "An application with no enabled strategy participants has no strategy shutdown blockers.",
  )
  assert.deepEqual(
    coordinator.getSafetySnapshot(),
    [],
    "The empty coordinator must expose an empty safety snapshot.",
  )
})


test("returns a participant-specific timeout blocker and aborts its safety signal", async () => {
  let observedSignal
  let waitStarted = false
  const coordinator = createStrategyShutdownCoordinator({
    timeoutMs: 25,
    setTimeoutFn: (callback) => {
      callback()
      return "fake-deadline"
    },
    clearTimeoutFn: () => {},
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: ({ signal }) => {
        waitStarted = true
        observedSignal = signal
        return new Promise(() => {})
      },
      isSafeToShutdown: () => false,
      getSafetySnapshot: () => ({
        markets: [{
          symbol: "DOGEUSDT",
          blockers: ["ORDER_RECONCILIATION_PENDING"],
        }],
      }),
    }],
  })

  await assert.rejects(coordinator.waitUntilSafe(), (error) => {
    assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN", "A timed-out participant must fail the shared safety barrier.")
    const [blocker] = error.shutdownDiagnostics.strategyBlockers
    assert.equal(blocker.strategyId, "CONSERVATIVE", "Timeout diagnostics must identify the exact strategy participant.")
    assert.equal(blocker.status, "TIMED_OUT", "A deadline must be an explicit terminal timeout result, never a safe result.")
    assert.equal(blocker.operation, "waitUntilSafe", "Timeout diagnostics must identify the awaited participant operation.")
    assert.equal(blocker.timeoutMs, 25, "Timeout diagnostics must retain the configured deadline.")
    assert.equal(blocker.safetySnapshot.markets[0].symbol, "DOGEUSDT", "Timeout diagnostics must retain the participant's market blocker snapshot.")
    return true
  }, "A participant that never settles must not leave the shared shutdown promise pending indefinitely.")

  assert.equal(waitStarted,
    true, "The coordinator must start the participant safety operation before applying its deadline.")
  assert.equal(observedSignal.aborted,
    true, "The participant's cancellation signal must be aborted when its deadline expires.")
  assert.equal(coordinator.isSafeToShutdown(),
    false, "A timed-out participant must never be considered safe.")
})

function createUncooperativeParticipantHarness() {
  const state = {
    releaseFirstWait: undefined,
    waitCount: 0,
    activeWaitCount: 0,
    maximumConcurrentWaits: 0,
    safe: false,
    timerCalls: 0,
  }
  const participant = {
    strategyId: "CONSERVATIVE",
    beginShutdown() {},
    waitUntilSafe: () => {
      state.waitCount += 1
      state.activeWaitCount += 1
      state.maximumConcurrentWaits = Math.max(state.maximumConcurrentWaits, state.activeWaitCount)
      if (state.waitCount === 1) {
        return new Promise((resolve) => {
          state.releaseFirstWait = () => {
            state.activeWaitCount -= 1
            state.safe = true
            resolve({ ok: true })
          }
        })
      }
      state.activeWaitCount -= 1
      state.safe = true
      return Promise.resolve({ ok: true })
    },
    isSafeToShutdown: () => state.safe,
    getSafetySnapshot: () => ({
      markets: [{
        symbol: "DOGEUSDT",
        blockers: state.safe ? [] : ["ORDER_RECONCILIATION_PENDING"],
      }],
    }),
  }
  const coordinator = createStrategyShutdownCoordinator({
    timeoutMs: 25,
    setTimeoutFn: (callback) => {
      state.timerCalls += 1
      if (state.timerCalls === 1) {
        callback()
      }
      return "fake-deadline"
    },
    clearTimeoutFn: () => {},
    participants: [participant],
  })
  return {
    coordinator,
    state,
    releaseFirstWait: () => state.releaseFirstWait?.(),
  }
}

test("does not overlap a retry with a timed-out participant operation that ignores abort", async () => {
  const { coordinator,
    state,
    releaseFirstWait } = createUncooperativeParticipantHarness()

  await assert.rejects(
    coordinator.waitUntilSafe(),
    (error) => error.code === "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  )
  assert.equal(state.waitCount, 1)
  try {
    await assert.rejects(
      coordinator.waitUntilSafe(),
      (error) => {
        assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
        const [blocker] = error.shutdownDiagnostics.strategyBlockers
        assert.equal(blocker.reason, "STRATEGY_SHUTDOWN_PARTICIPANT_STILL_RUNNING")
        assert.equal(blocker.status, "PENDING")
        return true
      },
    )
  } finally {
    releaseFirstWait()
  }
  assert.equal(state.waitCount, 1)
  assert.equal(state.maximumConcurrentWaits, 1)
  await Promise.resolve()
  assert.equal(coordinator.isSafeToShutdown(), true)
  const retry = await coordinator.waitUntilSafe()
  assert.equal(retry.ok, true)
  assert.equal(state.waitCount, 2)
})
 
test("rejects an invalid participant deadline instead of silently disabling bounded shutdown", () => {
  assert.throws(
    () => createStrategyShutdownCoordinator({ timeoutMs: 0 }),
    /positive safe integer/,
    "The shared shutdown coordinator must require an explicit positive deadline.",
  )
})


test("re-runs participant safety when a late fill invalidates a previously completed proof", async () => {
  let waitCalls = 0
  let safe = false
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown: () => { safe = false },
      waitUntilSafe: async () => {
        waitCalls += 1
        if (waitCalls === 2) {
          safe = true
        }
        return { ok: true }
      },
      isSafeToShutdown: () => safe,
      getSafetySnapshot: () => ({
        markets: [{
          symbol: "DOGEUSDT",
          blockers: safe ? [] : ["LATE_ORDER_EXECUTION_EVIDENCE"],
        }],
      }),
    }],
    timeoutMs: 1000,
  })

  const result = await coordinator.waitUntilSafe()

  assert.equal(result.ok, true)
  assert.equal(waitCalls, 2, "The coordinator must re-run reconciliation after the safety marker is invalidated.")
  assert.equal(safe, true)
})


test("continues serialized safety reproofs beyond the former two-attempt cap until the marker is safe", async () => {
  let waitCalls = 0
  let currentTime = 0
  const observedTimeouts = []
  let observedClock
  let safe = false
  const coordinator = createStrategyShutdownCoordinator({
    timeoutMs: 1000,
    now: () => currentTime,
    setTimeoutFn: () => "fake-deadline",
    clearTimeoutFn: () => {},
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async ({ timeoutMs, now } = {}) => {
        waitCalls += 1
        observedTimeouts.push(timeoutMs)
        observedClock = now
        currentTime += 100
        if (waitCalls === 4) {
          safe = true
        }
        return { ok: true }
      },
      isSafeToShutdown: () => safe,
      getSafetySnapshot: () => ({
        markets: [{
          symbol: "DOGEUSDT",
          blockers: safe ? [] : ["LATE_MARKET_PRICE_EVIDENCE"],
        }],
      }),
    }],
  })

  const result = await coordinator.waitUntilSafe()

  assert.equal(result.ok, true, "The shared shutdown barrier must succeed once the participant publishes a safe marker.")
  assert.equal(waitCalls, 4, "The coordinator must keep re-proving after repeated late evidence until the participant is safe.")
  assert.deepEqual(
    observedTimeouts,
    [1000, 900, 800, 700],
    "Every serialized reproof must receive only the remaining shared shutdown deadline, never a reset full timeout.",
  )
  assert.equal(safe, true, "The fourth authoritative proof must leave the participant's live safety predicate true.")
  assert.equal(observedClock(), currentTime, "The participant must use the coordinator's clock for its deadline calculations.")
})


test("reports empty markets when a failed participant omits its optional safety snapshot", async () => {
  const failure = Object.assign(new Error("Recovery evidence is unavailable"), {
    code: "RECOVERY_EVIDENCE_UNAVAILABLE",
  })
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => ({
        ok: false,
        errors: [failure],
      }),
      isSafeToShutdown: () => false,
    }],
  })

  await assert.rejects(
    coordinator.waitUntilSafe(),
    (error) => {
      assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
      const [blocker] = error.shutdownDiagnostics.strategyBlockers
      assert.equal(blocker.safetySnapshot, undefined)
      assert.deepEqual(blocker.markets, [])
      assert.deepEqual(blocker.cause, {
        name: "Error",
        code: failure.code,
        message: failure.message,
        errors: [],
      })
      return true
    },
    "A missing optional snapshot must not hide the strategy failure or fabricate market blockers.",
  )
})


test("preserves an unknown safety snapshot when a participant snapshot provider throws", async () => {
  const snapshotFailure = Object.assign(new Error("Safety snapshot read failed"), {
    code: "SAFETY_SNAPSHOT_FAILED",
  })
  const resultFailure = new Error("Strategy recovery evidence is unavailable")
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => ({
        ok: false,
        errors: [resultFailure],
      }),
      isSafeToShutdown: () => false,
      getSafetySnapshot: () => {
        throw snapshotFailure
      },
    }],
  })

  await assert.rejects(
    coordinator.waitUntilSafe(),
    (error) => {
      const [blocker] = error.shutdownDiagnostics.strategyBlockers
      assert.deepEqual(blocker.safetySnapshot, {
        status: "UNKNOWN",
        error: {
          name: "Error",
          message: snapshotFailure.message,
          code: snapshotFailure.code,
        },
      })
      assert.deepEqual(blocker.markets, [])
      return true
    },
    "A failing snapshot provider must remain visible as UNKNOWN without hiding the strategy blocker.",
  )
})


test("emits correlated DEBUG records for strategy participant safety proof", async () => {
  const records = []
  const coordinator = createStrategyShutdownCoordinator({
    shutdownCorrelationId: "shutdown-debug-session",
    logger: { debug: (record) => records.push(record) },
    timeoutMs: 750,
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown: () => true,
      getSafetySnapshot: () => ({ status: "SAFE",
        markets: [] }),
    }],
  })

  await coordinator.waitUntilSafe()

  assert.deepEqual(records.map(({ diagnosticEvent }) => diagnosticEvent), [
    "PARTICIPANT_WAIT_STARTED",
    "PARTICIPANT_WAIT_COMPLETED",
  ])
  assert.ok(records.every(({ shutdownCorrelationId,
    strategyId }) =>
    shutdownCorrelationId === "shutdown-debug-session" && strategyId === "CONSERVATIVE"))
  assert.equal(records[0].timeoutMs, 750)
  assert.equal(records[1].status, "SAFE")
})

test("records late settlement after a strategy participant safety deadline", async () => {
  const records = []
  const pendingSafety = deferred()
  const coordinator = createStrategyShutdownCoordinator({
    shutdownCorrelationId: "shutdown-timeout-session",
    logger: { debug: (record) => records.push(record) },
    timeoutMs: 25,
    setTimeoutFn: (callback) => {
      queueMicrotask(callback)
      return "participant-timeout"
    },
    clearTimeoutFn: () => {},
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: () => pendingSafety.promise,
      isSafeToShutdown: () => false,
      getSafetySnapshot: () => ({ status: "PENDING",
        markets: [] }),
    }],
  })

  await assert.rejects(coordinator.waitUntilSafe(), (error) =>
    error.shutdownDiagnostics.strategyBlockers[0].status === "TIMED_OUT")
  pendingSafety.resolve({ ok: true })
  await Promise.resolve()
  await Promise.resolve()

  assert.ok(records.some(({ diagnosticEvent,
    status }) =>
    diagnosticEvent === "PARTICIPANT_WAIT_TIMED_OUT" && status === "TIMED_OUT"))
  assert.ok(records.some(({ diagnosticEvent,
    status }) =>
    diagnosticEvent === "PARTICIPANT_PENDING_OPERATION_SETTLED" && status === "SETTLED"))
})


test("bounds strategy safety snapshots before writing correlated DEBUG diagnostics", async () => {
  const records = []
  const longDiagnosticText = "x".repeat(600)
  const blockers = Array.from({ length: 12 }, () => longDiagnosticText)
  const pendingOrders = Array.from({ length: 12 }, () => ({
    clientOrderId: longDiagnosticText,
    brokerOrderId: longDiagnosticText,
    side: "SELL",
    status: "OPEN",
    remainingQuantity: longDiagnosticText,
  }))
  const markets = [...Array(52).keys()].map((index) => ({
    symbol: `MARKET${index}USDT`,
    status: "BLOCKED",
    blockers,
    pendingOrders,
    nestedError: {
      name: "Error",
      code: longDiagnosticText,
      message: longDiagnosticText,
    },
  }))
  const coordinator = createStrategyShutdownCoordinator({
    shutdownCorrelationId: "bounded-shutdown-diagnostics",
    logger: { debug: (record) => records.push(record) },
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown: () => true,
      getSafetySnapshot: () => ({
        status: "BLOCKED",
        revision: 7,
        markets,
      }),
    }],
  })

  await coordinator.waitUntilSafe()

  const completedRecord = records.find(({ diagnosticEvent }) =>
    diagnosticEvent === "PARTICIPANT_WAIT_COMPLETED")
  const snapshot = completedRecord.safetySnapshot
  assert.equal(snapshot.marketCount, 52, "The diagnostic must preserve the total market count.")
  assert.equal(snapshot.markets.length, 50, "The diagnostic must cap the number of serialized markets.")
  assert.equal(snapshot.marketsTruncated, true, "The diagnostic must identify omitted markets.")
  assert.equal(snapshot.markets[0].blockers.length, 10, "The diagnostic must cap blockers per market.")
  assert.equal(snapshot.markets[0].blockersTruncated, true, "The diagnostic must identify omitted blockers.")
  assert.equal(snapshot.markets[0].pendingOrders.length, 10, "The diagnostic must cap pending orders per market.")
  assert.equal(snapshot.markets[0].pendingOrdersTruncated, true, "The diagnostic must identify omitted pending orders.")
  assert.equal(snapshot.markets[0].blockers[0].length, 240, "Diagnostic blocker text must be bounded.")
  assert.equal(snapshot.markets[0].pendingOrders[0].clientOrderId.length, 100, "Diagnostic order identifiers must be bounded.")
  assert.equal(snapshot.markets[0].nestedError.message.length, 240, "Nested diagnostic error messages must be bounded.")
})


function assertNormalizedSafetySnapshotDiagnostics(records) {
const completedRecords = records.filter(({ diagnosticEvent }) =>
  diagnosticEvent === "PARTICIPANT_WAIT_COMPLETED")
const arraySnapshot = completedRecords.find(({ strategyId }) =>
  strategyId === "SNAPSHOT_ARRAY").safetySnapshot
assert.equal(arraySnapshot.marketCount, 2)
assert.equal(arraySnapshot.markets[0], undefined)
assert.deepEqual(arraySnapshot.markets[1].blockers[0], {
  code: "ORDER_PENDING",
  message: "order reconciliation pending",
})
assert.equal(arraySnapshot.markets[1].blockers[1], undefined)
assert.equal(arraySnapshot.markets[1].pendingOrders[0], undefined)
assert.equal(arraySnapshot.markets[1].pendingOrders[1], "unidentified-order")
assert.equal(arraySnapshot.markets[1].nestedError, "snapshot serialization failed")
assert.equal(
  completedRecords.find(({ strategyId }) => strategyId === "SNAPSHOT_PRIMITIVE").safetySnapshot,
  "snapshot unavailable",
)
assert.deepEqual(
  completedRecords.find(({ strategyId }) => strategyId === "SNAPSHOT_OBJECT_ERROR").safetySnapshot,
  {
    status: "UNKNOWN",
    revision: 4,
    error: "snapshot provider returned invalid data",
    marketCount: 0,
    markets: [],
    marketsTruncated: false,
  },
)
assert.equal(
  Object.hasOwn(
    completedRecords.find(({ strategyId }) => strategyId === "SNAPSHOT_MISSING"),
    "safetySnapshot",
  ),
  false,
)
}

test("normalizes primitive and structured safety snapshot values before diagnostics", async () => {
  const records = []
  const participants = [
    createSafeSnapshotParticipant({
      strategyId: "SNAPSHOT_ARRAY",
      getSafetySnapshot: () => [
        null,
        {
          blockers: [
            {
              code: "ORDER_PENDING",
              message: "order reconciliation pending",
            },
            null,
          ],
          pendingOrders: [null, "unidentified-order"],
          nestedError: "snapshot serialization failed",
        },
      ],
    }),
    createSafeSnapshotParticipant({
      strategyId: "SNAPSHOT_PRIMITIVE",
      getSafetySnapshot: () => "snapshot unavailable",
    }),
    createSafeSnapshotParticipant({
      strategyId: "SNAPSHOT_OBJECT_ERROR",
      getSafetySnapshot: () => ({
        status: "UNKNOWN",
        revision: 4,
        error: "snapshot provider returned invalid data",
        markets: [],
      }),
    }),
    createSafeSnapshotParticipant({ strategyId: "SNAPSHOT_MISSING" }),
  ]
  const coordinator = createStrategyShutdownCoordinator({
    logger: {
      debug: (record) => records.push(record),
    },
    participants,
  })

  await coordinator.waitUntilSafe()

  assertNormalizedSafetySnapshotDiagnostics(records)
})
test("preserves nested aggregate participant failures and their market identity", async () => {
  const nestedFailure = Object.assign(new Error("DOGE SELL coverage is unknown"), {
    symbol: "DOGEUSDT",
    blockers: ["SELL_COVERAGE_UNKNOWN"],
  })
  const aggregateFailure = new AggregateError(
    [nestedFailure],
    "multiple strategy recovery failures",
  )
  const rootCause = Object.assign(new Error("underlying LINK recovery cause"), {
    symbol: "LINKUSDT",
    blockers: ["ORDER_RECONCILIATION_PENDING"],
  })
  const causeCarrier = new Error("LINK recovery failed", { cause: rootCause })
  const coordinator = createStrategyShutdownCoordinator({
    participants: [
      {
        strategyId: "CONSERVATIVE",
        beginShutdown() {},
        waitUntilSafe: async () => ({
          ok: false,
          errors: [aggregateFailure],
        }),
        isSafeToShutdown: () => false,
      },
      {
        strategyId: "LEGACY_POSITION_REDUCER",
        beginShutdown() {},
        waitUntilSafe: async () => ({
          ok: false,
          errors: [causeCarrier],
        }),
        isSafeToShutdown: () => false,
      },
    ],
  })

  await assert.rejects(coordinator.waitUntilSafe(), (error) => {
    const [aggregateBlocker, causeBlocker] = error.shutdownDiagnostics.strategyBlockers
    assert.equal(aggregateBlocker.cause.name, "AggregateError")
    assert.equal(aggregateBlocker.cause.errors[0].message, nestedFailure.message)
    assert.equal(aggregateBlocker.cause.errors[0].symbol, "DOGEUSDT")
    assert.deepEqual(aggregateBlocker.cause.errors[0].blockers, ["SELL_COVERAGE_UNKNOWN"])
    assert.equal(causeBlocker.cause.errors[0].message, rootCause.message)
    assert.equal(causeBlocker.cause.errors[0].symbol, "LINKUSDT")
    assert.deepEqual(causeBlocker.cause.errors[0].blockers, ["ORDER_RECONCILIATION_PENDING"])
    return true
  })
})

test("isolates synchronous participant failures and strategy diagnostic transport failures", async () => {
  const failure = Object.assign(new Error("synchronous participant failure"), {
    code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  })
  const reevaluationFailure = Object.assign(new Error("safety proof remained invalidated"), {
    code: "SHUTDOWN_SAFETY_REEVALUATION_LIMIT_EXCEEDED:2",
  })
  const coordinator = createStrategyShutdownCoordinator({
    logger: {
      debug() {
        throw new Error("strategy diagnostic transport unavailable")
      },
    },
    participants: [
      {
        strategyId: "CONSERVATIVE",
        beginShutdown() {},
        waitUntilSafe() {
          throw failure
        },
        isSafeToShutdown: () => true,
      },
      {
        strategyId: "LEGACY_POSITION_REDUCER",
        beginShutdown() {},
        waitUntilSafe() {
          throw reevaluationFailure
        },
        isSafeToShutdown: () => true,
      },
    ],
  })

  await assert.rejects(coordinator.waitUntilSafe(), (error) => {
    assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
    const [blocker, reevaluationBlocker] = error.shutdownDiagnostics.strategyBlockers
    assert.equal(blocker.status, "BLOCKED")
    assert.equal(blocker.reason, failure.code)
    assert.equal(reevaluationBlocker.status, "BLOCKED")
    assert.equal(reevaluationBlocker.reason, reevaluationFailure.code)
    return true
  })
})

test("aborts participant safety when the external signal aborts during setup", async () => {
  let abortedReads = 0
  const signal = {
    get aborted() {
      abortedReads += 1
      return abortedReads > 1
    },
    get reason() {
      return undefined
    },
    addEventListener() {
      throw new Error("A signal already aborted during setup must not register a listener")
    },
    removeEventListener() {},
  }
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: () => new Promise(() => {}),
      isSafeToShutdown: () => false,
    }],
  })

  await assert.rejects(coordinator.waitUntilSafe({ signal }), (error) => {
    assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
    const [blocker] = error.shutdownDiagnostics.strategyBlockers
    assert.equal(blocker.reason, "STRATEGY_SHUTDOWN_PARTICIPANT_FAILED")
    assert.equal(blocker.status, "FAILED")
    return true
  })
  assert.equal(abortedReads, 2)
})

test("rejects an already-aborted external signal before starting participant work", async () => {
  const controller = new AbortController()
  const reason = new Error("operator cancelled shutdown")
  controller.abort(reason)
  let waitStarted = false
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => {
        waitStarted = true
        return { ok: true }
      },
      isSafeToShutdown: () => true,
    }],
  })

  await assert.rejects(coordinator.waitUntilSafe({ signal: controller.signal }), (error) => {
    assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
    const [blocker] = error.shutdownDiagnostics.strategyBlockers
    assert.equal(blocker.reason, "STRATEGY_SHUTDOWN_PARTICIPANT_FAILED")
    assert.equal(blocker.status, "FAILED")
    return true
  })
  assert.equal(waitStarted, false)
})

test("fails closed when a strategy safety predicate throws", async () => {
  const failure = new Error("strategy safety predicate failed")
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown() {
        throw failure
      },
    }],
  })

  assert.equal(coordinator.isSafeToShutdown(), false)
  await assert.rejects(coordinator.waitUntilSafe(), (error) => {
    assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
    const [blocker] = error.shutdownDiagnostics.strategyBlockers
    assert.equal(blocker.message, failure.message)
    assert.equal(blocker.operation, "isSafeToShutdown")
    return true
  })
})

test("waits for asynchronous strategy begin gates before starting safety proof", async () => {
  const beginGate = deferred()
  let safetyWaitStarted = false
  const coordinator = createStrategyShutdownCoordinator({
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown: () => beginGate.promise,
      waitUntilSafe: async () => {
        safetyWaitStarted = true
        return { ok: true }
      },
      isSafeToShutdown: () => true,
    }],
  })

  const waiting = coordinator.waitUntilSafe()
  await Promise.resolve()
  assert.equal(safetyWaitStarted, false)
  beginGate.resolve()
  assert.equal((await waiting).ok, true)
  assert.equal(safetyWaitStarted, true)
})

test("rejects invalid participant containers, participant contracts and requested deadlines", async () => {
  assert.throws(
    () => createStrategyShutdownCoordinator({ participants: {} }),
    /participants must be an array/,
  )
  assert.throws(
    () => createStrategyShutdownCoordinator({ participants: [{}] }),
    /must expose identity and lifecycle operations/,
  )
  const coordinator = createStrategyShutdownCoordinator()
  await assert.rejects(
    coordinator.waitUntilSafe({ timeoutMs: 0 }),
    /wait timeoutMs must be a positive safe integer/,
  )
})

test("guards against reentrant safety waits before the participant operation is registered", async () => {
  let nestedWait
  let timeoutCalls = 0
  const coordinator = createStrategyShutdownCoordinator({
    setTimeoutFn: () => {
      timeoutCalls += 1
      if (timeoutCalls === 1) {
        nestedWait = coordinator.waitUntilSafe()
      }
      return timeoutCalls
    },
    clearTimeoutFn: () => {},
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown: () => true,
    }],
  })

  await assert.rejects(coordinator.waitUntilSafe(), (error) => {
    assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
    const [blocker] = error.shutdownDiagnostics.strategyBlockers
    assert.equal(blocker.reason, "STRATEGY_SHUTDOWN_PARTICIPANT_STILL_RUNNING")
    assert.equal(blocker.status, "PENDING")
    return true
  })
  assert.equal((await nestedWait).ok, true)
  assert.equal(timeoutCalls, 2)
})


test("bounds repeated completed-but-unsafe safety proofs by the shared deadline", async () => {
  let timeoutCallback
  let waitCalls = 0
  const coordinator = createStrategyShutdownCoordinator({
    timeoutMs: 1000,
    now: () => 0,
    setTimeoutFn: (callback) => {
      timeoutCallback = callback
      return "fake-deadline"
    },
    clearTimeoutFn: () => {},
    participants: [{
      strategyId: "CONSERVATIVE",
      beginShutdown() {},
      waitUntilSafe: async () => {
        waitCalls += 1
        if (waitCalls === 4) {
          timeoutCallback()
        }
        return { ok: true }
      },
      isSafeToShutdown: () => false,
      getSafetySnapshot: () => ({
        markets: [{
          symbol: "DOGEUSDT",
          blockers: ["LATE_MARKET_PRICE_EVIDENCE"],
        }],
      }),
    }],
  })

  await assert.rejects(
    coordinator.waitUntilSafe(),
    (error) => {
      assert.equal(error.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN", "The coordinator must preserve its fail-closed aggregate error.")
      const [blocker] = error.strategyBlockers
      assert.equal(blocker.reason, "STRATEGY_SHUTDOWN_PARTICIPANT_TIMED_OUT", "The shared deadline, not a proof-count limit, must terminate repeated reproofs.")
      assert.equal(blocker.status, "TIMED_OUT", "The exhausted shared deadline must remain distinguishable from a hard safety blocker.")
      return true
    },
    "A participant that remains unsafe must not keep the shutdown coordinator alive beyond its shared deadline.",
  )
  assert.equal(waitCalls, 4, "The coordinator must continue serialized reproofs until the shared deadline actually expires.")
})
