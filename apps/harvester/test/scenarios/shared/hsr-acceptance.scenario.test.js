import test from "node:test"
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import { createHsrHost, createScenarioGraphExecutionPayload } from "./hsr.js"
import { getScenarioRunnerStrategyRegistrations } from "./scenario-runner-strategy-registrations.js"

function isHsrProductionScenario({ registration, scenario }) {
  return (
    (registration.strategyKey === "CG_CONSERVATIVE" && scenario.id === "CON-SELL-002") ||
    (registration.strategyKey === "GRID" && scenario.id === "GRID-LIFECYCLE-001") ||
    (registration.strategyKey === "GC_AGGRESSIVE" &&
      scenario.id === "GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001") ||
    scenario.family === "LPR-RUNTIME" ||
    scenario.family === "RS-001" ||
    scenario.id === "RS-005-016" ||
    scenario.id === "RS-007-001"
  )
}

function getExecutableScenarios({ strategyRegistrations }) {
  const executableScenarios = []
  for (const registration of strategyRegistrations) {
    for (const scenario of registration.scenarios) {
      if (scenario.executable === true &&
          scenario.executionStatus === "EXECUTABLE" &&
          isHsrProductionScenario({
            registration,
            scenario,
          })) {
        executableScenarios.push({
          registration,
          scenario,
        })
      }
    }
  }
  return executableScenarios
}

function getBusinessContract({ scenario }) {
  return scenario.details ?? scenario
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function matchesExpectedBusinessState({ actual, expected }) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return false
    }
    for (let index = 0; index < expected.length; index += 1) {
      if (!matchesExpectedBusinessState({
        actual: actual[index],
        expected: expected[index],
      })) {
        return false
      }
    }
    return true
  }
  if (isRecord(expected)) {
    return isRecord(actual) &&
      Object.entries(expected).every(([key, expectedValue]) =>
        Object.hasOwn(actual, key) &&
        matchesExpectedBusinessState({
          actual: actual[key],
          expected: expectedValue,
        }))
  }
  return isDeepStrictEqual(actual, expected)
}

function assertScenarioHasBusinessContract({ registration, scenario }) {
  const businessContract = getBusinessContract({ scenario })
  assert.ok(isRecord(businessContract.given),
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare its initial Given state.`)
  assert.ok(Array.isArray(businessContract.when) && businessContract.when.length > 0,
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare a non-empty ordered When event/action list.`)
  assert.ok(businessContract.when.every((step) =>
    isRecord(step) && typeof step.type === "string" && step.type.trim().length > 0),
  `Every When step must declare a business event/action type for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(isRecord(businessContract.then),
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare an explicit expected Then business state.`)
  const businessExpectationKeys = Object.keys(businessContract.then)
    .filter((key) => !["scenarioId", "productionAssertionsPass", "passed"].includes(key))
  assert.ok(businessExpectationKeys.length > 0,
    `Executable business scenario ${registration.strategyId}/${scenario.id} must declare business facts in Then, not only runner metadata.`)
  return businessContract
}

function createScenarioExecutionCases({ scenario, businessContract }) {
  const graphSubcases = (scenario.subcases ?? [])
    .filter((subcase) => Array.isArray(subcase.graphSteps))
  if (graphSubcases.length > 0) {
    return graphSubcases.map((subcase) => {
      const execution = createScenarioGraphExecutionPayload({
        scenario,
        steps: subcase.graphSteps,
      })
      const finalTransition = scenario.graph.transitions.find((transition) =>
        transition.id === execution.nextStep.transitionId)
      const terminal = scenario.graph.nodes.find((node) =>
        node.id === finalTransition?.to)
      return {
        id: subcase.id,
        input: subcase.input ?? scenario.defaultInput ?? scenario.input ?? {},
        execution,
        expectedThen: subcase.then ?? terminal?.expectedState ?? businessContract.then,
      }
    })
  }
  return [{
    id: "canonical",
    input: scenario.defaultInput ?? scenario.input ?? {},
    execution: createScenarioGraphExecutionPayload({ scenario }),
    expectedThen: businessContract.then,
  }]
}

async function executeBusinessScenario({ host, registration, scenario, businessContract }) {
  const executionCases = createScenarioExecutionCases({
    scenario,
    businessContract,
  })
  for (const executionCase of executionCases) {
    const accepted = host.runner.submit({
      strategyId: registration.strategyId,
      scenarioId: scenario.id,
      input: executionCase.input,
      ...(executionCase.execution === undefined ? {} : { execution: executionCase.execution }),
    })
    const result = await host.runner.waitForRun(accepted.runId)
    const graphEvidence = result.output?.history?.at(-1)?.evidence
    const executionEvidence = graphEvidence ?? result.output
    if (graphEvidence) {
      assert.equal(result.output.status, "COMPLETED",
        `Production graph must reach its terminal node for ${registration.strategyId}/${scenario.id}/${executionCase.id}: ${JSON.stringify(result.output.diagnostics)}`)
    } else {
      assert.equal(result.output?.passed, true,
        `Production business behavior must satisfy its independent oracle for ${registration.strategyId}/${scenario.id}/${executionCase.id}: ${JSON.stringify(result.output?.assertions)}`)
    }
    const actualBusinessState = executionEvidence.businessState ?? executionEvidence.output
    const expectedBusinessState = executionCase.expectedThen
    const hasExplicitThen = businessContract.expectedState === undefined ||
      expectedBusinessState !== businessContract.expectedState
    if (hasExplicitThen) {
      assert.equal(matchesExpectedBusinessState({
        actual: actualBusinessState,
        expected: expectedBusinessState,
      }), true,
      `Actual production business state must match the canonical Then facts for ${registration.strategyId}/${scenario.id}/${executionCase.id}. Expected: ${JSON.stringify(expectedBusinessState)}. Actual: ${JSON.stringify(actualBusinessState)}.`)
    }
    assert.ok(Array.isArray(executionEvidence.assertions) && executionEvidence.assertions.length > 0,
      `Business scenario ${registration.strategyId}/${scenario.id}/${executionCase.id} must include independent named business assertions.`)
    assert.ok(executionEvidence.assertions.every((assertion) =>
      assertion.passed === true &&
      typeof assertion.name === "string" &&
      assertion.name.trim().length > 0 &&
      Object.hasOwn(assertion, "actual") &&
      Object.hasOwn(assertion, "expected")),
    `Every independent business assertion must pass and have a name for ${registration.strategyId}/${scenario.id}/${executionCase.id}.`)
  }
}

test("HSR explicitly selects every required LPR, Conservative and Aggressive production scenario", () => {
  const scenarios = getExecutableScenarios({
    strategyRegistrations: getScenarioRunnerStrategyRegistrations(),
  })
  const selectedIds = new Set(scenarios.map(({ scenario }) => scenario.id))
  const requiredIds = [
    "RS-005-016",
    "RS-007-001",
    "CON-SELL-002",
    "GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001",
    "GRID-LIFECYCLE-001",
    "RS-RUNTIME-SELL-INTENT-PERSISTENCE-FAILURE-001",
    "RS-RUNTIME-SELL-INTENT-VALIDATION-FAILURE-001",
    "RS-RUNTIME-FULL-CYCLE-001",
    "RS-RUNTIME-SELL-BROKER-EXCEPTION-001",
    "RS-RUNTIME-SELL-OUTCOME-PERSISTENCE-FAILURE-001",
    "RS-RUNTIME-SELL-OUTCOME-AND-STOP-PERSISTENCE-FAILURE-001",
    "RS-RUNTIME-SELL-STOP-PERSISTENCE-FAILURE-001",
    "RS-RUNTIME-SELL-RESERVATION-FAILURE-001",
    "RS-RUNTIME-SELL-TERMINAL-RECONCILIATION-PERSISTENCE-FAILURE-001",
  ]

  for (const scenarioId of requiredIds) {
    assert.ok(selectedIds.has(scenarioId), `HSR must execute required production scenario ${scenarioId}.`)
  }
})

test("HSR executes every eligible canonical production-runtime scenario and verifies its expected outcome", async () => {
  const host = createHsrHost()
  const strategyRegistrations = getScenarioRunnerStrategyRegistrations()
  try {
    const scenarios = getExecutableScenarios({
      strategyRegistrations,
    })
    assert.ok(scenarios.length > 0,
      "HSR must discover executable business scenarios from the canonical strategy registrations.")

    for (const { registration, scenario } of scenarios) {
      const businessContract = assertScenarioHasBusinessContract({
        registration,
        scenario,
      })
      await executeBusinessScenario({
        host,
        registration,
        scenario,
        businessContract,
      })
    }

  } finally {
    await host.runner.close()
  }
})


test("HSR rejects actual business output that differs from Then even when the executor echoes Then", async () => {
  const then = {
    buyOrderSubmitted: true,
  }
  const scenario = {
    id: "RS-TEST-001",
    input: {},
    details: {
      given: {},
      when: [{ type: "MARKET_TICK" }],
      then,
    },
  }
  const host = {
    runner: {
      submit: () => ({ runId: "hsr-then-mismatch" }),
      waitForRun: async () => ({
        output: {
          passed: true,
          expected: then,
          output: {
            buyOrderSubmitted: false,
          },
          assertions: [{
            name: "executor supplied an unrelated passing assertion",
            actual: true,
            expected: true,
            passed: true,
          }],
        },
      }),
    },
  }

  await assert.rejects(executeBusinessScenario({
    host,
    registration: { strategyId: "legacy-position-reducer" },
    scenario,
    businessContract: scenario.details,
  }), /actual production business (?:output|state).*canonical Then/i,
  "HSR must compare actual production business facts with Then instead of trusting an executor's echoed expected value.")
})


const GRAPH_PATH_MATRIX_GRAPH = {
  startNodeId: "orders-open",
  maxTransitions: 1,
  nodes: [
    {
      id: "orders-open",
      kind: "STATE",
    },
    {
      id: "buy-filled",
      kind: "TERMINAL",
      expectedState: {
        buyFilled: true,
      },
    },
    {
      id: "sell-filled",
      kind: "TERMINAL",
      expectedState: {
        sellFilled: true,
      },
    },
  ],
  transitions: [
    {
      id: "buy-fill",
      from: "orders-open",
      to: "buy-filled",
      eventType: "BUY_FILL",
    },
    {
      id: "sell-fill",
      from: "orders-open",
      to: "sell-filled",
      eventType: "SELL_FILL",
    },
  ],
}

const GRAPH_PATH_MATRIX_SUBCASES = [
  {
    id: "buy-first",
    description: "Fill the BUY commitment first",
    input: {
      profile: "buy-first",
    },
    graphSteps: [{
      transitionId: "buy-fill",
      event: {
        type: "BUY_FILL",
      },
    }],
    then: {
      buyFilled: true,
    },
  },
  {
    id: "sell-first",
    description: "Fill the SELL commitment first",
    input: {
      profile: "sell-first",
    },
    graphSteps: [{
      transitionId: "sell-fill",
      event: {
        type: "SELL_FILL",
      },
    }],
    then: {
      sellFilled: true,
    },
  },
]

function createGraphPathMatrixScenario() {
  return {
    id: "RS-GRAPH-PATH-MATRIX-001",
    input: {
      profile: "default",
    },
    when: [{
      type: "BUY_FILL",
    }],
    then: {
      bothFilled: true,
    },
    graph: GRAPH_PATH_MATRIX_GRAPH,
    subcases: GRAPH_PATH_MATRIX_SUBCASES,
  }
}

function createGraphPathMatrixHost({ submissions }) {
  return {
    runner: {
      submit(payload) {
        submissions.push(payload)
        return {
          runId: `graph-path-${submissions.length}`,
        }
      },
      async waitForRun(runId) {
        const [, , runNumber] = runId.split("-")
        const submitted = submissions[Number(runNumber) - 1]
        const { transitionId } = submitted.execution.nextStep
        const businessState = transitionId === "buy-fill"
          ? {
            buyFilled: true,
            diagnostic: "production evidence",
          }
          : {
            sellFilled: true,
            diagnostic: "production evidence",
          }
        return {
          output: {
            passed: true,
            businessState,
            assertions: [{
              name: "production path completed",
              actual: true,
              expected: true,
              passed: true,
            }],
          },
        }
      },
    },
  }
}

test("HSR executes every declared graph subcase with its own path, input profile and Then oracle", async () => {
  const submissions = []
  const scenario = createGraphPathMatrixScenario()
  const host = createGraphPathMatrixHost({
    submissions,
  })

  await executeBusinessScenario({
    host,
    registration: {
      strategyId: "legacy-position-reducer",
    },
    scenario,
    businessContract: scenario,
  })

  assert.equal(submissions.length, 2,
    "HSR must execute every required graph subcase instead of selecting only the primary When path.")
  assert.deepEqual(submissions.map((item) => item.execution.nextStep.transitionId), [
    "buy-fill",
    "sell-fill",
  ])
  assert.deepEqual(submissions.map((item) => item.input), [
    {
      profile: "buy-first",
    },
    {
      profile: "sell-first",
    },
  ])
})

test("HSR expected-state matching permits additional diagnostics while checking canonical facts", () => {
  assert.equal(matchesExpectedBusinessState({
    actual: {
      buyOrderSubmitted: true,
      diagnosticEvidence: [{
        factType: "ORDER_SUBMISSION_INTENT",
      }],
    },
    expected: {
      buyOrderSubmitted: true,
    },
  }), true,
  "Unrelated diagnostic evidence may accompany actual business facts without changing the canonical Then assertion.")
})
