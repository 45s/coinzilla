import assert from "node:assert/strict"
import test from "node:test"
import { handleSubmissionRequestedEvent,
  handleSubmittedEvent,
  handleSubmissionFailedEvent,
  handleCancelRequestedEvent,
  handleCancelledEvent,
  handleCancelFailedEvent } from "./order-lifecycle-events.js"

const intent = (overrides = {}) => ({ clientOrderId: "client-1",
  symbol: "BTCUSDT",
  side: "BUY",
  type: "LIMIT",
  price: "10",
  quantity: "1",
  ...overrides })
const state = () => ({ ordersByClientId: new Map(),
  clientIdByBrokerId: new Map() })
const request = (...args) => {
  const [s, data = intent()] = args
  return handleSubmissionRequestedEvent({
    data: { ...data,
      status: "PENDING" },
    sequence: 1,
    state: s,
  })
}
const acknowledge = (...args) => {
  const [s, data = intent()] = args
  return handleSubmittedEvent({
    data: { ...data,
      brokerOrderId: "broker-1",
      status: "NEW" },
    name: "order.submitted",
    state: s,
  })
}
const cancel = (...args) => {
  const [s, data = {}] = args
  return handleCancelRequestedEvent({
    data: { ...intent(),
      brokerOrderId: "broker-1",
      status: "OPEN",
      executedQuantity: "0",
      reason: "USER_REQUESTED",
      ...data },
    name: "order.cancel_requested",
    sequence: 2,
    state: s,
  })
}

test("records idempotent submission intents and rejects conflicting or unresolved duplicates", () => {
  const s = state()
  request(s)
  request(s)
  assert.equal(s.ordersByClientId.size, 1)
  assert.throws(() => request(s, intent({ quantity: "2" })), /changed immutable quantity/)
  const unresolved = state()
  unresolved.ordersByClientId.set("prior", { symbol: "BTCUSDT",
    cancellationState: "UNKNOWN" })
  assert.throws(() => request(unresolved, intent({ clientOrderId: "next" })), /prior cancellation remains UNKNOWN/)
})

test("acknowledges submissions and rejects broker identity reuse and late acknowledgements", () => {
  const s = state()
  request(s)
  acknowledge(s)
  assert.equal(s.ordersByClientId.get("client-1").submissionOutcome, "ACKNOWLEDGED")
  const conflict = state()
  request(conflict)
  conflict.clientIdByBrokerId.set("broker-1", "other-client")
  assert.throws(() => acknowledge(conflict), /assigned to multiple/)
  const rejected = state()
  request(rejected)
  handleSubmissionFailedEvent({ data: { ...intent(),
    outcome: "REJECTED" },
    name: "order.submission_failed",
    state: rejected })
  assert.throws(() => acknowledge(rejected), /Rejected submission later/)
})

test("records definite and ambiguous submission failures and rejects unsupported outcomes", () => {
  const definite = state()
  request(definite)
  handleSubmissionFailedEvent({ data: { ...intent(),
    outcome: "REJECTED" },
    name: "order.submission_failed",
    state: definite })
  assert.equal(definite.ordersByClientId.get("client-1").requiresExchangeReconciliation, false)
  const unknown = state()
  request(unknown)
  handleSubmissionFailedEvent({ data: { ...intent(),
    outcome: "UNKNOWN" },
    name: "order.submission_failed",
    state: unknown })
  assert.equal(unknown.ordersByClientId.get("client-1").requiresExchangeReconciliation, true)
  const invalid = state()
  request(invalid)
  assert.throws(() => handleSubmissionFailedEvent({ data: { ...intent(),
    outcome: "OTHER" },
    name: "order.submission_failed",
    state: invalid }), /Invalid order submission outcome/)
})

test("records cancellation intent, confirmation and unconfirmed outcomes", () => {
  const confirmed = state()
  request(confirmed)
  acknowledge(confirmed)
  cancel(confirmed)
  handleCancelledEvent({ data: { ...intent(),
    brokerOrderId: "broker-1",
    status: "CANCELED",
    executedQuantity: "0" },
    name: "order.cancelled",
    sequence: 3,
    state: confirmed })
  assert.equal(confirmed.ordersByClientId.get("client-1").cancellationState, "CANCELED")
  const unknown = state()
  request(unknown)
  acknowledge(unknown)
  cancel(unknown)
  handleCancelFailedEvent({ data: { ...intent(),
    brokerOrderId: "broker-1",
    outcome: "UNCONFIRMED" },
    name: "order.cancel_failed",
    sequence: 3,
    state: unknown })
  assert.equal(unknown.ordersByClientId.get("client-1").cancellationState, "UNKNOWN")
})

test("rejects cancellation without intent, inactive status, and executed-quantity regression", () => {
  const missing = state()
  assert.throws(() => cancel(missing), /unknown clientOrderId/)
  const inactive = state()
  request(inactive)
  acknowledge(inactive)
  assert.throws(() => cancel(inactive, { status: "FILLED" }), /active order status/)
  const regression = state()
  request(regression)
  acknowledge(regression)
  regression.ordersByClientId.get("client-1").cumulativeFillQuantity = "0.5"
  assert.throws(() => cancel(regression, { executedQuantity: "0.2" }), /behind journaled fills/)
})


test("records an unconfirmed cancellation without repeating broker identity", () => {
  const pending = state()
  request(pending)
  acknowledge(pending)
  cancel(pending)
  handleCancelFailedEvent({
    data: {
      ...intent(),
      outcome: "NOT_CANCELED",
    },
    name: "order.cancel_failed",
    sequence: 4,
    state: pending,
  })
  assert.equal(pending.ordersByClientId.get("client-1").cancellationState, "UNKNOWN",
    "A cancellation failure may rely on the broker identity already durably associated with the order.")
  assert.equal(pending.ordersByClientId.get("client-1").requiresExchangeReconciliation, true,
    "An unconfirmed cancellation must continue requiring authoritative exchange reconciliation.")
})


test("rejects contradictory terminal and broker evidence in cancellation transitions", () => {
  const status = state()
  assert.throws(() => handleSubmissionRequestedEvent({
    data: { ...intent(),
      status: "NEW" },
    sequence: 1,
    state: status,
  }), /must record PENDING/)

  const changedAck = state()
  request(changedAck)
  changedAck.ordersByClientId.get("client-1").brokerOrderId = "old-broker"
  assert.throws(() => acknowledge(changedAck), /changed brokerOrderId/)

  const rejectedAck = state()
  request(rejectedAck)
  acknowledge(rejectedAck)
  assert.throws(() => handleSubmissionFailedEvent({
    data: { ...intent(),
      outcome: "REJECTED" },
    name: "order.submission_failed",
    state: rejectedAck,
  }), /Acknowledged order cannot later/)

  const brokerCollision = state()
  request(brokerCollision)
  brokerCollision.clientIdByBrokerId.set("broker-1", "other-client")
  assert.throws(() => cancel(brokerCollision), /already owned by another/)

  const overQuantity = state()
  request(overQuantity)
  acknowledge(overQuantity)
  assert.throws(() => cancel(overQuantity, { executedQuantity: "2" }), /exceeds original order quantity/)

  const failedCancellation = state()
  request(failedCancellation)
  failedCancellation.ordersByClientId.get("client-1").cancellationState = "REQUESTED"
  failedCancellation.clientIdByBrokerId.set("broker-1", "other-client")
  assert.throws(() => handleCancelFailedEvent({
    data: { ...intent(),
      brokerOrderId: "broker-1",
      outcome: "UNCONFIRMED" },
    name: "order.cancel_failed",
    sequence: 4,
    state: failedCancellation,
  }), /already owned by another/)
})
