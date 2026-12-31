import { defineScenario } from "../../shared/define-scenario.js"

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})

function createSharedMarketVolatilityCoverage({ covers }) {
  return {
    rules: covers.rules ?? [],
    decisions: covers.decisions ?? [],
    states: covers.states ?? [],
    transitions: covers.transitions ?? [],
    invariants: covers.invariants ?? ["RS_STABLE_OWNERSHIP"],
  }
}

function createSharedMarketVolatilityTestReference({ testFile, testTitle }) {
  return {
    file: testFile,
    title: testTitle,
  }
}

function createSharedMarketVolatilityMustNot({ mustNot }) {
  return [
    "bypass an independent market pause while applying a volatility exception",
    "cancel a recovery SELL or an external/manual order",
    "perform a real exchange operation",
    ...mustNot,
  ]
}

function createSharedMarketVolatilityAuthority({ matrixRowId, subcaseId }) {
  return [
    "apps/harvester/docs/strategies/conservative/volatility-protection.md",
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-scenario-testing.md#rs-008--cg-rs-shared-account-resources-and-concurrency-p0",
    `issue-1780: ${matrixRowId ?? subcaseId}`,
  ]
}

function createSharedMarketVolatilitySubcase({
  subcaseId,
  name,
  test,
}) {
  return [{
    id: subcaseId,
    description: name,
    status: "TEST-MAPPED",
    test,
    evidence: null,
  }]
}

function createSharedMarketVolatilityImplementation() {
  return [
    "apps/harvester/src/shared/application/create-submission-gate.js",
    "apps/harvester/src/strategies/legacy-position-reducer/index.js",
  ]
}

function createSharedMarketVolatilityRecord({
  id,
  subcaseId,
  matrixRowId,
  name,
  testFile,
  testTitle,
  input,
  whenType,
  expected,
  configFields,
  covers,
  mustNot,
}) {
  const test = createSharedMarketVolatilityTestReference({
    testFile,
    testTitle,
  })
  return {
    id,
    family: "RS-008",
    name,
    priority: "P0",
    authority: createSharedMarketVolatilityAuthority({
      matrixRowId,
      subcaseId,
    }),
    layer: "APPLICATION",
    configFields,
    covers: createSharedMarketVolatilityCoverage({ covers }),
    given: {
      input,
    },
    when: [{
      type: whenType,
      inputKey: "input",
    }],
    then: expected,
    mustNot: createSharedMarketVolatilityMustNot({ mustNot }),
    subcases: createSharedMarketVolatilitySubcase({
      subcaseId,
      name,
      test,
    }),
    implementation: createSharedMarketVolatilityImplementation(),
    test,
    status: "TEST-MAPPED",
    evidence: null,
    inputSchema: DSR_INPUT_SCHEMA,
    input: Object.freeze({}),
    execution: {
      executorId: "legacy-position-reducer.shared-market-volatility",
    },
    executable: true,
    executionStatus: "EXECUTABLE",
    readinessReasons: Object.freeze([]),
  }
}

export function makeSharedMarketVolatilityScenario({
  id,
  subcaseId,
  matrixRowId,
  name,
  testFile,
  testTitle,
  input = {},
  whenType,
  expected,
  configFields = [],
  covers = {},
  mustNot = [],
}) {
  return defineScenario(createSharedMarketVolatilityRecord({
    id,
    subcaseId,
    matrixRowId,
    name,
    testFile,
    testTitle,
    input,
    whenType,
    expected,
    configFields,
    covers,
    mustNot,
  }))
}
