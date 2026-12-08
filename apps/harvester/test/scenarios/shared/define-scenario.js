import { validateScenarioGraph } from "../../../src/application/scenario-runner/validate-scenario-graph.js"
import {
  isValidScenarioInputSchema,
  validateScenarioInput,
} from "../../../src/application/scenario-runner/validate-scenario-input.js"

const CANONICAL_SCENARIO_DEFINITIONS = new WeakSet()
const PRIORITIES = new Set(["P0", "P1", "P2", "P3"])
const STATUSES = new Set([
  "SPECIFIED",
  "TEST-MAPPED",
  "VERIFIED",
  "PARTIAL",
  "MISSING",
  "BLOCKED",
  "UNSUPPORTED",
])
const SCENARIO_ID_PATTERN = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/
const EXECUTOR_ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9._:-]*$/

function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function assertPlainContainer({
  value,
  path,
}) {
  if (!Array.isArray(value) && !isPlainRecord(value)) {
    throw new TypeError(`Scenario definition ${path} must use plain objects and arrays only`)
  }
}

function assertDenseArray({
  value,
  path,
}) {
  if (!Array.isArray(value)) {
    return
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) {
      throw new TypeError(`Scenario definition ${path} must not contain sparse arrays`)
    }
  }
}

function assertDataProperties({
  value,
  path,
  seen,
}) {
  const keys = Reflect.ownKeys(value)
    .filter((key) => !(Array.isArray(value) && key === "length"))
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError(`Scenario definition ${path} must use enumerable data properties only`)
    }
    assertDeclarativeValue({
      value: descriptor.value,
      path: `${path}.${String(key)}`,
      seen,
    })
  }
}

function assertDeclarativeValue({
  value,
  path,
  seen = new WeakSet(),
}) {
  if (value === null || typeof value !== "object") {
    if (["function", "symbol", "bigint"].includes(typeof value) ||
        (typeof value === "number" && !Number.isFinite(value))) {
      throw new TypeError(`Scenario definition ${path} must contain finite declarative data only`)
    }
    return
  }
  if (seen.has(value)) {
    return
  }
  seen.add(value)
  assertPlainContainer({
    value,
    path,
  })
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError(`Scenario definition ${path} must not contain symbol keys`)
  }
  assertDenseArray({
    value,
    path,
  })
  assertDataProperties({
    value,
    path,
    seen,
  })
}

function cloneDeclarativeValue({
  value,
  seen = new WeakMap(),
}) {
  if (value === null || typeof value !== "object") {
    return value
  }
  if (seen.has(value)) {
    return seen.get(value)
  }
  const clone = Array.isArray(value)
    ? []
    : Object.create(Object.getPrototypeOf(value))
  seen.set(value, clone)
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === "length") {
      continue
    }
    Object.defineProperty(clone, key, {
      value: cloneDeclarativeValue({
        value: value[key],
        seen,
      }),
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  return clone
}

function deepFreeze({
  value,
  seen = new WeakSet(),
}) {
  if (value === null || typeof value !== "object" || seen.has(value)) {
    return value
  }
  seen.add(value)
  for (const child of Object.values(value)) {
    deepFreeze({
      value: child,
      seen,
    })
  }
  return Object.freeze(value)
}

function assertStringArray({
  value,
  path,
  nonEmpty = false,
  identifiers = false,
  allowDuplicates = false,
}) {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0)) {
    throw new TypeError(`Scenario definition ${path} must be ${nonEmpty ? "a non-empty" : "an"} array of strings`)
  }
  for (const item of value) {
    if (typeof item !== "string" || !item.trim() ||
        (identifiers && !IDENTIFIER_PATTERN.test(item))) {
      throw new TypeError(`Scenario definition ${path} contains an invalid string`)
    }
  }
  if (!allowDuplicates && new Set(value).size !== value.length) {
    throw new TypeError(`Scenario definition ${path} must not contain duplicate identifiers`)
  }
}

function normalizeScenarioAliases({ definition }) {
  definition.name ??= definition.title
  definition.given ??= definition.initialState
  definition.when ??= definition.inputEvents
  definition.then ??= definition.expectedState
  definition.mustNot ??= definition.invariants
  definition.status = definition.coverageStatus ?? definition.status
}

function normalizeScenarioCoverage({ definition }) {
  const existingCoverage = definition.covers ?? {}
  definition.covers = {
    ...existingCoverage,
    requirements: definition.relatedRequirements ?? existingCoverage.requirements ?? [],
    criticalBehaviors: definition.relatedCriticalBehaviors ?? existingCoverage.criticalBehaviors ?? [],
  }
}

function normalizeExecutionStatus({ definition }) {
  if (definition.executionStatus !== undefined) {
    return
  }
  if (definition.executable === true) {
    definition.executionStatus = "EXECUTABLE"
  } else if (definition.executable === false) {
    definition.executionStatus = "BLOCKED"
  }
}

function normalizeDefinition({ record }) {
  const definition = cloneDeclarativeValue({
    value: record,
  })
  normalizeScenarioAliases({
    definition,
  })
  normalizeScenarioCoverage({
    definition,
  })
  normalizeExecutionStatus({
    definition,
  })
  return definition
}

function validateIdentity({ definition }) {
  if (typeof definition.id !== "string" || !SCENARIO_ID_PATTERN.test(definition.id)) {
    throw new TypeError("Scenario definition id must be a stable uppercase identifier")
  }
  if (typeof definition.family !== "string" || !IDENTIFIER_PATTERN.test(definition.family)) {
    throw new TypeError("Scenario definition requires a valid family identifier")
  }
  if (typeof definition.name !== "string" || !definition.name.trim()) {
    throw new TypeError("Scenario definition requires a non-empty name")
  }
  if (!PRIORITIES.has(definition.priority)) {
    throw new TypeError("Scenario definition priority must be P0, P1, P2, or P3")
  }
}

function validateCoverage({ definition }) {
  if (!isPlainRecord(definition.covers) || Object.keys(definition.covers).length === 0) {
    throw new TypeError("Scenario definition covers must be a non-empty coverage object")
  }
  for (const [key, values] of Object.entries(definition.covers)) {
    assertStringArray({
      value: values,
      path: `covers.${key}`,
      identifiers: true,
    })
  }
}

function validateReadinessMetadata({ definition }) {
  if (definition.readinessReasons !== undefined) {
    assertStringArray({
      value: definition.readinessReasons,
      path: "readinessReasons",
      allowDuplicates: true,
    })
  }
}

function validateTestMetadata({ definition }) {
  if (definition.test !== null && (!isPlainRecord(definition.test) ||
      typeof definition.test.file !== "string" || !definition.test.file.trim() ||
      typeof definition.test.title !== "string" || !definition.test.title.trim())) {
    throw new TypeError("Scenario definition test must be null or contain non-empty file and title")
  }
  if (definition.evidence !== null && !isPlainRecord(definition.evidence)) {
    throw new TypeError("Scenario definition evidence must be null or a plain object")
  }
}

function validateNextScenarioMetadata({ definition }) {
  const nextScenarioIds = [
    ...(definition.nextScenarioId === undefined ? [] : [definition.nextScenarioId]),
    ...(definition.nextScenarioIds ?? []),
  ]
  if (definition.nextScenarioId !== undefined &&
      (typeof definition.nextScenarioId !== "string" ||
       !SCENARIO_ID_PATTERN.test(definition.nextScenarioId))) {
    throw new TypeError("Scenario definition nextScenarioId must be a valid scenario identifier")
  }
  if (definition.nextScenarioIds !== undefined) {
    assertStringArray({
      value: definition.nextScenarioIds,
      path: "nextScenarioIds",
      nonEmpty: true,
      identifiers: true,
    })
    if (definition.nextScenarioIds.some((scenarioId) => !SCENARIO_ID_PATTERN.test(scenarioId))) {
      throw new TypeError("Scenario definition nextScenarioIds must contain valid scenario identifiers")
    }
  }
  if (new Set(nextScenarioIds).size !== nextScenarioIds.length) {
    throw new TypeError("Scenario definition next-scenario links must not contain duplicates")
  }
  if (nextScenarioIds.includes(definition.id)) {
    throw new TypeError("Scenario definition cannot link to itself")
  }
}

function validateMetadata({ definition }) {
  assertStringArray({
    value: definition.authority,
    path: "authority",
    nonEmpty: true,
  })
  if (typeof definition.layer !== "string" || !/^[A-Z][A-Z0-9_-]*$/.test(definition.layer)) {
    throw new TypeError("Scenario definition requires a valid layer")
  }
  assertStringArray({
    value: definition.configFields,
    path: "configFields",
    identifiers: true,
  })
  if (!STATUSES.has(definition.status)) {
    throw new TypeError("Scenario definition status is invalid")
  }
  assertStringArray({
    value: definition.implementation,
    path: "implementation",
  })
  validateCoverage({ definition })
  validateReadinessMetadata({ definition })
  validateNextScenarioMetadata({ definition })
  validateTestMetadata({ definition })
}

function validateOrderedSteps({ steps }) {
  const stepIds = new Set()
  for (const [index, step] of steps.entries()) {
    const stepType = step?.type ?? step?.eventType
    if (!isPlainRecord(step) || typeof stepType !== "string" || !stepType.trim()) {
      throw new TypeError(`Scenario definition ordered step ${index} requires a non-empty type/eventType`)
    }
    if (step.id !== undefined) {
      if (typeof step.id !== "string" || !IDENTIFIER_PATTERN.test(step.id) || stepIds.has(step.id)) {
        throw new TypeError(`Scenario definition ordered step ${index} has an invalid or duplicate id`)
      }
      stepIds.add(step.id)
    }
  }
}

function validateBehavior({ definition }) {
  if (!isPlainRecord(definition.given)) {
    throw new TypeError("Scenario definition requires a Given object")
  }
  if (!Array.isArray(definition.when) || definition.when.length === 0) {
    throw new TypeError("Scenario definition requires a non-empty When array")
  }
  if (!isPlainRecord(definition.then)) {
    throw new TypeError("Scenario definition requires a Then object")
  }
  assertStringArray({
    value: definition.mustNot,
    path: "mustNot",
    allowDuplicates: true,
  })
  validateOrderedSteps({
    steps: definition.when,
  })
}

function validateSubcases({ definition }) {
  if (!Array.isArray(definition.subcases)) {
    throw new TypeError("Scenario definition subcases must be an array")
  }
  const subcaseIds = new Set()
  for (const [index, subcase] of definition.subcases.entries()) {
    if (!isPlainRecord(subcase) || typeof subcase.id !== "string" ||
        !IDENTIFIER_PATTERN.test(subcase.id) || subcaseIds.has(subcase.id)) {
      throw new TypeError(`Scenario definition subcases[${index}] requires a unique valid id`)
    }
    if (typeof subcase.description !== "string" || !subcase.description.trim()) {
      throw new TypeError(`Scenario definition subcases[${index}] requires a description`)
    }
    subcaseIds.add(subcase.id)
  }
}


function resolveGraphPathStep({ definition, subcase, step, stepIndex, currentNodeId }) {
  if (!isPlainRecord(step) || typeof step.transitionId !== "string" ||
      !isPlainRecord(step.event) || typeof step.event.type !== "string") {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" step ${stepIndex} requires a transitionId and typed event`,
    )
  }
  const transition = definition.graph.transitions.find((item) =>
    item.id === step.transitionId && item.from === currentNodeId)
  if (!transition) {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" transition "${step.transitionId}" is not available from current node "${currentNodeId}"`,
    )
  }
  if (step.event.type !== transition.eventType) {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" event type must match transition "${transition.id}"`,
    )
  }
  return transition.to
}

function resolveGraphPathTerminal({ definition, subcase, nodesById }) {
  if (!Array.isArray(subcase.graphSteps) || subcase.graphSteps.length === 0 ||
      subcase.graphSteps.length > definition.graph.maxTransitions) {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" requires a non-empty path within the graph transition bound`,
    )
  }
  let currentNodeId = definition.graph.startNodeId
  for (const [stepIndex, step] of subcase.graphSteps.entries()) {
    currentNodeId = resolveGraphPathStep({
      definition,
      subcase,
      step,
      stepIndex,
      currentNodeId,
    })
  }
  const terminal = nodesById.get(currentNodeId)
  if (terminal?.kind !== "TERMINAL") {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" path must end at a terminal node`,
    )
  }
  return terminal
}

function validateGraphPathExpectedThen({ subcase, terminal }) {
  const expectedThen = subcase.then ?? terminal.expectedState
  if (!isPlainRecord(expectedThen) || Object.keys(expectedThen).length === 0) {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" requires an expected Then state on the subcase or terminal node`,
    )
  }
}

function validateGraphPathInput({ definition, subcase }) {
  if (subcase.input === undefined) {
    return
  }
  if (definition.inputSchema === undefined) {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" input requires an inputSchema`,
    )
  }
  const result = validateScenarioInput({
    schema: definition.inputSchema,
    input: subcase.input,
  })
  if (!result.valid) {
    throw new TypeError(
      `Scenario graph subcase "${subcase.id}" input is invalid: ${result.errors.join("; ")}`,
    )
  }
}

function validateGraphPathSubcases({ definition }) {
  const graphSubcases = definition.subcases.filter((subcase) =>
    Object.hasOwn(subcase, "graphSteps"))
  if (graphSubcases.length === 0) {
    return
  }
  if (!definition.graph) {
    throw new TypeError("Scenario graph path subcases require a canonical graph")
  }
  const nodesById = new Map(definition.graph.nodes.map((node) => [node.id, node]))
  for (const subcase of graphSubcases) {
    const terminal = resolveGraphPathTerminal({
      definition,
      subcase,
      nodesById,
    })
    validateGraphPathExpectedThen({
      subcase,
      terminal,
    })
    validateGraphPathInput({
      definition,
      subcase,
    })
  }
}

function validateExecutionDeclaration({ definition }) {
  if (definition.execution !== undefined &&
      (!isPlainRecord(definition.execution) ||
       typeof definition.execution.executorId !== "string" ||
       !EXECUTOR_ID_PATTERN.test(definition.execution.executorId) ||
       Object.keys(definition.execution).some((key) => key !== "executorId"))) {
    throw new TypeError("Scenario definition execution must contain only a valid executorId")
  }
  if (definition.executable !== undefined && typeof definition.executable !== "boolean") {
    throw new TypeError("Scenario definition executable must be a boolean")
  }
  if (definition.executionStatus !== undefined &&
      !["EXECUTABLE", "BLOCKED", "PRELIMINARY"].includes(definition.executionStatus)) {
    throw new TypeError("Scenario definition executionStatus must be EXECUTABLE or BLOCKED")
  }
}

function validateExecutionReadiness({ definition }) {
  if (definition.executable === true &&
      (!definition.execution || definition.status === "BLOCKED" ||
       definition.executionStatus !== "EXECUTABLE")) {
    throw new TypeError("Executable scenario requires a resolved executor and EXECUTABLE readiness")
  }
  if (definition.executable === false &&
      (!Array.isArray(definition.readinessReasons) || definition.readinessReasons.length === 0 ||
       definition.executionStatus === "EXECUTABLE")) {
    throw new TypeError("Non-executable scenario requires blocked readinessReasons")
  }
  if (["BLOCKED", "PRELIMINARY"].includes(definition.executionStatus) &&
      (!Array.isArray(definition.readinessReasons) || definition.readinessReasons.length === 0)) {
    throw new TypeError("Blocked or preliminary execution requires readinessReasons")
  }
  if (definition.executionStatus === "EXECUTABLE" && definition.executable !== true) {
    throw new TypeError("EXECUTABLE executionStatus requires executable true")
  }
}

function validateExecution({ definition }) {
  validateExecutionDeclaration({ definition })
  validateExecutionReadiness({ definition })
}

function validateInputContract({ definition }) {
  const hasInput = definition.input !== undefined
  const hasDefaultInput = definition.defaultInput !== undefined
  if (definition.inputSchema === undefined) {
    if (hasInput || hasDefaultInput) {
      throw new TypeError("Scenario input and defaultInput require inputSchema")
    }
    return
  }
  if (!isValidScenarioInputSchema({ schema: definition.inputSchema })) {
    throw new TypeError("Scenario definition inputSchema is invalid")
  }
  for (const input of [definition.input, definition.defaultInput]) {
    if (input === undefined) {
      continue
    }
    const result = validateScenarioInput({
      schema: definition.inputSchema,
      input,
    })
    if (!result.valid) {
      throw new TypeError(`Scenario definition input/defaultInput is invalid: ${result.errors.join("; ")}`)
    }
  }
}

function validateScenarioDefinition({ definition }) {
  validateIdentity({ definition })
  validateMetadata({ definition })
  validateBehavior({ definition })
  validateSubcases({ definition })
  validateExecution({ definition })
  validateInputContract({ definition })
  if (definition.graph !== undefined) {
    validateScenarioGraph({ graph: definition.graph })
  }
  validateGraphPathSubcases({ definition })
}

export function isCanonicalScenarioDefinition(definition) {
  return CANONICAL_SCENARIO_DEFINITIONS.has(definition)
}

export function defineScenario(record) {
  if (!isPlainRecord(record)) {
    throw new TypeError("Scenario definition must be a plain object")
  }
  assertDeclarativeValue({
    value: record,
    path: "root",
  })
  const definition = normalizeDefinition({ record })
  validateScenarioDefinition({ definition })
  const canonicalDefinition = deepFreeze({ value: definition })
  CANONICAL_SCENARIO_DEFINITIONS.add(canonicalDefinition)
  return canonicalDefinition
}
