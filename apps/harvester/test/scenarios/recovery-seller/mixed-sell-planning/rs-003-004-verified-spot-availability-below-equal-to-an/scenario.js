import { defineScenario } from "../../../shared/define-scenario.js"
import { createSpotAllocationScenario, spotAllocationCases, spotBoundaryTitle, testFile, withHsrExecution } from "../../scenarios/mixed-sell-planning-factory.js"

export const scenario = defineScenario(withHsrExecution(createSpotAllocationScenario({
    id: "RS-003-004",
    name: "verified Spot availability below, equal to, and above the required legacy slice is capped exactly",
    input: {
      cases: spotAllocationCases.map(({ id, input }) => ({
        id,
        ...input,
      })),
    },
    expected: {
      cases: spotAllocationCases.map(({ id, expected }) => ({
        id,
        allocations: expected,
      })),
    },
    subcases: spotAllocationCases.map(({ id, suffix }) => ({
      id: `RS-003-004-${suffix}`,
      description: `verified Spot custody is ${id} the required legacy slice`,
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: spotBoundaryTitle,
      },
      evidence: null,
    })),
  })))
