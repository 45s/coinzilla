import assert from "node:assert/strict"
import test from "node:test"
import { captureRecoverySellerProductionGraphEvidence } from "./production-harvester-runtime-execution.js"

test("production graph evidence uses the selected terminal node Then oracle", () => {
  const definition = {
    id: "RS-GRAPH-TERMINAL-ORACLE-001",
    then: {
      buyOrderSubmitted: false,
    },
    graph: {
      nodes: [{
        id: "buy-submitted",
        kind: "TERMINAL",
        expectedState: {
          buyOrderSubmitted: true,
        },
      }],
    },
  }
  const scenarioContext = {
    submissions: [{
      side: "BUY",
      acknowledgedOrder: {
        side: "BUY",
        limitPrice: {
          amount: "12.3",
        },
        originalQuantity: {
          amount: "5",
        },
        status: "OPEN",
      },
    }],
    getBlockedBrokerOperations: () => [],
    market: {
      symbol: "ZROUSDT",
    },
    input: {
      priceIncrement: "0.001",
    },
  }

  const evidence = captureRecoverySellerProductionGraphEvidence({
    definition,
    transition: {
      eventType: "MARKET_TICK",
    },
    event: {
      type: "MARKET_TICK",
      price: "12.3",
    },
    toNodeId: "buy-submitted",
    context: {
      scenarioContext,
    },
    result: {
      eventType: "MARKET_TICK",
    },
  })

  const terminalAssertion = evidence.assertions.find((assertion) =>
    assertion.name.includes("buyOrderSubmitted"))
  assert.deepEqual(terminalAssertion, {
    name: 'terminal production graph business state matches canonical Then field "buyOrderSubmitted"',
    actual: true,
    expected: true,
    passed: true,
  })
  assert.equal(evidence.assertions.every((assertion) => assertion.passed), true)
})
