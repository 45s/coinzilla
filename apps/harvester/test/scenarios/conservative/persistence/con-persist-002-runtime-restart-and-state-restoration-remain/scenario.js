import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
      id: "CON-PERSIST-002",
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
      input: {},
      execution: { executorId: "conservative.offline-persistence-boundary" },
      executable: true,
      title: "Runtime restart and state restoration remain explicitly unsupported",
      category: "persistence-restart-recovery",
      priority: "P1",
      description: "Record the specification boundary for runtime state reconstruction; startup history validation is separately covered by CON-PERSIST-003.",
      tags: ["restart", "unsupported", "scope-boundary"],
      preconditions: [
      "The active Conservative Domain Specification §7 is authoritative.",
      "Offline operational-state tests are not treated as runtime restart acceptance.",
    ],
      initialState: {
      process: "interrupted or restarted",
      persistedState: "may contain operational facts but is not a supported runtime restoration source",
    },
      inputEvents: [
      {
        type: "PROCESS_RESTART_REQUEST",
      sequence: 1,
      },
    ],
      expectedState: {
      runtimeRestoration: "UNSUPPORTED: no Portfolio, RecoveryLedger, OrderRegistry, or active-order reconstruction/resumption is performed",
      startupSafetyGate: "when recovery is disabled, current-session readiness comes only from fresh PREFLIGHT and current-process user-data; prior-session orders/fills remain external",
    },
      expectedSideEffects: {
      inferredTradingReadiness: false,
      currentSessionReadinessFromFreshPreflight: true,
      automaticOrderResumption: false,
    },
      invariants: [
      "No runtime restoration behavior is inferred from offline persistence tests.",
      "A fresh current process never adopts prior-session Portfolio, RecoveryLedger, OrderRegistry, order, or fill state.",
      "Current-session trading requires its own successful PREFLIGHT and current-process user-data readiness.",
      "No restart acceptance or exchange operation is introduced by this scenario inventory.",
    ],
      relatedRequirements: ["CON-SPEC-7.1"],
      relatedCriticalBehaviors: [],
      relatedSourceFiles: [
      "src/shared/application/restore-harvester-operational-state.js",
      "src/bootstrap/start-harvester.js",
      "src/application/operator/create-harvester-readiness-report.js",
    ],
      relatedExistingTests: [
      {
        path: "test/recovery/operational-state-crash-matrix.test.js",
      name: "reopens the real append-only ledger across partial/final fills, duplicate delivery, and two unclean process restarts",
      kind: "integration",
      },
      {
        path: "test/recovery/operational-state-crash-matrix.test.js",
      name: "replays a fill that races an uncertain cancellation without losing execution evidence",
      kind: "integration",
      },
      {
        path: "test/recovery/startup-history-gate.test.js",
      name: "starts fresh current-session trading after prior process history when recovery is disabled",
      kind: "normal",
      },
    ],
      coverageStatus: "TEST-MAPPED",
      coverageReason: "Mapped offline crash/restart tests prove the candidate remains reconciliation-required and runtime restoration remains disabled; startup tests separately prove that a fresh process derives readiness from its own PREFLIGHT while prior-session orders/fills remain external.",
  })
