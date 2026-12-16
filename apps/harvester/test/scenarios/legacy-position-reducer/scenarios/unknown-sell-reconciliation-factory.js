import { defineScenario } from "../../shared/define-scenario.js"

export function makeUnknownSellReconciliationScenario({
  id,
  name,
  testFile,
  testTitle,
  input,
  expected,
}) {
  return defineScenario({
    id,
    family: "RS-007",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md",
      "issue-1780: RS-007 UNKNOWN SELL identity-scoped reconciliation",
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "RS_UNKNOWN_OUTCOME_NO_RETRY",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "RS_ACCOUNT_BASE_RESERVATION",
        "RS_RECONCILIATION_CONTINUES",
      ],
      decisions: ["RS_TERMINAL_RECONCILIATION", "RS_ORDER_LIFECYCLE"],
      states: ["SELL_SUBMITTED", "RECONCILIATION_REQUIRED", "UNRESOLVED"],
      transitions: [
        "RS_SELL_SUBMITTED_TO_RECONCILIATION_REQUIRED",
        "RS_RECONCILIATION_REQUIRED_TO_UNRESOLVED",
        "RS_RECONCILED_FILLED_TO_CLOSED",
      ],
      invariants: [
        "RS_STABLE_OWNERSHIP",
        "RS_ONE_SELL_PER_CYCLE",
        "RS_RESERVATION_CONSERVATION",
        "RS_RECONCILIATION_CONTINUES",
      ],
    },
    given: { input },
    when: [{
      type: "reconcile-unknown-sell-through-production-workflow",
      inputKey: "input",
    }],
    then: expected,
    mustNot: [
      "replace an UNKNOWN SELL without authoritative identity-scoped reconciliation",
      "release its reservation before terminal reconciliation is committed",
      "adopt a different client order identity as the unresolved SELL",
      "continue trading when canonical reconciliation is unavailable or conflicting",
    ],
    subcases: [{
      id: `${id}-A`,
      description: name,
      status: "TEST-MAPPED",
      test: { file: testFile, title: testTitle },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-unknown-sell-reconciliation-workflow.js",
    ],
    test: { file: testFile, title: testTitle },
    status: "TEST-MAPPED",
    evidence: null,
    inputSchema: Object.freeze({
      type: "object",
      required: [],
      properties: Object.freeze({}),
      additionalProperties: false,
    }),
    input: Object.freeze({}),
    execution: { executorId: "recovery-seller.unknown-sell-reconciliation" },
    executable: true,
    executionStatus: "EXECUTABLE",
    readinessReasons: Object.freeze([]),
  })
}
