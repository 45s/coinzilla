import { makeSharedMarketVolatilityScenario } from "../../scenarios/shared-market-volatility-factory.js"

export const scenario = makeSharedMarketVolatilityScenario({
  id: "RS-008-024",
  subcaseId: "RS-008-024-A",
  matrixRowId: "RS-008-017-A",
  name: "an enabled LPR-only market receives the shared market-owned volatility submission gate without a CG route",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-market-volatility/rs-008-024-lpr-only-market-uses-shared-volatility-gate/execution.test.js",
  testTitle: "RS-008-024 executes its shared-market volatility safety contract through HSR",
  input: {
  "marketSymbol": "ETHUSDT"
},
  whenType: "evaluate-rs-only-volatility-gate",
  expected: {
  "configurationResolved": true,
  "conservativePairCount": 0,
  "lprPairCount": 1,
  "lprProtectionEnabled": true,
  "buyAllowed": false,
  "buyBlockReason": "VOLATILITY_PROTECTION_ACTIVE"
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
