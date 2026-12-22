import assert from "node:assert/strict"
import test from "node:test"
import { createLegacyPositionReducerBrokerExecutionDiagnostic } from "./create-broker-execution-diagnostic.js"

test("LPR execution diagnostic owns strategy filtering and preserves safe lifecycle context", () => {
  const records = []
  const trace = createLegacyPositionReducerBrokerExecutionDiagnostic({
    enabled: true,
    logger: { debug: (record) => records.push(record) },
  })
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: "position-1",
    purpose: "RECOVERY_SELL",
  }
  trace({
    stage: "place_order.request",
    ownership,
    order: { side: "SELL" },
  })
  trace({
    stage: "place_order.request",
    ownership: { strategyId: "CG_conservative" },
  })
  assert.equal(records.length, 1)
  assert.equal(records[0].message, "LPR_ORDER_TRACE broker.place_order.request")
  assert.equal(records[0].ownership.positionId, "position-1")
})

test("LPR execution diagnostic is silent when disabled", () => {
  let calls = 0
  const trace = createLegacyPositionReducerBrokerExecutionDiagnostic({
    enabled: false,
    logger: { debug: () => { calls += 1 } },
  })
  trace({
    stage: "place_order.request",
    ownership: { strategyId: "legacy-position-reducer" },
  })
  assert.equal(calls, 0)
})
