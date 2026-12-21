import { makeCase, custodySource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-009",
    name: "other-strategy Portfolio allocations reduce physical Spot availability without becoming RS ownership",
    input: {
      spotTotal: "5",
      portfolioQuantity: "4",
      authorizedQuantity: "10",
    },
    step: "calculate-verified-spot-allocation",
    expected: {
      verifiedSpotQuantity: "1",
      otherStrategyPositionQuantity: "4",
    },
    mustNot: [
      "attribute the other strategy Position to RS",
      "allocate the same physical base quantity to both strategies",
    ],
    implementation: [custodySource, "apps/harvester/src/domain/portfolio/portfolio.js"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-009-other-strategy-portfolio-allocations-reduce-physical-s/execution.test.js",
    caseTestTitle: "RS-001-009 executes its canonical authorization/custody business contract through HSR",
})
