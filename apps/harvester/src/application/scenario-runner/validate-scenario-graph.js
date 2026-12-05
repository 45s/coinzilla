const GRAPH_NODE_KINDS = new Set(["STATE", "CHECKPOINT", "EVENT", "TERMINAL"])
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9._:-]*$/
const GRAPH_KEYS = ["startNodeId", "maxTransitions", "nodes", "transitions"]
const NODE_KEYS = ["id", "kind", "label", "expectedState", "assertions"]
const TRANSITION_KEYS = ["id", "from", "to", "eventType", "guard"]

function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function assertAllowedKeys({ value, allowedKeys, path }) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      throw new TypeError(`Scenario graph ${path} contains unsupported property "${key}"`)
    }
  }
}

function assertIdentifier({ value, path }) {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    throw new TypeError(`Scenario graph ${path} must be a valid identifier`)
  }
}

function validateNode({ node, index, nodesById }) {
  if (!isPlainRecord(node)) {
    throw new TypeError(`Scenario graph nodes[${index}] must be a plain object`)
  }
  assertAllowedKeys({
    value: node,
    allowedKeys: NODE_KEYS,
    path: `nodes[${index}]`,
  })
  assertIdentifier({
    value: node.id,
    path: `nodes[${index}].id`,
  })
  if (nodesById.has(node.id)) {
    throw new TypeError(`Scenario graph contains duplicate node "${node.id}"`)
  }
  if (!GRAPH_NODE_KINDS.has(node.kind)) {
    throw new TypeError(`Scenario graph node "${node.id}" has an invalid kind`)
  }
  if (node.label !== undefined && (typeof node.label !== "string" || !node.label.trim())) {
    throw new TypeError(`Scenario graph node "${node.id}" label must be non-empty`)
  }
  if (node.expectedState !== undefined && !isPlainRecord(node.expectedState)) {
    throw new TypeError(`Scenario graph node "${node.id}" expectedState must be a plain object`)
  }
  if (node.assertions !== undefined &&
      (!Array.isArray(node.assertions) || node.assertions.some((assertion) => !isPlainRecord(assertion)))) {
    throw new TypeError(`Scenario graph node "${node.id}" assertions must be an array of plain objects`)
  }
  nodesById.set(node.id, node)
}

function createAdjacency({ nodes }) {
  return new Map(nodes.map(({ id }) => [id, []]))
}

function validateTransition({ transition, index, nodesById, transitionIds, outgoing, incoming }) {
  if (!isPlainRecord(transition)) {
    throw new TypeError(`Scenario graph transitions[${index}] must be a plain object`)
  }
  assertAllowedKeys({
    value: transition,
    allowedKeys: TRANSITION_KEYS,
    path: `transitions[${index}]`,
  })
  assertIdentifier({
    value: transition.id,
    path: `transitions[${index}].id`,
  })
  if (transitionIds.has(transition.id)) {
    throw new TypeError(`Scenario graph contains duplicate transition "${transition.id}"`)
  }
  transitionIds.add(transition.id)
  if (!nodesById.has(transition.from)) {
    throw new TypeError(`Scenario graph transition "${transition.id}" references unknown source node "${transition.from}"`)
  }
  if (!nodesById.has(transition.to)) {
    throw new TypeError(`Scenario graph transition "${transition.id}" references unknown target node "${transition.to}"`)
  }
  if (typeof transition.eventType !== "string" || !transition.eventType.trim()) {
    throw new TypeError(`Scenario graph transition "${transition.id}" requires an eventType`)
  }
  if (transition.guard !== undefined) {
    if (!isPlainRecord(transition.guard)) {
      throw new TypeError(`Scenario graph transition "${transition.id}" guard must be a plain declarative object`)
    }
    if (transition.guard.strategyId !== undefined &&
        (typeof transition.guard.strategyId !== "string" || !transition.guard.strategyId.trim())) {
      throw new TypeError(`Scenario graph transition "${transition.id}" strategyId guard must be non-empty`)
    }
  }
  outgoing.get(transition.from).push(transition)
  incoming.get(transition.to).push(transition)
}

function collectReachable({ startNodeId, adjacency }) {
  const reachable = new Set([startNodeId])
  const pending = [startNodeId]
  while (pending.length > 0) {
    const nodeId = pending.shift()
    for (const transition of adjacency.get(nodeId) ?? []) {
      const nextNodeId = transition.to
      if (!reachable.has(nextNodeId)) {
        reachable.add(nextNodeId)
        pending.push(nextNodeId)
      }
    }
  }
  return reachable
}

function validateStartNode({ startNodeId, nodesById }) {
  if (!nodesById.has(startNodeId)) {
    throw new TypeError(`Scenario graph start node "${startNodeId}" does not exist`)
  }
}

function validateTerminalSemantics({ nodesById, outgoing, incoming }) {
  const terminalIds = [...nodesById.values()]
    .filter((node) => node.kind === "TERMINAL")
    .map((node) => node.id)
  if (terminalIds.length === 0) {
    throw new TypeError("Scenario graph requires at least one explicit terminal node")
  }
  for (const terminalId of terminalIds) {
    if (outgoing.get(terminalId).length > 0) {
      throw new TypeError(`Scenario graph terminal node "${terminalId}" cannot have outgoing transitions`)
    }
  }
  const canReachTerminal = new Set()
  const pending = [...terminalIds]
  for (const terminalId of terminalIds) {
    canReachTerminal.add(terminalId)
  }
  while (pending.length > 0) {
    const nodeId = pending.shift()
    for (const transition of incoming.get(nodeId) ?? []) {
      if (!canReachTerminal.has(transition.from)) {
        canReachTerminal.add(transition.from)
        pending.push(transition.from)
      }
    }
  }
  for (const nodeId of nodesById.keys()) {
    if (!canReachTerminal.has(nodeId)) {
      throw new TypeError(`Scenario graph node "${nodeId}" cannot reach a terminal node`)
    }
  }
}

function validateReachability({ startNodeId, nodesById, outgoing }) {
  const reachable = collectReachable({
    startNodeId,
    adjacency: outgoing,
  })
  for (const nodeId of nodesById.keys()) {
    if (!reachable.has(nodeId)) {
      throw new TypeError(`Scenario graph contains unreachable node "${nodeId}"`)
    }
  }
}

function validateGraphShape({ graph }) {
  if (!isPlainRecord(graph)) {
    throw new TypeError("Scenario graph must be a plain object")
  }
  assertAllowedKeys({
    value: graph,
    allowedKeys: GRAPH_KEYS,
    path: "root",
  })
  if (!Number.isSafeInteger(graph.maxTransitions) || graph.maxTransitions <= 0) {
    throw new TypeError("Scenario graph requires a positive bounded transition limit")
  }
  if (!Array.isArray(graph.nodes) || graph.nodes.length === 0) {
    throw new TypeError("Scenario graph requires a non-empty nodes array")
  }
  if (!Array.isArray(graph.transitions) || graph.transitions.length === 0) {
    throw new TypeError("Scenario graph requires a non-empty transitions array")
  }
  assertIdentifier({
    value: graph.startNodeId,
    path: "startNodeId",
  })
}

/**
 * Validate the immutable directed-graph contract before scenario execution.
 * @param {{ graph: object }} options - Canonical graph definition.
 * @returns {true} True when every node and transition is structurally valid.
 */
export function validateScenarioGraph({ graph } = {}) {
  validateGraphShape({ graph })
  const nodesById = new Map()
  for (const [index, node] of graph.nodes.entries()) {
    validateNode({
      node,
      index,
      nodesById,
    })
  }
  const outgoing = createAdjacency({
    nodes: graph.nodes,
  })
  const incoming = createAdjacency({
    nodes: graph.nodes,
  })
  const transitionIds = new Set()
  for (const [index, transition] of graph.transitions.entries()) {
    validateTransition({
      transition,
      index,
      nodesById,
      transitionIds,
      outgoing,
      incoming,
    })
  }
  validateStartNode({
    startNodeId: graph.startNodeId,
    nodesById,
  })
  validateReachability({
    startNodeId: graph.startNodeId,
    nodesById,
    outgoing,
  })
  validateTerminalSemantics({
    nodesById,
    outgoing,
    incoming,
  })
  return true
}

const MAX_USER_GRAPH_NODES = 100
const MAX_USER_GRAPH_TRANSITIONS = 250
const MAX_USER_GRAPH_PATH_LENGTH = 100
const ORDER_STATUSES = new Set([
  "OPEN",
  "PARTIALLY_FILLED",
  "FILLED",
  "CANCELED",
  "EXPIRED",
  "REJECTED",
  "NOT_SUBMITTED",
])

function areEqualJsonArrays({ left, right }) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    if (!areEqualJsonValues({
      left: left[index],
      right: right[index],
    })) {
      return false
    }
  }
  return true
}

function areEqualJsonRecords({ left, right }) {
  if (!isPlainRecord(left) || !isPlainRecord(right)) {
    return false
  }
  const leftKeys = Object.keys(left).sort()
  const rightKeys = Object.keys(right).sort()
  if (leftKeys.length !== rightKeys.length) {
    return false
  }
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]
    if (key !== rightKeys[index] || !areEqualJsonValues({
      left: left[key],
      right: right[key],
    })) {
      return false
    }
  }
  return true
}

function areEqualJsonValues({ left, right }) {
  if (Object.is(left, right)) {
    return true
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return areEqualJsonArrays({
      left,
      right,
    })
  }
  if (isPlainRecord(left) || isPlainRecord(right)) {
    return areEqualJsonRecords({
      left,
      right,
    })
  }
  return false
}

function collectSupportedExpectedStateKeys({ scenario }) {
  const keys = new Set(Object.keys(scenario.then ?? {}))
  for (const node of scenario.graph.nodes) {
    if (node.kind === "TERMINAL" && isPlainRecord(node.expectedState)) {
      for (const key of Object.keys(node.expectedState)) {
        keys.add(key)
      }
    }
  }
  return keys
}

function validateUserInputEqualsGuard({
      guard,
      scenario,
      transitionId,
    }) {
  const property = scenario.inputSchema?.properties?.[guard.key]
  if (typeof guard.key !== "string" || !property ||
      !["string", "number", "boolean"].includes(property.type)) {
    throw new TypeError(`Scenario graph transition "${transitionId}" has an unsupported input-equals guard key`)
  }
  const valueType = guard.value === null ? "null" : typeof guard.value
  if (valueType !== property.type ||
      (Array.isArray(property.enum) && !property.enum.some((value) => Object.is(value, guard.value)))) {
    throw new TypeError(`Scenario graph transition "${transitionId}" input-equals guard value does not match the input schema`)
  }
}

function validateUserOrderStatusGuard({
      guard,
      scenario,
      transitionId,
    }) {
  if (!["BUY", "SELL"].includes(guard.side) || !ORDER_STATUSES.has(guard.status)) {
    throw new TypeError(`Scenario graph transition "${transitionId}" has an invalid order-status guard`)
  }
  if (guard.strategyId === undefined) {
    return
  }
  const supportedStrategies = new Set(scenario.given?.concurrentStrategies ?? [])
  if (typeof guard.strategyId !== "string" || !supportedStrategies.has(guard.strategyId)) {
    throw new TypeError(`Scenario graph transition "${transitionId}" references an unsupported strategy owner`)
  }
}

function validateUserGraphGuard({ guard, scenario, transitionId }) {
  if (guard === undefined) {
    return
  }
  if (guard.type === "input-equals") {
    validateUserInputEqualsGuard({
      guard,
      scenario,
      transitionId,
    })
    return
  }
  if (guard.type === "order-status") {
    validateUserOrderStatusGuard({
      guard,
      scenario,
      transitionId,
    })
    return
  }
  throw new TypeError(`Scenario graph transition "${transitionId}" uses unsupported guard type "${String(guard.type)}"`)
}

/**
 * Validate a reusable user-authored graph against its canonical scenario executor.
 * Event types, business-state fields and input guard keys remain bounded by the
 * canonical production scenario; graph topology and labels may be customized.
 */
function validateUserGraphNodeAssertions({ node, scenario }) {
  const matchesCanonicalAssertions = scenario.graph.nodes.some((canonicalNode) =>
    Array.isArray(canonicalNode.assertions) &&
    areEqualJsonValues({
      left: node.assertions,
      right: canonicalNode.assertions,
    }))
  if (!matchesCanonicalAssertions) {
    throw new TypeError(`Scenario graph node "${node.id}" assertions must match a canonical production assertion set`)
  }
}

function validateUserGraphNodeExpectedState({
  node,
  scenario,
  supportedExpectedStateKeys,
}) {
  if (node.expectedState === undefined) {
    return
  }
  for (const key of Object.keys(node.expectedState)) {
    if (!supportedExpectedStateKeys.has(key)) {
      throw new TypeError(`Scenario graph node "${node.id}" asserts unsupported business-state field "${key}"`)
    }
  }
  const matchesCanonicalExpectedState = scenario.graph.nodes.some((canonicalNode) =>
    isPlainRecord(canonicalNode.expectedState) &&
    areEqualJsonValues({
      left: node.expectedState,
      right: canonicalNode.expectedState,
    }))
  if (!matchesCanonicalExpectedState) {
    throw new TypeError(`Scenario graph node "${node.id}" expectedState must match a canonical production business-state oracle`)
  }
}

function validateCanonicalGraphOracles({ graph, scenario }) {
  for (const canonicalNode of scenario.graph.nodes) {
    if (canonicalNode.expectedState !== undefined &&
        !graph.nodes.some((node) =>
          areEqualJsonValues({
            left: node.expectedState,
            right: canonicalNode.expectedState,
          }))) {
      throw new TypeError(`Reusable scenario graph must preserve canonical expectedState oracle from node "${canonicalNode.id}"`)
    }
    if (canonicalNode.assertions !== undefined &&
        !graph.nodes.some((node) =>
          areEqualJsonValues({
            left: node.assertions,
            right: canonicalNode.assertions,
          }))) {
      throw new TypeError(`Reusable scenario graph must preserve canonical assertions from node "${canonicalNode.id}"`)
    }
  }
}

export function validateScenarioGraphForScenario({ graph, scenario } = {}) {
  validateScenarioGraph({ graph })
  if (!isPlainRecord(scenario) || !isPlainRecord(scenario.graph)) {
    throw new TypeError("Reusable scenario graphs require a canonical scenario with a graph")
  }
  if (graph.nodes.length > MAX_USER_GRAPH_NODES ||
      graph.transitions.length > MAX_USER_GRAPH_TRANSITIONS ||
      graph.maxTransitions > MAX_USER_GRAPH_PATH_LENGTH) {
    throw new RangeError("Reusable scenario graph exceeds the per-graph node, transition or path bound")
  }
  const supportedEventTypes = new Set(
    scenario.graph.transitions.map((transition) => transition.eventType),
  )
  const supportedExpectedStateKeys = collectSupportedExpectedStateKeys({ scenario })
  for (const transition of graph.transitions) {
    if (!supportedEventTypes.has(transition.eventType)) {
      throw new TypeError(`Scenario graph transition "${transition.id}" uses unsupported event type "${transition.eventType}"`)
    }
    validateUserGraphGuard({
      guard: transition.guard,
      scenario,
      transitionId: transition.id,
    })
  }
  for (const node of graph.nodes) {
    if (node.assertions !== undefined) {
      validateUserGraphNodeAssertions({
        node,
        scenario,
      })
    }
    validateUserGraphNodeExpectedState({
      node,
      scenario,
      supportedExpectedStateKeys,
    })
  }
  validateCanonicalGraphOracles({
    graph,
    scenario,
  })
  return true
}
