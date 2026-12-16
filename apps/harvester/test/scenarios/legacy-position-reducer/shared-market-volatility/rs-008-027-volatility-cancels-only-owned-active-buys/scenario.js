import { makeSharedMarketVolatilityScenario } from "../../../scenarios/shared-market-volatility-factory.js"

export const scenario = makeSharedMarketVolatilityScenario({
  id: "RS-008-027",
  subcaseId: "RS-008-017-E",
  name: "volatility cancellation cancels acknowledged CG and LPR BUYs but preserves SELL and external/manual orders",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-027-volatility-cancels-only-owned-active-buys/execution.test.js",
  testTitle: "RS-008-027 executes its shared-market volatility safety contract through HSR",
  input: {
  "marketSymbol": "DOGEUSDT"
},
  whenType: "cancel-only-owned-buy-orders-under-volatility",
  expected: {
  "ok": true,
  "cancelledOrderIds": [
    "broker-owned-cg-buy",
    "broker-owned-rs-buy"
  ],
  "sellStillOpen": true,
  "externalOrderNotCancelled": true
},
  configFields: [],
  covers: {
  "rules": [
    "RS_STABLE_OWNERSHIP"
  ],
  "invariants": [
    "RS_STABLE_OWNERSHIP"
  ]
},
  mustNot: ["cancel a registered SELL","cancel an external/manual order outside the OrderRegistry"],
})
