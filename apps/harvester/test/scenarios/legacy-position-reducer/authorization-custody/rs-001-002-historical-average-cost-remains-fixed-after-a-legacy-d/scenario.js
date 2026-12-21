import { makeCase, basisSource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-002",
    name: "historical average cost remains fixed after a legacy disposal",
    input: {
      invested: "1",
      quantity: "3",
      quantitySold: "1",
    },
    step: "record-legacy-sale",
    expected: {
      invested: "1",
      originalQuantity: "3",
      averageCost: "0.333333333333333333333333333333333334",
      remainingQuantity: "2",
    },
    mustNot: [
      "recalculate average cost from the remaining quantity",
      "reduce original invested basis after a disposal",
    ],
    implementation: [basisSource],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-002-historical-average-cost-remains-fixed-after-a-legacy-d/execution.test.js",
    caseTestTitle: "RS-001-002 executes its canonical authorization/custody business contract through HSR",
})
