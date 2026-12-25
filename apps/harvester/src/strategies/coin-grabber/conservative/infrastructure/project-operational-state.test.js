import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { ConservativeStrategyError, CONSERVATIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
import { createConservativeOperationalStateProjector } from "./project-operational-state.js"

function createFillRecord({ strategyId, clientOrderId = "client-fill-1" } = {}) {
  return {
    factType: "EXECUTION_FILL_APPLIED",
    factId: "fact:conservative-fill-1",
    sequence: "4",
    data: {
      clientOrderId,
      fillId: "fill:conservative-1",
      marketId: "binance:BTCUSDT",
      symbol: "BTCUSDT",
      side: "BUY",
      ...(strategyId === undefined ? {} : { strategyId }),
    },
  }
}

test("claims execution fills only when the durable order intent identifies Conservative ownership", () => {
  const projector = createConservativeOperationalStateProjector()
  const strategyState = projector.createState()
  const clientOrderId = "client-fill-1"
  const handled = projector.projectRecord({
    record: createFillRecord(),
    projectionState: {
      orderIntents: new Map([[clientOrderId, {
        clientOrderId,
        strategyId: StrategyId.COIN_GRABBER,
      }]]),
    },
    strategyState,
  })

  assert.equal(
    handled,
    true,
    "The Conservative projector must claim a fill whose durable order intent names the canonical Conservative strategy.",
  )
  assert.deepEqual(
    strategyState.cycleFillIdsByMarket.get("binance:BTCUSDT"),
    ["fill:conservative-1"],
    "Only an explicitly Conservative-owned fill may enter the Conservative recovery-cycle fill boundary.",
  )
})

test("does not claim generic or other-strategy fills as Conservative recovery inventory", () => {
  const cases = [
    {
      label: "generic fill without strategy ownership",
      strategyId: undefined,
    },
    {
      label: "Aggressive-owned fill",
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    },
    {
      label: "LPR-owned fill",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    },
  ]

  for (const scenario of cases) {
    const projector = createConservativeOperationalStateProjector()
    const strategyState = projector.createState()
    const handled = projector.projectRecord({
      record: createFillRecord({ strategyId: scenario.strategyId }),
      projectionState: { orderIntents: new Map() },
      strategyState,
    })

    assert.equal(
      handled,
      false,
      `The Conservative projector must leave ${scenario.label} to its owning strategy or the generic fill projection.`,
    )
    assert.equal(
      strategyState.cycleFillIdsByMarket.size,
      0,
      `The Conservative recovery-cycle state must not absorb ${scenario.label}.`,
    )
  }
})


test("reports duplicate Conservative recovery fill identity as a typed domain failure", () => {
  const projector = createConservativeOperationalStateProjector()
  const strategyState = projector.createState()
  const projectionState = { orderIntents: new Map([["client-fill-1", {
    clientOrderId: "client-fill-1",
    strategyId: StrategyId.COIN_GRABBER,
  }]]) }
  const record = createFillRecord()
  projector.projectRecord({ record,
projectionState,
strategyState })

  assert.throws(
    () => projector.projectRecord({ record,
projectionState,
strategyState }),
    (error) => error instanceof ConservativeStrategyError &&
      error.code === CONSERVATIVE_STRATEGY_ERROR_CODES.RECOVERY_FILL_IDENTITY_DUPLICATE &&
      error.context.fillId === "fill:conservative-1",
  )
});
