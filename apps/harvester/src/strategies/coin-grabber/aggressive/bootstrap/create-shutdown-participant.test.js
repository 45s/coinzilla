import assert from "node:assert/strict"
import test from "node:test"

import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createAggressiveShutdownParticipant } from "./create-shutdown-participant.js"

function createEngine({ results = [] } = {}) {
  const calls = []
  return {
    calls,
    beginShutdown: () => calls.push("begin"),
    stopAggressiveMarket: async (input) => {
      calls.push(input)
      return results.shift() ?? {
        ok: true,
        data: {
          stopped: true,
          safeToShutdown: true,
        },
      }
    },
  }
}

test("registers GC shutdown independently and stops each configured market", async () => {
  const engine = createEngine()
  const drained = []
  const participant = createAggressiveShutdownParticipant({
    engine,
    symbols: ["DOGEUSDT", "ADAUSDT"],
    drainUserDataEvents: async () => drained.push("drain"),
  })

  assert.equal(participant.strategyId, StrategyId.COIN_GRABBER_AGGRESSIVE,
    "GC shutdown must be registered under its own strategy identity.")
  participant.beginShutdown()
  const result = await participant.waitUntilSafe()

  assert.equal(result.ok,
    true,
    "The GC shutdown participant must complete when every market proves safe.")
  assert.equal(participant.isSafeToShutdown(),
    true,
    "GC shutdown safety requires every configured market to be proven.")
  assert.deepEqual(engine.calls.slice(1).map((call) => call.symbol), ["DOGEUSDT", "ADAUSDT"],
    "Every configured GC market must be stopped independently.")
  assert.ok(engine.calls.slice(1).every((call) => call.shutdownRecoveryOnly === true),
    "Shutdown must use recovery-only evaluation for every GC market.")
  assert.equal(drained.length, 0,
    "The event drain callback is passed to the stop workflow rather than invoked by the participant.")
})

test("blocks process shutdown while GC inventory remains despite valid per-lot SELL coverage", async () => {
  const engine = createEngine({
    results: [{
      ok: true,
      data: {
        stopped: true,
        safeToShutdown: false,
        sellCoverage: {
          activeLotCount: 1,
          activeSellOrderCount: 1,
        },
      },
    }],
  })
  const participant = createAggressiveShutdownParticipant({
    engine,
    symbols: ["DOGEUSDT"],
  })

  await participant.waitUntilSafe()
  const snapshot = participant.getSafetySnapshot()

  assert.equal(participant.isSafeToShutdown(),
    false,
    "In-memory GC inventory cannot survive process shutdown without durable replay.")
  assert.equal(snapshot.status, "BLOCKED",
    "The participant must block shutdown even when a per-lot SELL remains active.")
  assert.equal(snapshot.markets[0].blockers[0].code,
    "GC_DURABLE_RESTART_REPLAY_NOT_IMPLEMENTED",
    "The shutdown blocker must identify the missing durable restart guarantee.")
})

test("keeps shutdown blocked when a GC market cannot prove originating-lot SELL coverage", async () => {
  const engine = createEngine({
    results: [{
      ok: false,
      errors: [new Error("GC SELL coverage missing")],
    }],
  })
  const participant = createAggressiveShutdownParticipant({
    engine,
    symbols: ["DOGEUSDT"],
  })

  const result = await participant.waitUntilSafe()
  const snapshot = participant.getSafetySnapshot()

  assert.equal(result.ok,
    true,
    "A blocked market must return an evaluated safety result for the coordinator to inspect.")
  assert.equal(participant.isSafeToShutdown(),
    false,
    "The process must not shut down while GC SELL coverage remains unproven.")
  assert.equal(snapshot.status, "BLOCKED",
    "The participant snapshot must expose the unresolved GC shutdown state.")
  assert.equal(snapshot.markets[0].blockers[0].message, "GC SELL coverage missing",
    "The shutdown blocker must preserve the exact missing-coverage reason.")
})



test("records correlated DEBUG outcomes for each aggressive shutdown market", async () => {
  const records = []
  const engine = createEngine()
  const participant = createAggressiveShutdownParticipant({
    engine,
    symbols: ["DOGEUSDT", "ADAUSDT"],
    logger: { debug: (record) => records.push(record) },
    shutdownCorrelationId: "aggressive-shutdown-debug-session",
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.deepEqual(records.map(({ symbol,
    status }) => [symbol, status]), [
    ["DOGEUSDT", "STARTED"],
    ["DOGEUSDT", "SAFE"],
    ["ADAUSDT", "STARTED"],
    ["ADAUSDT", "SAFE"],
  ])
  assert.ok(records.every(({ shutdownCorrelationId,
    strategyId }) =>
    shutdownCorrelationId === "aggressive-shutdown-debug-session" &&
    strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE))
})


test("records thrown aggressive market shutdown failures without marking the market safe", async () => {
  const records = []
  const failure = Object.assign(new Error("aggressive market shutdown failed"), {
    code: "AGGRESSIVE_MARKET_STOP_FAILED",
  })
  const engine = createEngine()
  engine.stopAggressiveMarket = async () => {
    throw failure
  }
  const participant = createAggressiveShutdownParticipant({
    engine,
    symbols: ["DOGEUSDT"],
    logger: { debug: (record) => records.push(record) },
    shutdownCorrelationId: "aggressive-shutdown-failure-session",
  })

  const result = await participant.waitUntilSafe()
  const snapshot = participant.getSafetySnapshot()

  assert.equal(result.ok, true, "A caught market failure must be returned as an evaluated blocked result.")
  assert.equal(participant.isSafeToShutdown(), false)
  assert.equal(snapshot.markets[0].status, "BLOCKED")
  assert.equal(snapshot.markets[0].blockers[0].message, failure.message)
  assert.ok(records.some(({ status, failureCode, failureName }) =>
    status === "FAILED" &&
    failureCode === failure.code &&
    failureName === "Error"))
})

test("does not let aggressive shutdown diagnostics alter market safety", async () => {
  const engine = createEngine()
  const participant = createAggressiveShutdownParticipant({
    engine,
    symbols: ["DOGEUSDT"],
    logger: {
      debug() {
        throw new Error("aggressive diagnostic transport unavailable")
      },
    },
  })

  const result = await participant.waitUntilSafe()

  assert.equal(result.ok, true)
  assert.equal(participant.isSafeToShutdown(), true)
})

test("honors an already-aborted aggressive shutdown signal before touching any market", async () => {
  const engine = createEngine()
  const participant = createAggressiveShutdownParticipant({
    engine,
    symbols: ["DOGEUSDT"],
  })
  const controller = new AbortController()
  const reason = new Error("operator shutdown cancelled")
  controller.abort(reason)

  await assert.rejects(
    participant.waitUntilSafe({ signal: controller.signal }),
    (error) => error === reason,
  )
  assert.deepEqual(engine.calls, [], "An aborted signal must prevent every aggressive market operation.")
})
