import assert from "node:assert/strict"
import test from "node:test"

import { resolveSellEligibility } from "./transition-sell-eligibility.js"

const eligibleSnapshot = {
  activeOrders: [],
  cycleState: {
    status: "ACCUMULATING",
  },
  strategyStopped: false,
  marketPaused: false,
  reconciliationComplete: true,
  sellAdmissionBlocked: false,
  recoveryPosition: {
    quantity: "2",
  },
}

test("SELL eligibility passes only when order, cycle, runtime and inventory gates pass", () => {
  const result = resolveSellEligibility({ snapshot: eligibleSnapshot })

  assert.equal(result.eligible, true)
  assert.equal(result.reasonCode, "SELL_ELIGIBLE")
  assert.deepEqual(result.failedGates, [])
})

test("SELL eligibility reports independent runtime and inventory blockers", () => {
  const result = resolveSellEligibility({
    snapshot: {
      ...eligibleSnapshot,
      strategyStopped: true,
      recoveryPosition: {
        quantity: "0",
      },
    },
  })

  assert.equal(result.eligible, false)
  assert.deepEqual(result.failedGates, [
    "STRATEGY_RUNNING",
    "RECOVERY_INVENTORY_PRESENT",
  ])
})


test("SELL eligibility preserves every independent order and runtime blocker", () => {
  const result = resolveSellEligibility({
    snapshot: {
      ...eligibleSnapshot,
      activeOrders: [
        {
          side: "BUY",
          ownership: { strategyId: "legacy-position-reducer" },
          status: "PARTIALLY_FILLED",
        },
        {
          side: "BUY",
          ownership: { strategyId: "legacy-position-reducer" },
          status: "PARTIALLY_FILLED",
        },
        {
          side: "SELL",
          ownership: { strategyId: "legacy-position-reducer" },
          status: "NEW",
        },
      ],
      cycleState: { status: "CLOSED" },
      sellAdmissionBlocked: true,
      marketPaused: true,
      reconciliationComplete: false,
    },
  })

  assert.deepEqual(result.failedGates, [
    "BLOCKING_ACTIVE_ORDERS_ABSENT",
    "AT_MOST_ONE_PARTIALLY_FILLED_RECOVERY_BUY",
    "CYCLE_ACCUMULATING",
    "SELL_ADMISSION_OPEN",
    "MARKET_UNPAUSED",
    "RECONCILIATION_COMPLETE",
  ])
})
