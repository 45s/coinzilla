import { makeSharedMarketVolatilityScenario } from "../../scenarios/shared-market-volatility-factory.js"

export const scenario = makeSharedMarketVolatilityScenario({
  id: "RS-008-026",
  subcaseId: "RS-008-026-A",
  matrixRowId: "RS-008-017-D",
  name: "a recovery SELL bypasses the volatility blocker only and remains blocked by an independent market pause",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-026-recovery-sell-bypasses-only-volatility-gate/execution.test.js",
  testTitle: "RS-008-026 executes its shared-market volatility safety contract through HSR",
  input: {
  "marketSymbol": "BTCUSDT"
},
  whenType: "evaluate-recovery-sell-volatility-exception",
  expected: {
  "pausedRecoverySell": {
    "allowed": false,
    "reason": "MARKET_PAUSED",
    "explanation": "REASON: SELL submission blocked because market BTCUSDT is paused; the strategy cannot place another order until the safety pause is cleared.",
    "details": {
      "symbol": "BTCUSDT"
    }
  },
  "unpausedRecoverySell": {
    "allowed": true
  }
},
  configFields: ["RS_PAIR.enableVolatilityProtection"],
  covers: {
  "decisions": [
    "RS_SELL_ELIGIBILITY"
  ],
  "invariants": [
    "RS_STABLE_OWNERSHIP"
  ]
},
  mustNot: [],
})
