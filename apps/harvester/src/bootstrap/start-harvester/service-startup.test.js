import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  activateHarvesterTrading,
  getHarvesterMarketDataPairs,
  resolveStrategyMarketDataPairs,
} from "./service-startup.js"

nodeTest("limits market data pairs to the startup's explicit market data symbols", () => {
  const pairs = {
    ADAUSDT: { enabled: true },
    DOGEUSDT: { enabled: true },
    LINKUSDT: { enabled: false },
  }
  assert.deepEqual(getHarvesterMarketDataPairs({
    startup: {
      pairs,
      marketDataSymbols: ["ADAUSDT"],
    },
  }), {
    ADAUSDT: pairs.ADAUSDT,
  })
  assert.equal(getHarvesterMarketDataPairs({
    startup: {
      pairs,
    },
  }), pairs)
})

nodeTest("excludes markets blocked by the Conservative external-order policy", () => {
  const logged = []
  const pairs = {
    ADAUSDT: { enabled: true },
    DOGEUSDT: { enabled: true },
    LINKUSDT: { enabled: false },
  }
  const result = resolveStrategyMarketDataPairs({
    pairs,
    strategyPolicy: {
      getMarketDataSubscriptionSymbols: ({ pairs: configuredPairs }) =>
        Object.keys(configuredPairs).filter((symbol) => symbol !== "DOGEUSDT"),
    },
    executionRoutes: [
      {
        symbol: "DOGEUSDT",
        strategyId: "CG_coinGrabber",
      },
    ],
    hasUnownedOpenOrdersForSymbol: () => false,
    logger: {
      info: (entry) => logged.push(entry),
    },
  })
  assert.deepEqual(Object.keys(result), ["ADAUSDT", "LINKUSDT"])
  assert.equal(logged[0].reason, "EXTERNAL_ORDERS_POLICY_BLOCK")
  assert.deepEqual(logged[0].symbols, ["DOGEUSDT"])
})

nodeTest("does not activate trading when startup readiness has blockers", async () => {
  let activationCalls = 0
  await assert.rejects(
    activateHarvesterTrading({
      startup: {
        tradingEnabled: true,
      },
      resources: {
        activateTrading: async () => {
          activationCalls += 1
        },
      },
      report: {
        runtimeBlockers: ["USER_DATA_NOT_READY"],
      },
    }),
    /startup readiness/i,
  )
  assert.equal(activationCalls, 0, "Trading must not activate while readiness blockers remain.")
})

nodeTest("does not activate trading when trading is disabled", async () => {
  let activationCalls = 0
  await activateHarvesterTrading({
    startup: {
      tradingEnabled: false,
    },
    resources: {
      activateTrading: async () => {
        activationCalls += 1
      },
    },
    report: {
      runtimeBlockers: [],
    },
  })
  assert.equal(activationCalls, 0, "A read-only startup must not activate trading.")
})
