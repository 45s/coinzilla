import { makeSharedAccountReservationScenario } from "../../scenarios/shared-account-reservation-factory.js"

export const scenario = makeSharedAccountReservationScenario({
  id: "RS-008-021",
  subcaseId: "RS-008-021-A",
  matrixRowId: "RS-008-018-B",
  name: "same-market CG and LPR BUY fills update independent strategy-owned Positions inside one shared Portfolio",
  testFile: "apps/harvester/test/scenarios/legacy-position-reducer/shared-account-quote-reservation/rs-008-021-same-market-strategy-owned-positions-remain-independent/execution.test.js",
  testTitle: "RS-008-021 executes same-market CG/LPR Position ownership isolation through HSR",
  input: {},
  whenType: "apply-shared-cg-lpr-portfolio-fills",
  expected: {
    portfolioPositionCount: 2,
    cgStrategyOwner: "CG_coinGrabber",
    cgBaseQuantity: "10",
    cgQuoteSpent: "1000",
    lprStrategyOwner: "legacy-position-reducer",
    lprBaseQuantity: "3",
    lprQuoteSpent: "600",
    aggregateBaseQuantity: "13",
  },
  implementation: [
    "apps/harvester/src/domain/portfolio/portfolio.js",
    "apps/harvester/src/shared/domain/strategy-ids.js",
  ],
})
