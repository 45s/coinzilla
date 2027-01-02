import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import {
  activateHarvesterTrading,
  getHarvesterMarketDataPairs,
  resolveStrategyMarketDataPairs,
  processHarvesterMarketPrice,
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


function createExactGridMarketPriceFixture() {
  const calls = []
  const price = "63.1234567890123456789"
  const engineResult = { ok: true }
  const portfolio = {
    processMarketPrice: async (input) => {
      calls.push({ stage: "portfolio",
        input })
      return engineResult
    },
  }
  const gridRuntime = {
    observePrice: async ({ currentPrice,
      marketPriceTimestamp,
      marketEventId }) => {
      calls.push({
        stage: "grid",
        currentPrice,
        marketPriceTimestamp,
        marketEventId,
      })
      return {
        decision: {
          outcome: "WAIT",
          reasonCode: "GRID_STARTUP_DELAY",
          explanation: "Grid is waiting for warm-up.",
        },
      }
    },
  }
  return { calls,
    price,
    engineResult,
    portfolio,
    gridRuntime }
}

function assertExactGridMarketPriceDispatch({ calls,
  price }) {
  assert.deepEqual(calls, [
    {
      stage: "portfolio",
      input: {
        symbol: "HYPEUSDT",
        priceEvent: {
          price,
          timestamp: 1_800_000_000_000,
          eventId: "ticker-event-1",
        },
      },
    },
    {
      stage: "grid",
      currentPrice: price,
      marketPriceTimestamp: 1_800_000_000_000,
      marketEventId: "ticker-event-1",
    },
  ], "Grid must receive the broker's exact decimal string and original event identity after the shared engine processes the event.")
}

nodeTest("preserves exact decimal market prices when dispatching events to Grid", async () => {
  const { calls,
    price,
    engineResult,
    portfolio,
    gridRuntime } = createExactGridMarketPriceFixture()
  const result = await processHarvesterMarketPrice({
    input: {
      symbol: "HYPEUSDT",
      priceEvent: {
        price,
        timestamp: 1_800_000_000_000,
        eventId: "ticker-event-1",
      },
    },
    portfolio,
    startup: {
      tradingEnabled: true,
      gridRuntimes: new Map([["HYPEUSDT", gridRuntime]]),
    },
    resources: {
      userDataState: { ready: true },
    },
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.grid.decision.reasonCode, "GRID_STARTUP_DELAY")
  assertExactGridMarketPriceDispatch({ calls,
    price })
})

nodeTest("does not dispatch market prices to Grid before user-data readiness", async () => {
  let gridCalls = 0
  const engineResult = { ok: true }
  const result = await processHarvesterMarketPrice({
    input: {
      symbol: "HYPEUSDT",
      priceEvent: { price: "63.12" },
    },
    portfolio: {
      processMarketPrice: async () => engineResult,
    },
    startup: {
      tradingEnabled: true,
      gridRuntimes: new Map([["HYPEUSDT", {
        observePrice: async () => { gridCalls += 1 },
      }]]),
    },
    resources: {
      userDataState: { ready: false },
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.grid.decision.reasonCode, "GRID_USER_DATA_NOT_READY")
  assert.equal(gridCalls, 0, "Grid must retain the existing user-data safety gate.")
})

nodeTest("reports a missing Grid runtime against its enabled Grid route", async () => {
  const result = await processHarvesterMarketPrice({
    input: {
      symbol: "HYPEUSDT",
      priceEvent: { price: "63.12" },
    },
    portfolio: {
      processMarketPrice: async () => ({
        ok: true,
        data: {
          decision: {
            reasonCode: "NO_CONSERVATIVE_EXECUTION_ROUTE",
          },
        },
      }),
    },
    startup: {
      tradingEnabled: true,
      executionRoutes: [{
        symbol: "HYPEUSDT",
        strategyId: StrategyId.GRID,
      }],
      gridRuntimes: new Map(),
      logger: {},
    },
    resources: {
      userDataState: { ready: true },
    },
  })

  assert.equal(result.data.decision.reasonCode, "NO_CONSERVATIVE_EXECUTION_ROUTE")
  assert.equal(result.data.grid.decision.reasonCode, "GRID_RUNTIME_NOT_AVAILABLE")
  assert.equal(result.data.grid.decision.outcome, "BLOCKED")
})
