import assert from "node:assert/strict"
import test from "node:test"
import { resolveBrokerHistoryCapabilities } from "./resolve-broker-history-capabilities.js"

const REQUIRED = [
  "READ_CANONICAL_ORDER_HISTORY",
  "READ_CANONICAL_ORDER",
  "READ_FILLS",
]

function createCapabilities(overrides = {}) {
  const statuses = new Map([
    ...REQUIRED.map((type) => [type, "SUPPORTED"]),
    ["READ_OPEN_ORDERS", "SUPPORTED"],
    ...Object.entries(overrides),
  ])
  return {
    getStatus: ({ type }) => statuses.get(type) ?? "UNKNOWN",
  }
}

test("requires declared canonical order and fill history capabilities", () => {
  const result = resolveBrokerHistoryCapabilities({
    broker: {
      capabilities: createCapabilities({
        READ_CANONICAL_ORDER_HISTORY: "UNSUPPORTED",
      }),
    },
  })

  assert.deepEqual(result.missingRequired, ["READ_CANONICAL_ORDER_HISTORY"])
  assert.equal(result.skipOpenOrdersSnapshot, false)
})

test("treats current open-order snapshots as an optional capability", () => {
  const result = resolveBrokerHistoryCapabilities({
    broker: {
      capabilities: createCapabilities({
        READ_OPEN_ORDERS: "UNSUPPORTED",
      }),
    },
  })

  assert.deepEqual(result.missingRequired, [])
  assert.equal(result.skipOpenOrdersSnapshot, true)
})

test("preserves method-based compatibility when capability metadata is absent", () => {
  assert.deepEqual(
    resolveBrokerHistoryCapabilities({
      broker: {
        getOpenOrders() {},
      },
    }),
    {
      missingRequired: REQUIRED,
      skipOpenOrdersSnapshot: false,
    },
  )
  assert.equal(
    resolveBrokerHistoryCapabilities({ broker: {} }).skipOpenOrdersSnapshot,
    true,
  )
})

test("reads serialized broker capability metadata", () => {
  const result = resolveBrokerHistoryCapabilities({
    broker: {
      capabilities: {
        capabilities: [
          ...REQUIRED.map((type) => ({
            type,
            status: "SUPPORTED",
          })),
          {
            type: "READ_OPEN_ORDERS",
            status: "SUPPORTED",
          },
        ],
      },
    },
  })

  assert.deepEqual(result, {
    missingRequired: [],
    skipOpenOrdersSnapshot: false,
  })
})
