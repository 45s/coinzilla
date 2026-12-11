import test from "node:test"
import assert from "node:assert/strict"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import {
  captureAggressiveGridAnchor,
  reconcileAggressiveGridRuntimeState,
  reserveAggressiveGridBuy,
} from "../../../domain/strategies/aggressive/aggressive-grid-runtime-state.js"
import { createPortfolioCapabilities } from "./create-portfolio-capabilities.js"

function createCapabilities() {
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
    state,
    capabilities: createPortfolioCapabilities({
      state,
      enqueueTransition,
      collectThirdAssetCommissions: () => new Map(),
      captureThirdAssetCommissionBaselines: async () => undefined,
      logger: {},
    }),
  }
}

test("serializes immutable Aggressive grid transitions through the account queue", async () => {
  const { capabilities } = createCapabilities()
  const first = capabilities.transitionAggressiveGridState({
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
  const second = capabilities.transitionAggressiveGridState({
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

  assert.equal(
    reserved.gridAnchorPrice,
    "100",
    "The second transition must observe the first committed immutable grid state.",
  )
  assert.equal(
    reserved.reservedQuote,
    "25",
    "The serialized grid transition must preserve the exact quote reservation.",
  )
  assert.deepEqual(
    reserved.occupiedLevels,
    [1],
    "The committed reservation must occupy its originating grid level.",
  )
  assert.equal(
    capabilities.getAggressiveGridState({ marketId: "market:BTCUSDT" }),
    reserved,
    "The strategy capability must publish the exact committed immutable state.",
  )
})

test("isolates Aggressive grid state by account and rejects invalid transition identity", async () => {
  const first = createCapabilities()
  const second = createCapabilities()

  await first.capabilities.transitionAggressiveGridState({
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

  assert.equal(
    second.capabilities.getAggressiveGridState({ marketId: "market:BTCUSDT" }),
    undefined,
    "A different account workflow must not observe another account's grid state.",
  )
  assert.throws(
    () => first.capabilities.getAggressiveGridState({ marketId: "" }),
    /requires marketId/,
    "Grid-state lookup must reject an empty market identity.",
  )
  assert.throws(
    () => first.capabilities.transitionAggressiveGridState({
      marketId: "",
      gridDepth: 3,
      transition: (state) => state,
    }),
    /requires marketId/,
    "Grid-state transitions must reject an empty market identity.",
  )
})

nodeTest("exposes Aggressive accounting and inventory operations from the composed Portfolio capabilities", () => {
  const { capabilities } = createCapabilities()

  assert.equal(typeof capabilities.updateAggressiveTradingAccounting, "function")
  assert.equal(typeof capabilities.getAggressiveInventoryBasisLedger, "function")
  assert.equal(typeof capabilities.reconcileAggressiveGridBuyOrderTerminal, "function")
  assert.equal(typeof capabilities.reconcileAggressiveGridSellOrderTerminal, "function")
})
