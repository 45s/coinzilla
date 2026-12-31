import { defineScenario } from "../../shared/define-scenario.js"

function createUnknownSellReconciliationCoverage() {
  return {
    rules: [
      "RS_UNKNOWN_OUTCOME_NO_RETRY",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
      "RS_ACCOUNT_BASE_RESERVATION",
      "RS_RECONCILIATION_CONTINUES",
    ],
    decisions: [
      "RS_TERMINAL_RECONCILIATION",
      "RS_ORDER_LIFECYCLE",
    ],
    states: [
      "SELL_SUBMITTED",
      "RECONCILIATION_REQUIRED",
      "UNRESOLVED",
    ],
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
  }
}

function createUnknownSellReconciliationMustNot() {
  return [
    "replace an UNKNOWN SELL without authoritative identity-scoped reconciliation",
    "release its reservation before terminal reconciliation is committed",
    "adopt a different client order identity as the unresolved SELL",
    "continue trading when canonical reconciliation is unavailable or conflicting",
  ]
}

function createUnknownSellReconciliationInputSchema() {
  return Object.freeze({
    type: "object",
    required: [],
    properties: Object.freeze({}),
    additionalProperties: false,
  })
}

function createUnknownSellReconciliationTestReference({ testFile, testTitle }) {
  return {
    file: testFile,
    title: testTitle,
  }
}

function createUnknownSellReconciliationRecord({
  id,
  name,
  testFile,
  testTitle,
  input,
  expected,
}) {
  const test = createUnknownSellReconciliationTestReference({
    testFile,
    testTitle,
  })
  return {
    id,
    family: "RS-007",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
      "issue-1780: RS-007 UNKNOWN SELL identity-scoped reconciliation",
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: createUnknownSellReconciliationCoverage(),
    given: {
      input,
    },
    when: [{
      type: "reconcile-unknown-sell-through-production-workflow",
      inputKey: "input",
    }],
    then: expected,
    mustNot: createUnknownSellReconciliationMustNot(),
    subcases: [{
      id: `${id}-A`,
      description: name,
      status: "TEST-MAPPED",
      test,
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-unknown-sell-reconciliation-workflow.js",
    ],
    test,
    status: "TEST-MAPPED",
    evidence: null,
    inputSchema: createUnknownSellReconciliationInputSchema(),
    input: Object.freeze({}),
    execution: {
      executorId: "legacy-position-reducer.unknown-sell-reconciliation",
    },
    executable: true,
    executionStatus: "EXECUTABLE",
    readinessReasons: Object.freeze([]),
  }
}

export function makeUnknownSellReconciliationScenario({
  id,
  name,
  testFile,
  testTitle,
  input,
  expected,
}) {
  return defineScenario(createUnknownSellReconciliationRecord({
    id,
    name,
    testFile,
    testTitle,
    input,
    expected,
  }))
}
