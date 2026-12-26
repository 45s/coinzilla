import { makeCase, custodySource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-006",
    name: "only authoritative Spot balance is eligible and EARN or off-Spot inventory is excluded",
    input: {
      invested: "50",
      quantity: "10",
      spotTotal: "0.4",
      offSpotQuantity: "5",
      portfolioQuantity: "0",
    },
    step: "calculate-verified-spot-allocation",
    expected: {
      averageCost: "5",
      remainingQuantity: "10",
      verifiedSpotQuantity: "0.4",
      offSpotQuantityUsed: "0",
      otherStrategyPositionQuantity: "0",
    },
    mustNot: [
      "add EARN or other off-Spot balance to sellable legacy quantity",
      "treat wallet-wide total as Spot custody",
    ],
    implementation: [custodySource],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-006-only-authoritative-spot-balance-is-eligible-and-earn-o/execution.test.js",
    caseTestTitle: "RS-001-006 executes its canonical authorization/custody business contract through HSR",
})
