import { defineScenario } from "../../shared/define-scenario.js"

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})

function createSharedAccountCoverage() {
  return {
    rules: [
      "RS_ACCOUNT_QUOTE_RESERVATION",
      "RS_ACCOUNT_BASE_RESERVATION",
      "RS_STRATEGY_OWNERSHIP_ISOLATION",
      "RS_NO_CROSS_SUBSIDY",
    ],
    decisions: [
      "RS_ACCOUNT_ALLOCATION",
      "RS_BUY_ELIGIBILITY",
      "RS_SELL_ELIGIBILITY",
    ],
    states: ["ACCUMULATING"],
    transitions: [],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_RESERVATION_CONSERVATION",
      "RS_NO_CROSS_SUBSIDY",
      "RS_CUSTODY_CONSERVATION",
    ],
  }
}

function createSharedAccountMustNot() {
  return [
    "double-spend quote committed by another strategy",
    "oversell base reserved by another strategy",
    "merge CG and LPR Position ownership",
    "mutate an existing strategy-owned reservation during another strategy evaluation",
  ]
}

function createSharedAccountTestReference({ testFile, testTitle }) {
  return {
    file: testFile,
    title: testTitle,
  }
}

function createSharedAccountScenarioRecord({
  id,
  subcaseId,
  matrixRowId,
  name,
  testFile,
  testTitle,
  input,
  whenType,
  expected,
  implementation,
}) {
  const test = createSharedAccountTestReference({
    testFile,
    testTitle,
  })
  return {
    id,
    family: "RS-008",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/lpr/legacy-position-reducer-scenario-testing.md#rs-008--cg-rs-shared-account-resources-and-concurrency-p0",
      `issue-1780: ${matrixRowId ?? subcaseId}`,
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: createSharedAccountCoverage(),
    given: {
      input,
    },
    when: [{
      type: whenType,
      inputKey: "input",
    }],
    then: expected,
    mustNot: createSharedAccountMustNot(),
    subcases: [{
      id: subcaseId,
      description: name,
      status: "TEST-MAPPED",
      test,
      evidence: null,
    }],
    implementation,
    test,
    status: "TEST-MAPPED",
    evidence: null,
    inputSchema: DSR_INPUT_SCHEMA,
    input: Object.freeze({}),
    execution: {
      executorId: "legacy-position-reducer.shared-account-quote-reservation",
    },
    executable: true,
    executionStatus: "EXECUTABLE",
    readinessReasons: Object.freeze([]),
  }
}

export function makeSharedAccountReservationScenario({
  id,
  subcaseId,
  matrixRowId,
  name,
  testFile,
  testTitle,
  input,
  whenType,
  expected,
  implementation = [],
}) {
  return defineScenario(createSharedAccountScenarioRecord({
    id,
    subcaseId,
    matrixRowId,
    name,
    testFile,
    testTitle,
    input,
    whenType,
    expected,
    implementation,
  }))
}
