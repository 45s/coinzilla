import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
      id: "CON-PERSIST-001",
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
      input: {},
      execution: { executorId: "conservative.offline-persistence-candidate" },
      executable: true,
      title: "Offline operational-state evidence remains a candidate and never restores a runtime",
      category: "persistence-restart-recovery",
      priority: "P1",
      description: "Verify that a previously validated durable-fact read can produce an offline candidate only. Append-only file-store durability, idempotent fact handling, and crash boundaries are exercised by direct Operational State integration tests.",
      tags: ["persistence", "durability", "crash-matrix", "offline"],
      preconditions: [
      "Persistence tests use deterministic local stores and no exchange credentials.",
      "The active runtime's state-restoration boundary is kept distinct from offline projection tests.",
    ],
      initialState: {
      operationalStateStore: "verified durable-fact read port",
      runtimeRestoration: "disabled by the active Conservative contract",
    },
      inputEvents: [
      {
        type: "PERSIST_SUBMISSION_INTENT",
      sequence: 1,
      },
      {
        type: "PERSIST_SUBMISSION_OUTCOME",
      sequence: 2,
      },
      {
        type: "REPLAY_OFFLINE_CRASH_MATRIX",
      sequence: 3,
      },
    ],
      expectedState: {
      durableFacts: "validated by the Operational State integration and crash-matrix tests",
      offlineProjection: "candidateOnly remains true, restorationEnabled remains false, and exchange reconciliation is required before any readiness decision",
      incompleteOrConflictingFacts: "fail closed",
      runtime: "does not infer that offline replay enables process restart restoration",
    },
      expectedSideEffects: {
      exchangeCallDuringPersistenceTest: false,
      inferredRuntimeRestoration: false,
    },
      invariants: [
      "A verified durable-fact read can create an offline candidate without enabling runtime restoration.",
      "Offline crash-matrix evidence is not presented as runtime restoration evidence.",
    ],
      relatedRequirements: ["CON-SPEC-6.2"],
      relatedCriticalBehaviors: ["PERSISTENCE_RESTART_SAFETY_BOUNDARY"],
      coverageStatus: "TEST-MAPPED",
      coverageReason: "Offline operational-state and crash-boundary tests are linked; they do not verify runtime state restoration.",
  })
