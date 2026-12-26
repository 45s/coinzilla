import { defineScenario } from "../../../shared/define-scenario.js"
import { createReservationScenario, reservationCases, reservationTestFile, reservationTestTitles, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createReservationScenario({
    id: "RS-003-007",
    name: "cross-market reservations and same-market CG/RS reservations cannot double-sell the same physical base inventory",
    input: {
      cases: reservationCases,
    },
    expected: {
      cases: reservationCases.map(({ id, expectedRemainingBaseBalance, expectedRemainingActiveBase, expectedFailure }) => ({
        id,
        atLimit: {
          ok: true,
          executableActions: [{
            side: "SELL",
            quantity: "0.51",
          }],
          remainingBaseBalance: expectedRemainingBaseBalance,
          remainingActiveBase: expectedRemainingActiveBase,
        },
        overLimit: {
          ok: false,
          reason: expectedFailure,
        },
      })),
    },
    subcases: reservationCases.map(({ id, subcaseId }) => ({
      id: `RS-003-007-${subcaseId}`,
      description: id,
      status: "TEST-MAPPED",
      test: {
        file: reservationTestFile,
        title: reservationTestTitles[id],
      },
      evidence: null,
    })),
  })))
