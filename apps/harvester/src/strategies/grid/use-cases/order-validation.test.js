import test from "node:test"
import assert from "node:assert/strict"
import { getOrderIdentity } from "./order-validation.js"

test("prefers canonical broker identity over fallback order identifiers", () => {
  assert.equal(getOrderIdentity({
    brokerOrderId: "broker-1",
    orderId: "legacy-1",
    id: "id-1",
  }), "broker-1")
  assert.equal(getOrderIdentity({ id: "id-2" }), "id-2")
})
