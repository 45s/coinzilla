import { makeCase, basisSource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-001",
    name: "valid operator-declared legacy invested quote and original base quantity are accepted",
    input: {
      invested: "50",
      quantity: "10",
    },
    step: "create-legacy-position",
    expected: {
      invested: "50",
      originalQuantity: "10",
      averageCost: "5",
      remainingQuantity: "10",
    },
    mustNot: [
      "infer original legacy basis from the current wallet balance",
      "change the operator-declared invested amount or original quantity",
    ],
    implementation: [basisSource],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-001-valid-operator-declared-legacy-invested-quote-and-orig/execution.test.js",
    caseTestTitle: "RS-001-001 executes its canonical authorization/custody business contract through HSR",
})
