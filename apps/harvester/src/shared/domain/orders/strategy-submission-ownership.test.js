import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../strategy-ids.js"
import { StrategySubmissionOwnershipError, createStrategySubmissionOwnershipValidator } from "./strategy-submission-ownership.js"

test("dispatches normalized ownership to the strategy-owned validator without embedding policy", () => {
  let received
  const validate = createStrategySubmissionOwnershipValidator({
    validatorsByStrategyId: {
      [StrategyId.LEGACY_POSITION_REDUCER]: (input) => {
        received = input
        return Object.freeze({
          strategyId: input.strategyId,
          purpose: input.purpose,
        })
      },
    },
  })
  const result = validate({
    order: {
      side: "SELL",
      clientOrderId: "client-1",
    },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: "RS_recoverySeller",
      positionId: "position-1",
      cycleId: "cycle-1",
      purpose: "RECOVERY_SELL",
      clientOrderId: "client-1",
    },
  })
  assert.deepEqual(result, {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    purpose: "RECOVERY_SELL",
  })
  assert.equal(received.ownership.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(Object.isFrozen(received.ownership), true)
})

test("keeps unowned submissions free of strategy ownership", () => {
  const validate = createStrategySubmissionOwnershipValidator({ validatorsByStrategyId: {} })
  assert.equal(validate({
    order: { side: "BUY" },
    purpose: null,
  }), undefined)
  assert.throws(() => validate({
    order: { side: "BUY" },
    purpose: null,
    ownership: { strategyId: StrategyId.COIN_GRABBER },
  }), (error) => error instanceof StrategySubmissionOwnershipError &&
    error.code === "HARVESTER_UNOWNED_SUBMISSION_HAS_OWNERSHIP")
})

test("fails closed when the strategy has no registered ownership policy", () => {
  const validate = createStrategySubmissionOwnershipValidator({ validatorsByStrategyId: {} })
  assert.throws(() => validate({
    order: { side: "SELL" },
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position-1",
      cycleId: "cycle-1",
      purpose: "RECOVERY_SELL",
    },
  }), (error) => error instanceof StrategySubmissionOwnershipError &&
    error.name === "StrategySubmissionOwnershipError" &&
    error.code === "HARVESTER_SUBMISSION_OWNERSHIP_POLICY_NOT_REGISTERED" &&
    error.context.strategyId === StrategyId.LEGACY_POSITION_REDUCER)
})
