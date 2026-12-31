import { defineScenario } from "../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SCENARIO_READINESS_REASONS,
} from "./runtime-factory.js"

function createUnknownSellOutcomeCoverage() {
  return {
    rules: [
      "RS_UNKNOWN_OUTCOME_NO_RETRY",
      "RS_STOP_BLOCKS_NEW_BUY_SPENDING",
      "RS_ACCOUNT_BASE_RESERVATION",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
    ],
    decisions: [
      "RS_ORDER_LIFECYCLE",
      "RS_STOP_GATE",
      "RS_SELL_ELIGIBILITY",
    ],
    states: ["ACCUMULATING", "SELL_SUBMITTED", "UNRESOLVED"],
    transitions: [
      "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      "RS_SELL_SUBMITTED_TO_UNRESOLVED",
    ],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_ONE_SELL_PER_CYCLE",
      "RS_RESERVATION_CONSERVATION",
      "RS_STOP_INVESTMENT_ONLY",
    ],
  }
}

function createUnknownSellOutcomeImplementation() {
  return [
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-stop-workflow.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
  ]
}

function createUnknownSellOutcomeAuthority() {
  return [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: RS-007 unknown outcomes and no blind retry",
  ]
}

function createUnknownSellOutcomeConfigFields() {
  return [
    "RS_PAIR.investment",
    "RS_PAIR.sellQuantity",
    "RS_PAIR.legacyPosition.invested",
    "RS_PAIR.legacyPosition.quantity",
  ]
}

function createUnknownSellOutcomeSubcase({
      id,
      name,
      test,
    }) {
  return [{
    id: `${id}-A`,
    description: name,
    status: "TEST-MAPPED",
    test,
    evidence: null,
  }]
}

function createUnknownSellOutcomeRecord({
  id,
  name,
  testFile,
  testTitle,
  expected,
  mustNot,
}) {
  const test = {
    file: testFile,
    title: testTitle,
  }
  return {
    id,
    family: "RS-007",
    name,
    priority: "P0",
    authority: createUnknownSellOutcomeAuthority(),
    layer: "APPLICATION",
    configFields: createUnknownSellOutcomeConfigFields(),
    covers: createUnknownSellOutcomeCoverage(),
    given: {
      fixture: "validated deterministic LPR runtime configuration with a run-local broker and operational-state store",
      input: RUNTIME_FIXTURE.input,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: id,
    }],
    then: expected,
    mustNot: [
      "place a real exchange order",
      "persist to a real account or durable operational store",
      ...mustNot,
    ],
    subcases: createUnknownSellOutcomeSubcase({
      id,
      name,
      test,
    }),
    implementation: createUnknownSellOutcomeImplementation(),
    test,
    status: "TEST-MAPPED",
    evidence: null,
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
    inputSchema: RUNTIME_FIXTURE.inputSchema,
    input: RUNTIME_FIXTURE.input,
    execution: {
      executorId: "legacy-position-reducer.production-runtime",
    },
  }
}

export function makeUnknownSellOutcomeScenario({
  id,
  name,
  testFile,
  testTitle,
  expected,
  mustNot = [],
}) {
  return defineScenario(createUnknownSellOutcomeRecord({
    id,
    name,
    testFile,
    testTitle,
    expected,
    mustNot,
  }))
}
