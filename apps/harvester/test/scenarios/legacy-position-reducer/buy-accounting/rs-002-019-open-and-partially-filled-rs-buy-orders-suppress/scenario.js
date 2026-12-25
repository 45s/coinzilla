import { makeBuyCase } from "../../scenarios/buy-accounting-factory.js"

export const scenario = makeBuyCase({
    id: "RS-002-019",
    name: "open and partially filled RS BUY orders suppress every additional BUY intent",
    layer: "DOMAIN",
    stepType: "evaluate-recovery-buy-policy-scenario",
    input: {
      cases: [
        {
          id: "open",
          overrides: {
            activeOrders: [{
              market: { symbol: "ZROUSDT" },
              side: "BUY",
              status: "OPEN",
              clientOrderId: "rs-buy-open",
              brokerOrderId: "broker-rs-open",
              ownership: {
                strategyId: "legacy-position-reducer",
                purpose: "RECOVERY_BUY",
                positionId: "rs-policy-position",
                cycleId: "rs-policy-cycle",
              },
            }],
          },
        },
        {
          id: "partially-filled",
          overrides: {
            activeOrders: [{
              market: { symbol: "ZROUSDT" },
              side: "BUY",
              status: "PARTIALLY_FILLED",
              clientOrderId: "rs-buy-partial",
              brokerOrderId: "broker-rs-partial",
              ownership: {
                strategyId: "legacy-position-reducer",
                purpose: "RECOVERY_BUY",
                positionId: "rs-policy-position",
                cycleId: "rs-policy-cycle",
              },
            }],
          },
        },
      ],
    },
    expected: {
      cases: [
        {
          id: "open",
          outcome: "WAIT",
          reasonCode: "WAIT_FOR_EXISTING_RS_BUY",
          action: null,
          stopStatus: "CLEAR",
          orderIdentity: {
            clientOrderId: "rs-buy-open",
            brokerOrderId: "broker-rs-open",
          },
        },
        {
          id: "partially-filled",
          outcome: "WAIT",
          reasonCode: "WAIT_FOR_EXISTING_RS_BUY",
          action: null,
          stopStatus: "CLEAR",
          orderIdentity: {
            clientOrderId: "rs-buy-partial",
            brokerOrderId: "broker-rs-partial",
          },
        },
      ],
    },
    rules: ["RS_BUY_ACTIVE_ORDER_GATE"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting/rs-002-019-open-and-partially-filled-rs-buy-orders-suppress/execution.test.js",
    caseTestTitle: "RS-002-019 executes its canonical Legacy Position Reducer BUY accounting behavior through HSR",
})
