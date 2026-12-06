import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SELL_SUBMISSION_INPUT,
} from "../../scenarios/runtime-factory.js"

const graph = {
  startNodeId: "start",
  maxTransitions: 2,
  nodes: [
    {
      id: "start",
      kind: "STATE",
    },
    {
      id: "market-observed",
      kind: "CHECKPOINT",
    },
    {
      id: "buy-submitted",
      kind: "TERMINAL",
    },
  ],
  transitions: [
    {
      id: "observe-market",
      from: "start",
      to: "market-observed",
      eventType: "MARKET_TICK",
    },
    {
      id: "submit-buy",
      from: "market-observed",
      to: "buy-submitted",
      eventType: "MARKET_TICK",
    },
  ],
}

const testFile = "apps/harvester/test/scenarios/recovery-seller/market-tick/buy-submission/execution.test.js"
const testTitle = "RS-RUNTIME-GRAPH-001 executes a selected market tick through the production Harvester runtime"

export const recoverySellerGraphMarketTickScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-001",
  family: "RS-RUNTIME",
  name: "a selected graph market tick submits a BUY through the production Harvester runtime",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/recovery-seller-domain-specification.md",
    "issue-2076: HSR graph execution and production isolation",
  ],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [],
    decisions: [],
    states: [],
    transitions: [],
    invariants: [],
  },
  given: {
    fixture: RUNTIME_FIXTURE.name,
    // Keep legacy exposure below the per-pair investment limit so the production BUY is eligible.
    input: Object.freeze({
      ...RUNTIME_SELL_SUBMISSION_INPUT,
      sellQuantity: 0.01,
      legacyInvested: 0.01,
      legacyQuantity: 0.01,
    }),
  },
  when: [{
    type: "MARKET_TICK",
    price: "3",
  }, {
    type: "MARKET_TICK",
    price: "2",
  }],
  then: {
    buyOrderSubmitted: true,
    buyOrderStatus: "OPEN",
    recoveryBuyOrderStatus: "OPEN",
    recoveryBuyExecutedQuantity: "0",
  },
  mustNot: [
    "replace production Harvester decisions with a synthetic expected result",
    "submit a LIVE or TESTNET exchange order",
    "reuse mutable production state from another graph branch",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime.js",
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime-execution.js",
  ],
  test: {
    file: testFile,
    title: testTitle,
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: [],
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_SELL_SUBMISSION_INPUT,
  execution: {
    executorId: "recovery-seller.production-harvester-runtime",
  },
  graph,
})
