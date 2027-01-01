import { defineScenario } from "../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/authorization-custody.scenario.test.js"
export const basisSource = "apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-position.js"
export const custodySource = "apps/harvester/src/strategies/legacy-position-reducer/domain/legacy-spot-allocation.js"
export const workflowSource = "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js"
export const allocatorSource = "apps/harvester/src/domain/orders/allocate-order-commitments.js"

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})

function createDsrExecutionContract({ status }) {
  const executable = status !== "BLOCKED" && status !== "UNSUPPORTED"
  return {
    inputSchema: DSR_INPUT_SCHEMA,
    input: Object.freeze({}),
    execution: { executorId: "legacy-position-reducer.authorization-custody" },
    executable,
    executionStatus: executable ? "EXECUTABLE" : "BLOCKED",
    readinessReasons: Object.freeze(
      executable ? [] : ["This scenario has no approved executable contract."],
    ),
  }
}

function createScenarioCoverage() {
  return {
    rules: [
      "RS_LEGACY_BASIS_REQUIRED",
      "RS_SPOT_CUSTODY_REQUIRED",
      "RS_EXTERNAL_INVENTORY_NOT_OWNED",
      "RS_NO_SYNTHETIC_INVENTORY",
      "RS_CUSTODY_CONSERVATION",
      "RS_ACCOUNT_BASE_RESERVATION",
      "RS_STRATEGY_OWNERSHIP_ISOLATION",
    ],
    decisions: ["RS_SELL_ELIGIBILITY", "RS_ACCOUNT_ALLOCATION"],
    states: [],
    transitions: [],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_NO_SYNTHETIC_INVENTORY",
      "RS_CUSTODY_CONSERVATION",
      "RS_RESERVATION_CONSERVATION",
    ],
  }
}

function createMappedSubcases({ id, name, status, subcases, title, caseTestFile = testFile }) {
  return subcases
    ? subcases.map((subcase) => ({
      ...subcase,
      test: status === "BLOCKED"
        ? null
        : {
          file: caseTestFile,
          title,
        },
    }))
    : [{
    id: `${id}-A`,
    description: name,
    status,
    test: {
      file: caseTestFile,
      title,
    },
    evidence: null,
  }]
}

export function makeCase({
  id,
  caseTestFile = testFile,
  name,
  layer = "DOMAIN",
  input,
  step,
  expected,
  mustNot,
  implementation,
  status = "TEST-MAPPED",
  subcases,
  caseTestTitle,
}) {
  const title = caseTestTitle ?? `${id}: ${name}`
  const mappedSubcases = createMappedSubcases({
    id,
    name,
    status,
    subcases,
    title,
    caseTestFile,
  })

  return defineScenario({
    id,
    family: "RS-001",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
      "issue-1780: RS-001 authorization and custody",
    ],
    layer,
    configFields: [
      "RS_PAIR.legacyPosition.invested",
      "RS_PAIR.legacyPosition.quantity",
      "RS_PAIR.sellQuantity",
    ],
    covers: createScenarioCoverage(),
    given: {
      input,
    },
    when: [{
      type: step,
      inputKey: "input",
      saveAs: "actual",
    }],
    then: expected,
    mustNot,
    subcases: mappedSubcases,
    implementation,
    test: {
      file: caseTestFile,
      title,
    },
    status,
    evidence: null,
    ...createDsrExecutionContract({ status }),
  })
}

