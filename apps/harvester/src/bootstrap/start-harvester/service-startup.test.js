import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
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
        strategyId: StrategyId.COIN_GRABBER,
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

nodeTest("keeps LPR market data subscribed when Conservative external-order policy blocks the market", () => {
  const pairs = {
    ADAUSDT: { enabled: true },
  }
  const result = resolveStrategyMarketDataPairs({
    pairs,
    strategyPolicy: {
      getMarketDataSubscriptionSymbols: () => [],
    },
    executionRoutes: [{
      symbol: "ADAUSDT",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }],
    hasUnownedOpenOrdersForSymbol: () => true,
  })
  assert.deepEqual(result, pairs,
    "LPR must receive market events and return a domain WAIT rather than silently losing its route.")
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
