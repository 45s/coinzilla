import assert from "node:assert/strict"
import test from "node:test"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import {
  captureAggressiveGridAnchor,
  reconcileAggressiveGridRuntimeState,
  reserveAggressiveGridBuy,
} from "../../../strategies/coin-grabber/aggressive/domain/aggressive-grid-runtime-state.js"
import { createAggressiveGridStateWorkflow } from "./create-grid-state-workflow.js"

function createStateWorkflow() {
  const state = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    updateQueue: Promise.resolve(),
  }
  const enqueueTransition = (transition) => {
    const task = state.updateQueue.then(transition)
    state.updateQueue = task.then(() => undefined, () => undefined)
    return task
  }
  return {
    workflow: createAggressiveGridStateWorkflow({
      state,
      enqueueTransition,
    }),
  }
}

test("serializes immutable Aggressive grid transitions through the account queue", async () => {
  const { workflow } = createStateWorkflow()
  const first = workflow.transitionAggressiveGridState({
    marketId: "market:BTCUSDT",
    gridDepth: 3,
    transition: (state) => captureAggressiveGridAnchor({
      state: reconcileAggressiveGridRuntimeState({
        state,
        snapshot: {
          complete: true,
          buyReservations: [],
          activeLots: [],
        },
      }),
      gridAnchorPrice: "100",
    }),
  })
  const second = workflow.transitionAggressiveGridState({
    marketId: "market:BTCUSDT",
    gridDepth: 3,
    transition: (state) => reserveAggressiveGridBuy({
      state,
      reservation: {
        reservationId: "gc-grid-buy",
        level: 1,
        quoteCommitment: "25",
      },
    }),
  })

  const [, reserved] = await Promise.all([first, second])

  assert.equal(reserved.gridAnchorPrice, "100")
  assert.equal(reserved.reservedQuote, "25")
  assert.deepEqual(reserved.occupiedLevels, [1])
  assert.equal(workflow.getAggressiveGridState({ marketId: "market:BTCUSDT" }), reserved)
})

test("isolates Aggressive grid state by account and rejects invalid transition identity", async () => {
  const first = createStateWorkflow()
  const second = createStateWorkflow()

  await first.workflow.transitionAggressiveGridState({
    marketId: "market:BTCUSDT",
    gridDepth: 3,
    transition: (state) => captureAggressiveGridAnchor({
      state: reconcileAggressiveGridRuntimeState({
        state,
        snapshot: {
          complete: true,
          buyReservations: [],
          activeLots: [],
        },
      }),
      gridAnchorPrice: "100",
    }),
  })

  assert.equal(second.workflow.getAggressiveGridState({ marketId: "market:BTCUSDT" }), undefined)
  assert.throws(
    () => first.workflow.getAggressiveGridState({ marketId: "" }),
    /requires marketId/,
  )
  assert.throws(
    () => first.workflow.transitionAggressiveGridState({
      marketId: "",
      gridDepth: 3,
      transition: (state) => state,
    }),
    /requires marketId/,
  )
})
