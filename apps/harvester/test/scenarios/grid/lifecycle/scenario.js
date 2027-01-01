import { defineScenario } from "../../shared/define-scenario.js"

export const gridLifecycleScenario = defineScenario({
  id: "GRID-LIFECYCLE-001",
  family: "GRID-RUNTIME",
  name: "Grid places initial BUY levels and replaces completed BUY/SELL orders",
  priority: "P0",
  authority: ["apps/harvester/docs/critical-behaviors.json"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    criticalBehaviors: ["GRID_ORDER_LIFECYCLE"],
  },
  given: {
    symbol: "GRIDUSDT",
    minRangePrice: "10",
    maxRangePrice: "20",
    levels: 5,
    investmentLimit: "100",
    currentPrice: "16",
    baseCommission: "0.0011",
  },
  when: [
    { type: "START_GRID_AFTER_WARMUP" },
    { type: "FILL_INITIAL_BUY_AT_14" },
    { type: "FILL_PAIRED_SELL_AT_16" },
    { type: "STOP_AND_RECONCILE_GRID_ORDERS" },
  ],
  then: {
    initialBuyPrices: ["14", "12", "10"],
    pairedSell: {
      side: "SELL",
      price: "16",
      quantity: "1.41",
    },
    pairedBuy: {
      side: "BUY",
      price: "14",
      quantity: "1.42",
    },
    submittedOrderCount: 5,
    shutdown: {
      stopped: true,
      canceledOrders: 3,
      cancelCalls: 1,
      activeOrdersAfterStop: 0,
    },
  },
  mustNot: [
    "change Coin Grabber Aggressive or another strategy's trading logic",
    "submit market orders or call a broker directly",
    "pair a fill that is not owned by this Grid runtime",
    "place a replacement before complete canonical fill and commission evidence",
    "report shutdown success without authoritative cancellation reconciliation",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/strategies/grid/use-cases/runtime.js",
    "apps/harvester/src/strategies/grid/domain/calculations.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/grid/lifecycle/execution.test.js",
    title: "GRID-LIFECYCLE-001 executes the production Grid runtime through HSR",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
  input: {},
  execution: {
    executorId: "grid.lifecycle",
  },
})
