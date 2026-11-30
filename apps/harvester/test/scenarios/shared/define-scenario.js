const PRIORITIES = new Set(["P0", "P1", "P2", "P3"])
const SCENARIO_ID_PATTERN = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/
const NON_DECLARATIVE_TYPES = new Set(["function", "symbol", "bigint"])

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function assertDeclarativeValue({ value, path, seen = new WeakSet() }) {
  if (value === null || typeof value !== "object") {
    if (NON_DECLARATIVE_TYPES.has(typeof value)) {
      throw new TypeError(`Scenario definition ${path} must contain declarative data only`)
    }
    return
  }
  if (seen.has(value)) {
    return
  }
  seen.add(value)
  if (!Array.isArray(value) && !isRecord(value)) {
    throw new TypeError(`Scenario definition ${path} must use plain objects and arrays only`)
  }
  for (const [key, child] of Object.entries(value)) {
    assertDeclarativeValue({
      value: child,
      path: `${path}.${key}`,
      seen,
    })
  }
}

function validateScenarioIdentity(record) {
  if (typeof record.id !== "string" || !SCENARIO_ID_PATTERN.test(record.id)) {
    throw new TypeError("Scenario definition id must be a stable uppercase identifier")
  }
  const label = record.name ?? record.title
  if (typeof label !== "string" || label.trim().length === 0) {
    throw new TypeError("Scenario definition requires a non-empty name or title")
  }
  if (record.priority !== undefined && !PRIORITIES.has(record.priority)) {
    throw new TypeError("Scenario definition priority must be P0, P1, P2, or P3")
  }
}

function resolveScenarioContract(record) {
  return {
    initialState: record.given ?? record.initialState,
    orderedSteps: record.when ?? record.inputEvents,
    expectedOutcome: record.then ?? record.expectedState,
    negativeAssertions: record.mustNot ?? record.invariants,
  }
}

function validateScenarioSteps(orderedSteps) {
  for (const [index, step] of orderedSteps.entries()) {
    const stepType = step?.type ?? step?.eventType
    if (!isRecord(step) || typeof stepType !== "string" || !stepType.trim()) {
      throw new TypeError(`Scenario definition ordered step ${index} requires a non-empty type/eventType`)
    }
  }
}

function validateScenarioContract(record) {
  const {
    initialState,
    orderedSteps,
    expectedOutcome,
    negativeAssertions,
  } = resolveScenarioContract(record)
  if (!isRecord(initialState)) {
    throw new TypeError("Scenario definition requires a Given/initialState object")
  }
  if (!Array.isArray(orderedSteps) || orderedSteps.length === 0) {
    throw new TypeError("Scenario definition requires a non-empty When/inputEvents array")
  }
  if (!isRecord(expectedOutcome)) {
    throw new TypeError("Scenario definition requires a Then/expectedState object")
  }
  if (!Array.isArray(negativeAssertions) ||
      negativeAssertions.some((item) => typeof item !== "string" || item.trim().length === 0)) {
    throw new TypeError("Scenario definition requires a mustNot/invariants array of non-empty strings")
  }
  validateScenarioSteps(orderedSteps)
}

function validateScenarioExecution(record) {
  if (record.execution !== undefined &&
      (!isRecord(record.execution) ||
       typeof record.execution.executorId !== "string" ||
       record.execution.executorId.trim().length === 0)) {
    throw new TypeError("Scenario definition execution.executorId must be a non-empty string")
  }
  if (record.executable === true &&
      (!isRecord(record.execution) || typeof record.execution.executorId !== "string")) {
    throw new TypeError("Executable scenario definition requires an explicit execution.executorId")
  }
}

function validateScenarioDefinition(record) {
  validateScenarioIdentity(record)
  validateScenarioContract(record)
  validateScenarioExecution(record)
  assertDeclarativeValue({
    value: record,
    path: "root",
  })
}

function deepFreeze(value) {
  const seen = new WeakSet()
  function freeze(current) {
    if (current === null || typeof current !== "object" || seen.has(current)) {
      return current
    }
    seen.add(current)
    for (const child of Object.values(current)) {
      freeze(child)
    }
    return Object.freeze(current)
  }
  return freeze(value)
}

/**
 * Define one strategy-neutral immutable scenario record.
 *
 * Strategy-specific validators remain responsible for business references and
 * domain invariants. This factory validates the common declarative envelope.
 *
 * @param {object} record Plain scenario definition.
 * @returns {object} Deeply immutable scenario definition.
 */
export function defineScenario(record) {
  if (!isRecord(record)) {
    throw new TypeError("Scenario definition must be a plain object")
  }
  validateScenarioDefinition(record)
  return deepFreeze(record)
}
