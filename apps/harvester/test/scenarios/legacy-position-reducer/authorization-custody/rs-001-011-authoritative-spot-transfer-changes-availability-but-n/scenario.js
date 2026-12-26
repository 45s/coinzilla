import { makeCase, basisSource, custodySource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-011",
    name: "authoritative Spot transfer changes availability but never rewrites historical basis",
    input: {
      invested: "50",
      quantity: "10",
      portfolioQuantity: "2",
      beforeSpotTotal: "3",
      afterSpotTotal: "4",
    },
    step: "compare-spot-transfer-snapshots",
    expected: {
      beforeVerifiedSpotQuantity: "1",
      afterVerifiedSpotQuantity: "2",
      invested: "50",
      averageCost: "5",
      remainingQuantity: "10",
    },
    mustNot: [
      "treat an unobserved transfer as a confirmed custody change",
      "rewrite the original invested amount or average cost",
    ],
    implementation: [basisSource, custodySource],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-011-authoritative-spot-transfer-changes-availability-but-n/execution.test.js",
    caseTestTitle: "RS-001-011 executes its canonical authorization/custody business contract through HSR",
})
