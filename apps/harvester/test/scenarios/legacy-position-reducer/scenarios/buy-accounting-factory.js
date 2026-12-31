import { defineScenario } from "../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/buy-accounting.scenario.test.js"
const workflowSource = "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js"
const portfolioSource = "apps/harvester/src/domain/portfolio/portfolio.js"
const buyPolicySource = "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js"
const orderOwnershipSource = "apps/harvester/src/domain/orders/order-ownership.js"
const orderRegistrySource = "apps/harvester/src/domain/orders/order-registry.js"

function createBuySubcases({ id, name, status, blocker, title, caseTestFile = testFile }) {
  return [{
    id: `${id}-A`,
    description: name,
    status,
    test: status === "BLOCKED" ? null : {
      file: caseTestFile,
      title,
    },
    ...(status === "BLOCKED" ? { blocker } : {}),
    evidence: null,
  }]
}

function createBuyCaseMappings({ id, name, status, blocker, title, subcases, caseTestFile = testFile }) {
  const mappedSubcases = subcases
    ? subcases.map((subcase) => ({
      ...subcase,
      test: status === "BLOCKED" ? null : {
        file: caseTestFile,
        title,
      },
    }))
    : createBuySubcases({
      id,
      name,
      status,
      blocker,
      title,
      caseTestFile,
    })
  return {
    test: status === "BLOCKED" ? null : {
      file: caseTestFile,
      title,
    },
    subcases: mappedSubcases,
  }
}

function createBuyCaseCoverage({ rules, invariants }) {
  return {
    rules,
    decisions: ["RS_BUY_ELIGIBILITY"],
    states: ["ACCUMULATING"],
    transitions: [],
    invariants: [
      ...new Set([
        "RS_STABLE_OWNERSHIP",
        "RS_EXACT_ONCE",
        "RS_FINANCIAL_CONSERVATION",
        ...invariants,
      ]),
    ],
  }
}

const DSR_INPUT_SCHEMA = Object.freeze({
  type: "object",
  required: [],
  properties: Object.freeze({}),
  additionalProperties: false,
})

function createBuyDsrExecutionContract({ status }) {
  const executable = status !== "BLOCKED" && status !== "UNSUPPORTED"
  return {
    inputSchema: DSR_INPUT_SCHEMA,
    input: Object.freeze({}),
    execution: { executorId: "legacy-position-reducer.buy-accounting" },
    executable,
    executionStatus: executable ? "EXECUTABLE" : "BLOCKED",
    readinessReasons: Object.freeze(
      executable ? [] : ["This BUY scenario has no approved DSR execution contract."],
    ),
  }
}

const BUY_ACCOUNTING_MUST_NOT = Object.freeze([
  "create recovery inventory from a submitted or acknowledged BUY without a confirmed canonical Fill",
  "derive invested quote cost from the limit price when actual Fill quote quantity is available",
  "apply one canonical Fill more than once",
  "adopt an external Fill without immutable RS order ownership",
])

function createBuyCaseDefinition({
  id,
  name,
  input,
  expected,
  rules,
  invariants,
  status,
  blocker,
  layer,
  stepType,
  mappings,
  configFields,
  implementation = [],
}) {
  return defineScenario({
    id,
    family: "RS-002",
    name,
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md#6-buy-tranche-accumulation-and-eligibility",
      "issue-1780: RS-002 BUY accounting",
    ],
    layer,
    configFields: configFields ?? [
      "RS_PAIR.orderQuantity",
      "RS_PAIR.investment",
    ],
    covers: createBuyCaseCoverage({
      rules,
      invariants,
    }),
    given: { input },
    when: [{
      type: stepType,
      inputKey: "input",
      saveAs: "actual",
    }],
    then: expected,
    mustNot: BUY_ACCOUNTING_MUST_NOT,
    subcases: mappings.subcases,
    implementation: [
      workflowSource,
      portfolioSource,
      buyPolicySource,
      orderOwnershipSource,
      orderRegistrySource,
      ...implementation,
    ],
    test: mappings.test,
    status,
    evidence: null,
    ...(status === "BLOCKED" ? { blocker } : {}),
    ...createBuyDsrExecutionContract({ status }),
  })
}

export function makeBuyCase(options) {
  const normalized = {
    caseTestFile: testFile,
    rules: [],
    invariants: [],
    status: "TEST-MAPPED",
    layer: "APPLICATION",
    stepType: "apply-recovery-buy-scenario",
    ...options,
  }
  const title = normalized.caseTestTitle ?? `${normalized.id}: ${normalized.name}`
  const mappings = createBuyCaseMappings({
    ...normalized,
    title,
  })
  return createBuyCaseDefinition({
    ...normalized,
    title,
    mappings,
  })
}

