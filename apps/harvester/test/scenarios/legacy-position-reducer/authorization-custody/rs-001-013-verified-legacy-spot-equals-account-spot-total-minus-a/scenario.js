import { makeCase, custodySource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-013",
    name: "verified legacy Spot equals account Spot total minus all Portfolio base Positions capped by authorized remainder",
    input: {
      spotTotal: "5.5",
      portfolioQuantity: "5",
      portfolioPositions: [
        {
          market: "ZROUSDT",
          quantity: "2",
          strategy: "CG",
        },
        {
          market: "ZROFDUSD",
          quantity: "3",
          strategy: "RS",
        },
      ],
      authorizedQuantity: "50",
    },
    step: "calculate-verified-spot-allocation",
    expected: {
      verifiedSpotQuantity: "0.5",
    },
    mustNot: [
      "subtract only the current market Position instead of all same-base Positions",
      "allocate more than the operator-authorized remaining legacy quantity",
    ],
    implementation: [custodySource, "apps/harvester/src/domain/portfolio/portfolio.js"],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-013-verified-legacy-spot-equals-account-spot-total-minus-a/execution.test.js",
    caseTestTitle: "RS-001-013 executes its canonical authorization/custody business contract through HSR",
})
