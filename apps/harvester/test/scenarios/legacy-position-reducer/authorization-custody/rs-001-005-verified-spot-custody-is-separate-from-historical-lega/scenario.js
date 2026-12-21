import { makeCase, basisSource, custodySource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-005",
    name: "verified Spot custody is separate from historical legacy basis",
    input: {
      invested: "50",
      quantity: "10",
      spotTotal: "1.5",
      portfolioQuantity: "1",
    },
    step: "calculate-verified-spot-allocation",
    expected: {
      averageCost: "5",
      remainingQuantity: "10",
      verifiedSpotQuantity: "0.5",
      otherStrategyPositionQuantity: "1",
    },
    mustNot: [
      "derive legacy basis from the Spot balance",
      "add verified legacy Spot quantity to Portfolio-owned inventory",
    ],
    implementation: [basisSource, custodySource],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-005-verified-spot-custody-is-separate-from-historical-lega/execution.test.js",
    caseTestTitle: "RS-001-005 executes its canonical authorization/custody business contract through HSR",
})
