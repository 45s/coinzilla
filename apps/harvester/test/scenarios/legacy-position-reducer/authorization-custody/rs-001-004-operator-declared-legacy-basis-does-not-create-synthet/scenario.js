import { makeCase, basisSource } from "../../scenarios/authorization-custody-factory.js"

export const scenario = makeCase({
    id: "RS-001-004",
    name: "operator-declared legacy basis does not create synthetic Portfolio fills",
    input: {
      invested: "50",
      quantity: "10",
    },
    step: "create-legacy-position-map",
    expected: {
      legacyMarkets: 1,
      portfolioPositions: 0,
      appliedFillIds: 0,
    },
    mustNot: [
      "create a canonical BUY Fill for historical legacy inventory",
      "increase shared Portfolio quantity or quote cost",
    ],
    implementation: [
      basisSource,
      "apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-accounting-state.js",
    ],
      caseTestFile: "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody/rs-001-004-operator-declared-legacy-basis-does-not-create-synthet/execution.test.js",
    caseTestTitle: "RS-001-004 executes its canonical authorization/custody business contract through HSR",
})
