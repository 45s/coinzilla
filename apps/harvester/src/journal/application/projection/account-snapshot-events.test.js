import assert from "node:assert/strict"
import test from "node:test"
import { handleAccountSnapshotEvent } from "./account-snapshot-events.js"

function createInput() {
  return {
    data: {
      phase: "OPENING",
      sourceTime: 100,
      auditStatus: "COMPLETE",
      balances: [{ asset: "USDT",
        free: "2",
        locked: "1",
        total: "3" }],
      auditReasons: [],
    },
    fileName: "session.jsonl",
    sequence: 1,
    session: { started: false,
      tradingEnabled: false,
      hasTradingActivity: false,
      closingSnapshotCount: 0 },
    state: { accountSnapshots: [] },
  }
}

test("projects a validated opening account snapshot", () => {
  const input = createInput()
  handleAccountSnapshotEvent(input)
  assert.equal(input.state.accountSnapshots.length, 1)
  assert.deepEqual(input.state.accountSnapshots[0].balances[0], {
    asset: "USDT",
    free: "2",
    locked: "1",
    total: "3",
  })
})

test("projects a complete closing snapshot once for a trading session", () => {
  const input = createInput()
  input.data.phase = "CLOSING"
  input.session.started = true
  input.session.tradingEnabled = true
  handleAccountSnapshotEvent(input)
  assert.equal(input.session.closingSnapshotCount, 1)
  assert.equal(input.session.hasCompleteClosingSnapshot, true)
})

test("projects incomplete snapshots with explicit audit reasons", () => {
  const input = createInput()
  input.data.phase = "RECOVERY"
  input.data.auditStatus = "INCOMPLETE"
  input.data.auditReasons = ["BALANCE_MISMATCH"]
  input.session.started = true
  handleAccountSnapshotEvent(input)
  assert.deepEqual(input.state.accountSnapshots[0].auditReasons, ["BALANCE_MISMATCH"])
})

test("rejects invalid account snapshot metadata and accounting invariants", () => {
  const cases = [
    ["invalid phase", (x) => { x.data.phase = "UNKNOWN" }, /phase is invalid/],
    ["recovery before session start", (x) => { x.data.phase = "RECOVERY" }, /requires a started/],
    ["preflight after activity", (x) => { x.data.phase = "PREFLIGHT"; x.session.started = true }, /must precede trading activity/],
    ["invalid audit status", (x) => { x.data.auditStatus = "UNKNOWN" }, /auditStatus is invalid/],
    ["negative source time", (x) => { x.data.sourceTime = -1 }, /non-negative safe integer/],
    ["backwards source time", (x) => { x.session.lastAccountSnapshotSourceTime = 101 }, /moved backwards/],
    ["non-array balances", (x) => { x.data.balances = null }, /must be arrays/],
    ["non-array audit reasons", (x) => { x.data.auditReasons = null }, /must be arrays/],
    ["incorrect balance total", (x) => { x.data.balances[0].total = "4" }, /does not equal free plus locked/],
    ["duplicate asset balances", (x) => { x.data.balances.push({ ...x.data.balances[0] }) }, /duplicate asset/],
    ["invalid audit reason", (x) => { x.data.auditReasons = [null] }, /must be a non-empty string/],
    ["complete snapshot with reasons", (x) => { x.data.auditReasons = ["INCOMPLETE"] }, /cannot contain audit reasons/],
    ["incomplete snapshot without reasons", (x) => { x.data.auditStatus = "INCOMPLETE" }, /requires audit reasons/],
    ["closing before session start", (x) => { x.data.phase = "CLOSING" }, /requires a started trading-enabled session/],
    ["closing without trading enabled", (x) => { x.data.phase = "CLOSING"; x.session.started = true }, /requires a started trading-enabled session/],
    ["duplicate closing snapshot", (x) => { x.data.phase = "CLOSING"; x.session.started = true; x.session.tradingEnabled = true; x.session.closingSnapshotCount = 1 }, /multiple closing/],
  ]
  for (const [label, mutate, expected] of cases) {
    const input = createInput()
    mutate(input)
    assert.throws(() => handleAccountSnapshotEvent(input), expected, label)
  }
})
