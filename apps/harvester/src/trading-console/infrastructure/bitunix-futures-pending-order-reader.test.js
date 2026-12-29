import assert from "node:assert/strict"
import test from "node:test"
import {
  readBitunixPendingConditionalOrders,
  readBitunixPendingOrders,
} from "./bitunix-futures-pending-order-reader.js"

test("reads every pending order page and advances by the received item count", async () => {
  const offsets = []
  const result = await readBitunixPendingOrders({
    broker: {
      async getFuturesPendingOrders({ limit, skip }) {
        offsets.push(skip)
        const orders = skip === 0
          ? [...Array(limit).keys()].map(index => ({ id: String(index) }))
          : [{ id: "100" }]
        return {
          ok: true,
          data: {
            orders,
            total: 101,
          },
        }
      },
    },
  })
  assert.deepEqual(offsets, [0, 100],
    "The adapter must request every page until the exchange-reported order total is complete.")
  assert.equal(result.data.length, 101,
    "The adapter must return the complete account-wide pending-order snapshot.")
})

test("fails closed when pending-order pagination ends before the reported total", async () => {
  const result = await readBitunixPendingOrders({
    broker: {
      async getFuturesPendingOrders() {
        return {
          ok: true,
          data: {
            orders: [],
            total: 1,
          },
        }
      },
    },
  })
  assert.equal(result.ok, false,
    "An incomplete order snapshot must never be accepted as a reconciled account view.")
})

test("reads all pending conditional-order pages until a short page", async () => {
  const offsets = []
  const result = await readBitunixPendingConditionalOrders({
    broker: {
      async getFuturesPendingTpSlOrders({ limit, skip }) {
        offsets.push(skip)
        const data = skip === 0
          ? [...Array(limit).keys()].map(index => ({ id: String(index) }))
          : [{ id: "100" }]
        return {
          ok: true,
          data,
        }
      },
    },
  })
  assert.deepEqual(offsets, [0, 100],
    "The adapter must continue fetching conditional orders while a full page is returned.")
  assert.equal(result.data.length, 101,
    "The adapter must return every pending conditional order to the generic application port.")
})
