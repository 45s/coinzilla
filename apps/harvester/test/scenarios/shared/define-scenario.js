const PRIORITIES = new Set(["P0", "P1", "P2", "P3"])
const STATUSES = new Set([
  "SPECIFIED", "TEST-MAPPED", "VERIFIED", "PARTIAL",
  "MISSING", "BLOCKED", "UNSUPPORTED",
])
const SCENARIO_ID_PATTERN = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/
const EXECUTOR_ID_PATTERN = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9._:-]*$/
const SCHEMA_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"])

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function assertDeclarativeValue({ value, path, seen = new WeakSet() }) {
  if (value === null || typeof value !== "object") {
    if (["function", "symbol", "bigint"].includes(typeof value) ||
        (typeof value === "number" && !Number.isFinite(value))) {
      throw new TypeError(`Scenario definition ${path} must contain finite declarative data only`)
    }
    return
  }
  if (seen.has(value)) return
  seen.add(value)
  if (!Array.isArray(value) && !isRecord(value)) {
    throw new TypeError(`Scenario definition ${path} must use plain objects and arrays only`)
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new TypeError(`Scenario definition ${path} must not contain symbol keys`)
  }
  const keys = Reflect.ownKeys(value).filter((key) => !(Array.isArray(value) && key === "length"))
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) {
        throw new TypeError(`Scenario definition ${path} must not contain sparse arrays`)
      }
    }
  }
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new TypeError(`Scenario definition ${path} must use enumerable data properties only`)
    }
    assertDeclarativeValue({ value: descriptor.value, path: `${path}.${String(key)}`, seen })
  }
}

function cloneDeclarativeValue(value, seen = new WeakMap()) {
  if (value === null || typeof value !== "object") return value
  if (seen.has(value)) return seen.get(value)
  const clone = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value))
  seen.set(value, clone)
  for (const key of Reflect.ownKeys(value)) {
    clone[key] = cloneDeclarativeValue(value[key], seen)
  }
  return clone
}

function deepFreeze(value, seen = new WeakSet()) {
  if (value === null || typeof value !== "object" || seen.has(value)) return value
  seen.add(value)
  for (const child of Object.values(value)) deepFreeze(child, seen)
  return Object.freeze(value)
}

function assertStringArray(value, path, { nonEmpty = false, identifiers = false } = {}) {
  if (!Array.isArray(value) || (nonEmpty && value.length === 0) ||
      value.some((item) => typeof item !== "string" || !item.trim() ||
        (identifiers && !IDENTIFIER_PATTERN.test(item)))) {
    throw new TypeError(`Scenario definition ${path} must be ${nonEmpty ? "a non-empty" : "an"} array of valid strings`)
  }
  if (new Set(value).size !== value.length) {
    throw new TypeError(`Scenario definition ${path} must not contain duplicate identifiers`)
  }
}

function validateSchemaNode(schema, path) {
  if (!isRecord(schema) || !SCHEMA_TYPES.has(schema.type)) {
    throw new TypeError(`Scenario definition ${path} must declare a supported JSON Schema type`)
  }
  if (schema.type === "object") {
    if (schema.properties !== undefined && !isRecord(schema.properties)) {
      throw new TypeError(`Scenario definition ${path}.properties must be an object`)
    }
    if (schema.required !== undefined &&
        (!Array.isArray(schema.required) ||
         schema.required.some((key) => typeof key !== "string" || !key.trim() ||
           !Object.hasOwn(schema.properties ?? {}, key)) ||
         new Set(schema.required).size !== schema.required.length)) {
      throw new TypeError(`Scenario definition ${path}.required must contain unique declared properties`)
    }
    if (schema.additionalProperties !== undefined &&
        typeof schema.additionalProperties !== "boolean" && !isRecord(schema.additionalProperties)) {
      throw new TypeError(`Scenario definition ${path}.additionalProperties must be a boolean or schema`)
    }
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      validateSchemaNode(property, `${path}.properties.${key}`)
    }
    if (isRecord(schema.additionalProperties)) {
      validateSchemaNode(schema.additionalProperties, `${path}.additionalProperties`)
    }
  }
  if (schema.type === "array") {
    if (schema.items !== undefined) validateSchemaNode(schema.items, `${path}.items`)
  }
  if (schema.pattern !== undefined) {
    if (schema.type !== "string" || typeof schema.pattern !== "string") {
      throw new TypeError(`Scenario definition ${path}.pattern is invalid`)
    }
    try { new RegExp(schema.pattern) } catch {
      throw new TypeError(`Scenario definition ${path}.pattern is not a valid regular expression`)
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    throw new TypeError(`Scenario definition ${path}.enum must be a non-empty array`)
  }
  for (const bound of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]) {
    if (schema[bound] !== undefined &&
        !(typeof schema[bound] === "number" && Number.isFinite(schema[bound])) &&
        !(typeof schema[bound] === "string" && schema[bound].trim() !== "" && Number.isFinite(Number(schema[bound])))) {
      throw new TypeError(`Scenario definition ${path}.${bound} must be a finite numeric bound`)
    }
  }
  for (const bound of ["minLength", "maxLength", "minItems", "maxItems"]) {
    if (schema[bound] !== undefined && (!Number.isInteger(schema[bound]) || schema[bound] < 0)) {
      throw new TypeError(`Scenario definition ${path}.${bound} must be a non-negative integer`)
    }
  }
}

function validateSchema(schema, path = "inputSchema") {
  if (!isRecord(schema) || schema.type !== "object" || !isRecord(schema.properties) ||
      !Array.isArray(schema.required) ||
      typeof schema.additionalProperties !== "boolean") {
    throw new TypeError(`Scenario definition ${path} must be a JSON Schema object with properties, required, and additionalProperties`)
  }
  validateSchemaNode(schema, path)
}

function matchesSchema(schema, value, path = "defaultInput") {
  const fail = (message) => { throw new TypeError(`Scenario definition ${path} ${message}`) }
  if (schema.type === "object") {
    if (!isRecord(value)) fail("must be an object matching inputSchema")
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) fail(`is missing required field "${key}"`)
    }
    for (const [key, fieldValue] of Object.entries(value)) {
      const property = schema.properties?.[key]
      if (!property) {
        if (schema.additionalProperties === false) fail(`contains unknown field "${key}"`)
        if (isRecord(schema.additionalProperties)) matchesSchema(schema.additionalProperties, fieldValue, `${path}.${key}`)
        continue
      }
      matchesSchema(property, fieldValue, `${path}.${key}`)
    }
    return
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) fail("must be an array")
    if (schema.minItems !== undefined && value.length < schema.minItems) fail(`must contain at least ${schema.minItems} items`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) fail(`must contain at most ${schema.maxItems} items`)
    if (schema.items) value.forEach((item, index) => matchesSchema(schema.items, item, `${path}[${index}]`))
    return
  }
  const valid = schema.type === "null" ? value === null :
    schema.type === "integer" ? Number.isInteger(value) :
    schema.type === "number" ? typeof value === "number" && Number.isFinite(value) :
    typeof value === schema.type
  if (!valid) fail(`must be a ${schema.type}`)
  if (schema.enum && !schema.enum.some((item) => Object.is(item, value))) fail("is not an allowed enum value")
  if (schema.type === "string" && schema.minLength !== undefined && value.length < schema.minLength) fail(`must contain at least ${schema.minLength} characters`)
  if (schema.type === "string" && schema.maxLength !== undefined && value.length > schema.maxLength) fail(`must contain at most ${schema.maxLength} characters`)
  if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail("does not match its schema pattern")
  if (schema.minimum !== undefined && value < schema.minimum) fail(`must be >= ${schema.minimum}`)
  if (schema.maximum !== undefined && value > schema.maximum) fail(`must be <= ${schema.maximum}`)
  if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) fail(`must be > ${schema.exclusiveMinimum}`)
  if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) fail(`must be < ${schema.exclusiveMaximum}`)
}

function normalizeDefinition(record) {
  const definition = cloneDeclarativeValue(record)
  definition.name ??= definition.title
  definition.given ??= definition.initialState
  definition.when ??= definition.inputEvents
  definition.then ??= definition.expectedState
  definition.mustNot ??= definition.invariants
  definition.status = definition.coverageStatus ?? definition.status
  return definition
}

function validateScenarioSteps(steps) {
  const ids = new Set()
  for (const [index, step] of steps.entries()) {
    const stepType = step?.type ?? step?.eventType
    if (!isRecord(step) || typeof stepType !== "string" || !stepType.trim()) {
      throw new TypeError(`Scenario definition ordered step ${index} requires a non-empty type/eventType`)
    }
    if (step.id !== undefined) {
      if (typeof step.id !== "string" || !IDENTIFIER_PATTERN.test(step.id) || ids.has(step.id)) {
        throw new TypeError(`Scenario definition ordered step ${index} has an invalid or duplicate id`)
      }
      ids.add(step.id)
    }
  }
}

function validateSubcases(subcases) {
  if (!Array.isArray(subcases)) throw new TypeError("Scenario definition subcases must be an array")
  const ids = new Set()
  for (const [index, subcase] of subcases.entries()) {
    if (!isRecord(subcase) || typeof subcase.id !== "string" ||
        !IDENTIFIER_PATTERN.test(subcase.id) || ids.has(subcase.id)) {
      throw new TypeError(`Scenario definition subcases[${index}] requires a unique valid id`)
    }
    ids.add(subcase.id)
    if (typeof subcase.description !== "string" || !subcase.description.trim()) {
      throw new TypeError(`Scenario definition subcases[${index}] requires a description`)
    }
  }
}

function validateScenarioDefinition(record) {
  if (typeof record.id !== "string" || !SCENARIO_ID_PATTERN.test(record.id)) {
    throw new TypeError("Scenario definition id must be a stable uppercase identifier")
  }
  if (typeof record.name !== "string" || !record.name.trim()) {
    throw new TypeError("Scenario definition requires a non-empty name")
  }
  if (typeof record.family !== "string" || !IDENTIFIER_PATTERN.test(record.family)) {
    throw new TypeError("Scenario definition requires a valid family identifier")
  }
  if (!PRIORITIES.has(record.priority)) {
    throw new TypeError("Scenario definition priority must be P0, P1, P2, or P3")
  }
  assertStringArray(record.authority, "authority", { nonEmpty: true })
  if (typeof record.layer !== "string" || !/^[A-Z][A-Z0-9_-]*$/.test(record.layer)) {
    throw new TypeError("Scenario definition requires a valid layer")
  }
  assertStringArray(record.configFields, "configFields", { identifiers: true })
  if (!isRecord(record.covers) || Object.keys(record.covers).length === 0) {
    throw new TypeError("Scenario definition covers must be a non-empty coverage object")
  }
  for (const [key, values] of Object.entries(record.covers)) {
    assertStringArray(values, `covers.${key}`, { identifiers: true })
  }
  if (!isRecord(record.given)) throw new TypeError("Scenario definition requires a Given object")
  if (!Array.isArray(record.when) || record.when.length === 0) {
    throw new TypeError("Scenario definition requires a non-empty When array")
  }
  if (!isRecord(record.then)) throw new TypeError("Scenario definition requires a Then object")
  assertStringArray(record.mustNot, "mustNot")
  validateScenarioSteps(record.when)
  validateSubcases(record.subcases)
  assertStringArray(record.implementation, "implementation")
  if (record.test !== null && (!isRecord(record.test) ||
      typeof record.test.file !== "string" || !record.test.file.trim() ||
      typeof record.test.title !== "string" || !record.test.title.trim())) {
    throw new TypeError("Scenario definition test must be null or contain non-empty file and title")
  }
  if (!STATUSES.has(record.status)) throw new TypeError("Scenario definition status is invalid")
  if (record.evidence !== null && !isRecord(record.evidence)) {
    throw new TypeError("Scenario definition evidence must be null or a plain object")
  }
  if (record.execution !== undefined &&
      (!isRecord(record.execution) || typeof record.execution.executorId !== "string" ||
       !EXECUTOR_ID_PATTERN.test(record.execution.executorId) ||
       Object.keys(record.execution).some((key) => key !== "executorId"))) {
    throw new TypeError("Scenario definition execution must contain only a valid executorId")
  }
  if (record.executable === true &&
      (!record.execution || record.status === "BLOCKED" ||
       (record.readinessReasons !== undefined &&
        (!Array.isArray(record.readinessReasons) || record.readinessReasons.length > 0)))) {
    throw new TypeError("Executable scenario requires a resolved executor and non-blocked readiness")
  }
  if (record.executable === false) {
    assertStringArray(record.readinessReasons, "readinessReasons", { nonEmpty: true })
  }
  if (record.readinessReasons !== undefined) {
    assertStringArray(record.readinessReasons, "readinessReasons")
  }
  if (record.inputSchema !== undefined) {
    validateSchema(record.inputSchema)
    if (record.defaultInput !== undefined) matchesSchema(record.inputSchema, record.defaultInput)
  } else if (record.defaultInput !== undefined) {
    throw new TypeError("Scenario definition defaultInput requires inputSchema")
  }
}

export function defineScenario(record) {
  if (!isRecord(record)) throw new TypeError("Scenario definition must be a plain object")
  assertDeclarativeValue({ value: record, path: "root" })
  const definition = normalizeDefinition(record)
  validateScenarioDefinition(definition)
  return deepFreeze(definition)
}
