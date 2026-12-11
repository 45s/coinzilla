import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
      id: "CON-PERSIST-003",
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
      input: {},
      execution: { executorId: "conservative.session-isolation" },
      executable: true,
      title: "Startup history isolates prior-session state while allowing fresh current-session trading",
      category: "persistence-restart-recovery",
      priority: "P0",
      description: "Cover recovery-disabled fresh-session startup after prior process history, strict recovery-enabled history eligibility, and strategy-scoped LPR STOP/account safety blockers.",
      tags: ["restart-gate", "startup", "current-session-only", "safety"],
      preconditions: [
      "The durable Operational State Store is supplied when required (including LPR durable STOP) and its integrity verification succeeds.",
      "Fresh current-session account PREFLIGHT and user-data readiness are required before trading.",
      "Prior process state is never projected into the new process Portfolio, RecoveryLedger, or OrderRegistry.",
    ],
      initialState: {
      processHistory: "may contain prior PROCESS_STARTED and PROCESS_STOPPED records",
      stickySafetyBlockers: "may contain account-level safety blockers or a strategy-scoped LPR STOP latch",
    },
      inputEvents: [
      {
        type: "STARTUP_WITH_CLEAN_PRIOR_SESSION_RECOVERY_DISABLED",
      sequence: 1,
      },
      {
        type: "STARTUP_WITH_UNCLEAN_PRIOR_SESSION_RECOVERY_DISABLED",
      sequence: 2,
      },
      {
        type: "STARTUP_WITH_UNCLEAN_PRIOR_SESSION_RECOVERY_ENABLED",
      sequence: 3,
      },
      {
        type: "STARTUP_WITH_PERSISTED_LPR_STOP_LATCH",
      sequence: 4,
      },
      {
        type: "STARTUP_WITH_UNRESOLVED_ACCOUNT_SAFETY_BLOCKER",
      sequence: 5,
      },
    ],
      expectedState: {
      priorProcessHistory: "when recovery is disabled, prior PROCESS_STARTED history does not restore prior state or globally disable a fresh process; trading eligibility is derived from new PREFLIGHT and current-process user-data readiness",
      recoveryDisabled: "no history sync or full process projection occurs; prior-session orders/fills remain external; a retained store may still be verified for LPR STOP and unresolved ACCOUNT safety blockers",
      recoveryEnabled: "history eligibility remains strict; every prior PROCESS_STARTED must have a matching PROCESS_STOPPED, and accepted restarts remain observation-only while runtime restoration is unsupported",
      legacyPositionReducerStop: "when process recovery is disabled, a durable LPR STOP remains strategy-scoped and blocks LPR investment BUY admission without globally disabling unrelated current-session routes; recovery SELL admission remains allowed; when recovery is enabled, the prior-process observation-only gate still applies",
      accountSafety: "unresolved ACCOUNT safety blockers remain startup blockers",
      restoration: "candidateOnly remains true and restorationEnabled remains false; Portfolio, RecoveryLedger, and OrderRegistry are not reconstructed",
    },
      expectedOrders: [],
      expectedAccounting: {},
      expectedSideEffects: {
      brokerConnectBeforeHistoryVerification: false,
      automaticPositionRestoration: false,
      automaticOrderResumption: false,
      priorSessionOrderAdoption: false,
      priorSessionFillAdoption: false,
      processHistorySync: false,
    },
      invariants: [
      "Unverified operational-state store integrity prevents broker connection; when recovery is enabled, unprojectable process history also prevents broker connection.",
      "Prior-session orders and fills remain external and are never adopted, cancelled, managed, or replayed by the new process.",
      "When recovery is disabled, a prior PROCESS_STARTED fact alone does not globally disable fresh current-session trading.",
      "Fresh account PREFLIGHT and current-process user-data readiness are mandatory before the new process can trade.",
      "When recovery is enabled, every prior PROCESS_STARTED session must have a matching PROCESS_STOPPED record and pass the projected eligibility gate.",
      "With process recovery disabled, a persisted LPR STOP remains strategy-scoped; it does not globally pause unrelated current-session routes.",
      "Unresolved ACCOUNT safety blockers and configured per-market BLOCK policy remain fail-closed.",
      "Startup eligibility never enables runtime Portfolio, RecoveryLedger, or OrderRegistry restoration.",
    ],
      relatedRequirements: ["CON-SPEC-7.1", "CON-RUNTIME-5"],
      relatedCriticalBehaviors: [],
      relatedSourceFiles: [
      "src/bootstrap/start-harvester.js",
      "src/application/operator/create-harvester-readiness-report.js",
      "src/bootstrap/subscriptions/subscribe-to-market-data.js",
      "src/infrastructure/operational-state/project-harvester.js",
    ],
      relatedExistingTests: [
      {
        path: "test/recovery/startup-history-gate.test.js",
      name: "starts fresh current-session trading after prior process history when recovery is disabled",
      kind: "normal",
      },
      {
        path: "test/recovery/startup-history-gate.test.js",
      name: "rejects recovery-enabled restart before broker connection when prior process session is unclean",
      kind: "failure",
      },
      {
        path: "test/recovery/startup-history-gate.test.js",
      name: "allows a clean observation-only restart without enabling trading",
      kind: "normal",
      },
      {
        path: "src/bootstrap/start-harvester.test.js",
      name: "starts a fresh current-process trading session when process recovery is disabled despite prior process history",
      kind: "integration",
      },
      {
        path: "src/bootstrap/start-harvester.test.js",
      name: "keeps persisted LPR STOP strategy-scoped when CG process recovery is disabled",
      kind: "normal",
      },
      {
        path: "src/bootstrap/start-harvester.test.js",
      name: "restores a persisted LPR STOP and keeps a restarted runtime observation-only",
      kind: "normal",
      },
      {
        path: "src/index.test.js",
      name: "constructs and injects durable operational state for enabled LPR while CG restart recovery is disabled",
      kind: "integration",
      },
      {
        path: "test/bootstrap/process-lifecycle-recovery.test.js",
      name: "starts a fresh current-session runtime after a clean prior process when restart recovery is disabled",
      kind: "normal",
      },
      {
        path: "test/bootstrap/process-lifecycle-recovery.test.js",
      name: "starts a fresh current-session runtime after an unclean prior process when restart recovery is disabled",
      kind: "normal",
      },
    ],
      coverageStatus: "TEST-MAPPED",
      coverageReason: "Mapped tests prove that recovery-disabled restarts create a fresh current-process session after PREFLIGHT, enabled LPR retains its durable STOP store when CG restart restoration is disabled, prior-session orders/fills remain external, recovery-enabled unclean history remains blocked, clean recovery-enabled restart remains observation-only, LPR STOP stays strategy-scoped, and unresolved ACCOUNT blockers remain fail-closed. Runtime state restoration remains disabled.",
  })
