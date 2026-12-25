import { makeSharedMarketVolatilityScenario } from "../../scenarios/shared-market-volatility-factory.js"

export const scenario = makeSharedMarketVolatilityScenario({
  id: "RS-008-025",
  subcaseId: "RS-008-025-A",
  matrixRowId: "RS-008-017-C",
  name: "disabled volatility protection skips volatility reads while independent market pause still blocks BUY",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-025-disabled-volatility-skips-only-volatility-work/execution.test.js",
  testTitle: "RS-008-025 executes its shared-market volatility safety contract through HSR",
  input: {
  "marketSymbol": "BTCUSDT"
},
  whenType: "evaluate-disabled-volatility-protection-gate",
  expected: {
  "unpausedDecision": {
    "allowed": true
  },
  "volatilityReadCount": 0,
  "pausedDecision": {
    "allowed": false,
    "reason": "MARKET_PAUSED",
    "explanation": "REASON: BUY submission blocked because market BTCUSDT is paused; the strategy cannot place another order until the safety pause is cleared.",
    "details": {
      "symbol": "BTCUSDT"
    }
  }
},
  configFields: ["RS_PAIR.enableVolatilityProtection"],
  covers: {
  "decisions": [
    "RS_BUY_ELIGIBILITY"
  ],
  "invariants": [
    "RS_STABLE_OWNERSHIP"
  ]
},
  mustNot: [],
})
