import test from "node:test"
import assert from "node:assert/strict"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "./create-harvester-strategy-submission-ownership-validator.js"

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()

const legacyPositionReducerOwnership = Object.freeze({
  strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  purpose: "RECOVERY_SELL",
  positionId: "position-1",
  cycleId: "cycle-1",
})
const legacyPositionReducerSellOrder = Object.freeze({ side: "SELL" })

test("returns immutable ownership for a matching Legacy Position Reducer submission", () => {
  const ownership = validateStrategySubmissionOwnership({
    order: legacyPositionReducerSellOrder,
    purpose: "RECOVERY_SELL",
    ownership: legacyPositionReducerOwnership,
  })

  assert.deepEqual(
    ownership,
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "position-1",
      purpose: "RECOVERY_SELL",
      cycleId: "cycle-1",
    },
    "A valid Legacy Position Reducer submission must retain its exact strategy, Position, and cycle identity.",
  )
  assert.equal(
    Object.isFrozen(ownership),
    true,
    "Normalized Legacy Position Reducer ownership must be immutable before persistence.",
  )
})

test("rejects ownership metadata from a strategy outside the supported CG and LPR strategies", () => {
  assert.throws(
    () => validateStrategySubmissionOwnership({
      order: legacyPositionReducerSellOrder,
      purpose: "RECOVERY_SELL",
      ownership: {
        ...legacyPositionReducerOwnership,
        strategyId: "UNREGISTERED_STRATEGY",
      },
    }),
    /no registered policy/i,
    "A submission owned by an unsupported strategy must not be persisted as CG or LPR activity.",
  )
})

test("rejects ownership metadata for a different submission purpose", () => {
  assert.throws(
    () => validateStrategySubmissionOwnership({
      order: legacyPositionReducerSellOrder,
      purpose: "RECOVERY_SELL",
      ownership: {
        ...legacyPositionReducerOwnership,
        purpose: "RECOVERY_BUY",
      },
    }),
    /strategy and purpose/,
    "Ownership purpose must match the purpose of the canonical order submission.",
  )
})

test("rejects Legacy Position Reducer ownership metadata for an unowned submission", () => {
  assert.throws(
    () => validateStrategySubmissionOwnership({
      purpose: null,
      ownership: legacyPositionReducerOwnership,
    }),
    /Unowned order submissions/,
    "An unowned submission must not acquire Legacy Position Reducer ownership metadata.",
  )
})


const conservativeOwnership = Object.freeze({
  strategyId: StrategyId.COIN_GRABBER,
  purpose: "RECOVERY_SELL",
  positionId: "position:cg:dogeusdt",
})

test("accepts a Conservative recovery SELL with exact CG Position ownership and no LPR cycle identity", () => {
  const ownership = validateStrategySubmissionOwnership({
    order: legacyPositionReducerSellOrder,
    purpose: "RECOVERY_SELL",
    ownership: conservativeOwnership,
  })

  assert.deepEqual(
    ownership,
    {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "position:cg:dogeusdt",
      purpose: "RECOVERY_SELL",
    },
    "A valid Conservative recovery SELL must preserve CG strategy and Position identity without being relabeled as RS.",
  )
  assert.equal(Object.isFrozen(ownership), true, "Normalized CG ownership must be immutable before durable persistence.")
})

test("rejects a recovery SELL when strategy ownership is missing", () => {
  assert.throws(
    () => validateStrategySubmissionOwnership({
      order: legacyPositionReducerSellOrder,
      purpose: "RECOVERY_SELL",
    }),
    /explicit strategy.*Position/i,
    "A recovery SELL without explicit originating strategy and Position ownership must fail closed.",
  )
})

test("rejects Conservative ownership when it carries an LPR-only cycle identity", () => {
  assert.throws(
    () => validateStrategySubmissionOwnership({
      order: legacyPositionReducerSellOrder,
      purpose: "RECOVERY_SELL",
      ownership: {
        ...conservativeOwnership,
        cycleId: "rs-cycle-1",
      },
    }),
    /cycle|ownership/i,
    "A CG Position must not acquire an LPR cycle identity through shared submission infrastructure.",
  )
})


test("rejects a CG owner using the Legacy Position Reducer BUY purpose", () => {
  assert.throws(
    () => validateStrategySubmissionOwnership({
      order: {
        ...legacyPositionReducerSellOrder,
        side: "BUY",
      },
      purpose: "RECOVERY_BUY",
      ownership: {
        ...conservativeOwnership,
        purpose: "RECOVERY_BUY",
      },
    }),
    /purpose must match its canonical order side/,
    "A valid CG Position must not be accepted as a Legacy Position Reducer BUY.",
  )
})

test("rejects an LPR owner using a Conservative-only purpose", () => {
  assert.throws(
    () => validateStrategySubmissionOwnership({
      order: {
        ...legacyPositionReducerSellOrder,
        side: "BUY",
      },
      purpose: "CONSERVATIVE_BUY",
      ownership: {
        ...legacyPositionReducerOwnership,
        purpose: "CONSERVATIVE_BUY",
      },
    }),
    /Legacy Position Reducer submission purpose must match its canonical order side/,
    "A valid LPR cycle must not be accepted as a Conservative BUY.",
  )
})


test("rejects optional order IDs that conflict with the canonical order", () => {
  const order = {
    side: "SELL",
    clientOrderId: "canonical-client-id",
    brokerOrderId: "canonical-broker-id",
  }

  assert.throws(
    () => validateStrategySubmissionOwnership({
      order,
      purpose: "RECOVERY_SELL",
      ownership: {
        ...legacyPositionReducerOwnership,
        clientOrderId: "different-client-id",
      },
    }),
    /clientOrderId must match/,
    "Ownership must not attach a different client order ID to the canonical order.",
  )
  assert.throws(
    () => validateStrategySubmissionOwnership({
      order,
      purpose: "RECOVERY_SELL",
      ownership: {
        ...legacyPositionReducerOwnership,
        brokerOrderId: "different-broker-id",
      },
    }),
    /brokerOrderId must match/,
    "Ownership must not attach a different broker order ID to the canonical order.",
  )
})


test("normalizes historical strategy IDs before persisting canonical LPR submission ownership", () => {
  const ownership = validateStrategySubmissionOwnership({
    order: legacyPositionReducerSellOrder,
    purpose: "RECOVERY_SELL",
    ownership: {
      ...legacyPositionReducerOwnership,
      strategyId: "RS_recoverySeller",
    },
  })

  assert.deepEqual(ownership, {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "position-1",
    purpose: "RECOVERY_SELL",
    cycleId: "cycle-1",
  }, "Historical ownership facts must remain readable while normalized/new durable writes use the canonical LPR identity.")
})


test("accepts Aggressive GRID_SELL ownership only with its originating inventory lot", () => {
  const ownership = validateStrategySubmissionOwnership({
    order: legacyPositionReducerSellOrder,
    purpose: "GRID_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: "GC-aggressive:ADAUSDT",
      purpose: "GRID_SELL",
      inventoryLotId: "buy-fill-1",
    },
  })
  assert.deepEqual(ownership, {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "GC-aggressive:ADAUSDT",
    purpose: "GRID_SELL",
    inventoryLotId: "buy-fill-1",
  }, "Aggressive grid SELL ownership must preserve the originating inventory lot and must not be normalized as Conservative or LPR.")
})
