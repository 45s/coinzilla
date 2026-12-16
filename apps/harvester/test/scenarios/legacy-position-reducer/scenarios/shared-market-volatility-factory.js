import { defineScenario } from "../../shared/define-scenario.js"

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})

export function makeSharedMarketVolatilityScenario({
  id,
  subcaseId,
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
  return defineScenario({
    id,
    family: "RS-008",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/volatility-protection.md",
      "apps/harvester/docs/domain/legacy-position-reducer-scenario-testing.md#rs-008--cg-rs-shared-account-resources-and-concurrency-p0",
      `issue-1780: ${subcaseId}`,
    ],
    layer: "APPLICATION",
    configFields,
    covers: {
      rules: covers.rules ?? [],
      decisions: covers.decisions ?? [],
      states: covers.states ?? [],
      transitions: covers.transitions ?? [],
      invariants: covers.invariants ?? ["RS_STABLE_OWNERSHIP"],
    },
    given: { input },
    when: [{ type: whenType, inputKey: "input" }],
    then: expected,
    mustNot: [
      "bypass an independent market pause while applying a volatility exception",
      "cancel a recovery SELL or an external/manual order",
      "perform a real exchange operation",
      ...mustNot,
    ],
    subcases: [{
      id: subcaseId,
      description: name,
      status: "TEST-MAPPED",
      test: { file: testFile, title: testTitle },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/shared/application/create-submission-gate.js",
      "apps/harvester/src/strategies/legacy-position-reducer/index.js",
    ],
    test: { file: testFile, title: testTitle },
    status: "TEST-MAPPED",
    evidence: null,
    inputSchema: DSR_INPUT_SCHEMA,
    input: Object.freeze({}),
    execution: { executorId: "recovery-seller.shared-market-volatility" },
    executable: true,
    executionStatus: "EXECUTABLE",
    readinessReasons: Object.freeze([]),
  })
}
