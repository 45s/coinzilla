import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createAggressiveOperationalStateProjector } from "./project-operational-state.js"

function createProjectionFixture({ strategyId = StrategyId.COIN_GRABBER_AGGRESSIVE } = {}) {
  const projector = createAggressiveOperationalStateProjector()
  const strategyState = projector.createState()
  const clientOrderId = "aggressive-grid-buy-1"
  const intent = {
    clientOrderId,
    strategyId,
    purpose: "GRID_BUY",
    marketId: "binance:BTCUSDT",
    symbol: "BTCUSDT",
    side: "BUY",
  }
  const record = {
    factType: "EXECUTION_FILL_APPLIED",
    factId: "fact:aggressive-fill-1",
    sequence: "4",
    data: {
      clientOrderId,
      fillId: "fill:aggressive-1",
      marketId: intent.marketId,
      symbol: intent.symbol,
      side: intent.side,
      strategyId,
      quantity: "1",
    },
  }
  return {
    projector,
    strategyState,
    projectionState: { orderIntents: new Map([[clientOrderId, intent]]) },
    record,
  }
}

test("projects Aggressive grid execution fills under the Aggressive bounded context", () => {
  const fixture = createProjectionFixture()

  const handled = fixture.projector.projectRecord({
    record: fixture.record,
    projectionState: fixture.projectionState,
    strategyState: fixture.strategyState,
  })

  assert.equal(handled, true)
  assert.deepEqual(fixture.strategyState.executionFills, [{
    ...fixture.record.data,
    factId: fixture.record.factId,
    sequence: fixture.record.sequence,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: "GRID_BUY",
  }])
})

test("does not claim fills owned by another strategy", () => {
  const fixture = createProjectionFixture({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })

  const handled = fixture.projector.projectRecord({
    record: fixture.record,
    projectionState: fixture.projectionState,
    strategyState: fixture.strategyState,
  })

  assert.equal(handled, false)
  assert.deepEqual(fixture.strategyState.executionFills, [])
})

test("fails closed when an Aggressive fill has no durable grid-order intent", () => {
  const fixture = createProjectionFixture()
  fixture.projectionState.orderIntents.clear()

  assert.throws(
    () => fixture.projector.projectRecord({
      record: fixture.record,
      projectionState: fixture.projectionState,
      strategyState: fixture.strategyState,
    }),
    /missing or contradictory durable grid-order ownership/,
  )
})
