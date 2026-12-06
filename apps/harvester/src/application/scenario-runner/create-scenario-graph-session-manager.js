import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { validateScenarioInput } from "./validate-scenario-input.js"
import { getAvailableScenarioGraphTransitionIds } from "./evaluate-scenario-graph-guard.js"
import { validateScenarioGraph, validateScenarioGraphForScenario } from "./validate-scenario-graph.js"

const TERMINAL_RUN_STATUSES = new Set(["Completed", "Failed", "Cancelled", "Timed out", "Blocked"])
const TERMINAL_GRAPH_STATUSES = new Set(["COMPLETED", "FAILED", "BLOCKED", "CANCELLED", "INTERRUPTED", "LIMIT_REACHED", "STALE"])
const MAX_PERSISTED_SESSIONS = 100

function createManagerError({ message,
   status = 400,
   code = "SCENARIO_GRAPH_SESSION_INVALID" } = {}) {
  return Object.assign(new Error(message), { status,
     code })
}

function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function clone(value) {
  return structuredClone(value)
}

function isReplaySequence(value) {
  return Array.isArray(value) && value.every((step) =>
    isPlainRecord(step) &&
    typeof step.transitionId === "string" &&
    isPlainRecord(step.event) &&
    typeof step.event.type === "string")
}

function isGraphRecord(graphRecord) {
  if (!isPlainRecord(graphRecord) ||
      typeof graphRecord.graphId !== "string" ||
      typeof graphRecord.strategyId !== "string" ||
      typeof graphRecord.scenarioId !== "string" ||
      typeof graphRecord.name !== "string" ||
      !graphRecord.name.trim() ||
      !isPlainRecord(graphRecord.graph) ||
      typeof graphRecord.updatedAt !== "string") {
    return false
  }
  try {
    validateScenarioGraph({ graph: graphRecord.graph })
    return true
  } catch {
    return false
  }
}

function isProfileRecord(profile) {
  return isPlainRecord(profile) &&
    typeof profile.profileId === "string" &&
    typeof profile.name === "string" &&
    typeof profile.strategyId === "string" &&
    typeof profile.scenarioId === "string" &&
    (profile.graphId === undefined || profile.graphId === null || typeof profile.graphId === "string") &&
    isPlainRecord(profile.input) &&
    (profile.replaySequence === undefined || isReplaySequence(profile.replaySequence)) &&
    (profile.currentNodeId === undefined || typeof profile.currentNodeId === "string") &&
    typeof profile.updatedAt === "string"
}

function hasValidSessionRunMetadata(session) {
  return (session.latestRunId === null || typeof session.latestRunId === "string") &&
    (session.latestRunStatus === null || typeof session.latestRunStatus === "string")
}

function hasValidSessionLifecycle(session) {
  return typeof session.status === "string" &&
    Array.isArray(session.diagnostics) &&
    typeof session.createdAt === "string" &&
    typeof session.updatedAt === "string"
}

function hasValidAvailableTransitionIds(session) {
  return session.availableTransitionIds === undefined ||
    (Array.isArray(session.availableTransitionIds) &&
      session.availableTransitionIds.every((transitionId) => typeof transitionId === "string"))
}

function hasValidSessionIdentity(session) {
  return typeof session.sessionId === "string" &&
    typeof session.strategyId === "string" &&
    typeof session.scenarioId === "string"
}

function hasValidSessionGraph(session) {
  return isPlainRecord(session.graph) &&
    validateSessionGraphShape(session.graph) &&
    (session.graphId === undefined || session.graphId === null || typeof session.graphId === "string") &&
    (session.graphUpdatedAt === undefined || session.graphUpdatedAt === null || typeof session.graphUpdatedAt === "string")
}

function isSessionRecord(session) {
  return isPlainRecord(session) &&
    hasValidSessionIdentity(session) &&
    isPlainRecord(session.input) &&
    hasValidSessionGraph(session) &&
    isReplaySequence(session.replaySequence) &&
    typeof session.currentNodeId === "string" &&
    hasValidSessionRunMetadata(session) &&
    hasValidSessionLifecycle(session) &&
    hasValidAvailableTransitionIds(session)
}

function validateSessionGraphShape(graph) {
  try {
    validateScenarioGraph({ graph })
    return true
  } catch {
    return false
  }
}

function hasUniqueIdentities({ records,
   identityKey }) {
  const identities = records.map((record) => record[identityKey])
  return new Set(identities).size === identities.length
}

function normalizeWorkspaceState(value) {
  const graphs = value?.graphs ?? []
  if (!isPlainRecord(value) ||
      !Array.isArray(graphs) ||
      !Array.isArray(value.profiles) ||
      !Array.isArray(value.sessions) ||
      !graphs.every(isGraphRecord) ||
      !value.profiles.every(isProfileRecord) ||
      !value.sessions.every(isSessionRecord) ||
      !hasUniqueIdentities({ records: graphs,
         identityKey: "graphId" }) ||
      !hasUniqueIdentities({ records: value.profiles,
         identityKey: "profileId" }) ||
      !hasUniqueIdentities({ records: value.sessions,
         identityKey: "sessionId" })) {
    throw new Error("Scenario workspace persistence contains an invalid state document.")
  }
  const sessions = clone(value.sessions).map((session) => ({
    ...session,
    availableTransitionIds: session.availableTransitionIds ??
      getAvailableScenarioGraphTransitionIds({
        graph: session.graph,
        currentNodeId: session.currentNodeId,
        input: session.input,
      }),
  }))
  return {
    graphs: clone(graphs),
    profiles: clone(value.profiles),
    sessions,
  }
}

function createWorkspaceCoordinator({ store }) {
  let operationQueue = Promise.resolve()
  const serialize = ({ action }) => {
    const next = operationQueue.then(action, action)
    operationQueue = next.then(() => undefined, () => undefined)
    return next
  }
  async function read() {
    return normalizeWorkspaceState(await store.read())
  }
  async function write({ state }) {
    await store.write(normalizeWorkspaceState(state))
  }
  async function close() {
    await operationQueue
  }
  return Object.freeze({ serialize,
     read,
     write,
     close })
}

function resolveScenario({ catalog,
   strategyId,
   scenarioId }) {
  const registration = catalog.find((item) => item.strategyId === strategyId)
  if (!registration) {
    throw createManagerError({
      message: `Scenario registration "${strategyId}" is not registered.`,
      status: 404,
      code: "SCENARIO_REGISTRATION_NOT_FOUND",
    })
  }
  const scenario = registration.scenarios.find((item) => item.id === scenarioId)
  if (!scenario) {
    throw createManagerError({
      message: `Scenario "${scenarioId}" is not registered.`,
      status: 404,
      code: "SCENARIO_NOT_FOUND",
    })
  }
  if (scenario.executable !== true) {
    throw createManagerError({
      message: scenario.readinessReasons?.join("; ") || "The selected scenario is not executable.",
      status: 409,
      code: "SCENARIO_NOT_EXECUTABLE",
    })
  }
  if (!scenario.graph) {
    throw createManagerError({
      message: "The selected scenario does not publish a canonical execution graph.",
      status: 409,
      code: "SCENARIO_GRAPH_NOT_AVAILABLE",
    })
  }
  return scenario
}

function validateInput({ scenario,
   input }) {
  const result = validateScenarioInput({
    schema: scenario.inputSchema,
    input,
  })
  if (result.valid !== true) {
    throw createManagerError({
      message: result.errors.join("; "),
      code: "SCENARIO_GRAPH_SESSION_INPUT_INVALID",
    })
  }
}

function validateGraphForScenario({
      graph,
      scenario,
    }) {
  try {
    validateScenarioGraphForScenario({
      graph,
      scenario,
    })
  } catch (error) {
    throw createManagerError({
      message: error.message,
      status: 400,
      code: "SCENARIO_GRAPH_DEFINITION_INVALID",
    })
  }
}

function resolveGraphDefinition({
  state,
  strategyId,
  scenarioId,
  scenario,
  graphId,
}) {
  if (graphId === undefined || graphId === null) {
    return {
      graphId: null,
      graphUpdatedAt: null,
      graph: scenario.graph,
    }
  }
  const graphRecord = state.graphs.find((item) => item.graphId === graphId)
  if (!graphRecord) {
    throw createManagerError({
      message: "Reusable scenario graph does not exist.",
      status: 404,
      code: "SCENARIO_GRAPH_NOT_FOUND",
    })
  }
  if (graphRecord.strategyId !== strategyId || graphRecord.scenarioId !== scenarioId) {
    throw createManagerError({
      message: "Reusable scenario graph belongs to a different canonical scenario.",
      status: 409,
      code: "SCENARIO_GRAPH_EXECUTOR_MISMATCH",
    })
  }
  validateGraphForScenario({
    graph: graphRecord.graph,
    scenario,
  })
  return {
    graphId: graphRecord.graphId,
    graphUpdatedAt: graphRecord.updatedAt,
    graph: graphRecord.graph,
  }
}

function createGraphListOperation({ coordinator }) {
  return async function listGraphs({ strategyId, scenarioId } = {}) {
    const state = await coordinator.read()
    return Object.freeze(state.graphs
      .filter((item) => strategyId === undefined || item.strategyId === strategyId)
      .filter((item) => scenarioId === undefined || item.scenarioId === scenarioId)
      .sort((...records) => {
        const [left, right] = records
        return right.updatedAt.localeCompare(left.updatedAt)
      })
      .map((item) => Object.freeze(clone(item))))
  }
}

function createGraphGetOperation({ coordinator }) {
  return async function getGraph({ graphId } = {}) {
    const state = await coordinator.read()
    const graphRecord = state.graphs.find((item) => item.graphId === graphId)
    if (!graphRecord) {
      throw createManagerError({
        message: "Reusable scenario graph does not exist.",
        status: 404,
        code: "SCENARIO_GRAPH_NOT_FOUND",
      })
    }
    return Object.freeze(clone(graphRecord))
  }
}

function validateReusableGraphName({ name }) {
  if (typeof name !== "string" || !name.trim() || name.length > 120) {
    throw createManagerError({
      message: "Reusable scenario graph requires a name of 1 to 120 characters.",
    })
  }
}

function createGraphSaveOperation({ catalog, coordinator, now, createId }) {
  return async function saveGraph({ graphId, name, strategyId, scenarioId, graph } = {}) {
    validateReusableGraphName({ name })
    const scenario = resolveScenario({
      catalog,
      strategyId,
      scenarioId,
    })
    validateGraphForScenario({
      graph,
      scenario,
    })
    const timestamp = now()
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        const index = graphId === undefined
          ? -1
          : state.graphs.findIndex((item) => item.graphId === graphId)
        if (graphId !== undefined && index < 0) {
          throw createManagerError({
            message: "Reusable scenario graph does not exist.",
            status: 404,
            code: "SCENARIO_GRAPH_NOT_FOUND",
          })
        }
        if (index >= 0) {
          const existingGraph = state.graphs[index]
          if (existingGraph.strategyId !== strategyId || existingGraph.scenarioId !== scenarioId) {
            throw createManagerError({
              message: "Reusable scenario graph does not exist for the requested strategy and scenario.",
              status: 404,
              code: "SCENARIO_GRAPH_NOT_FOUND",
            })
          }
        }
        const nextGraphId = graphId ?? `graph-${createId()}`
        if (index < 0 && state.graphs.some((item) => item.graphId === nextGraphId)) {
          throw createManagerError({
            message: "Reusable scenario graph identity already exists.",
            status: 409,
            code: "SCENARIO_GRAPH_ID_CONFLICT",
          })
        }
        const record = {
          graphId: nextGraphId,
          name: name.trim(),
          strategyId,
          scenarioId,
          graph: clone(graph),
          updatedAt: timestamp,
        }
        if (index < 0) {
          state.graphs.unshift(record)
        } else {
          state.graphs[index] = record
        }
        await coordinator.write({ state })
        return Object.freeze(clone(record))
      },
    })
  }
}

function createGraphDeleteOperation({ coordinator }) {
  return async function deleteGraph({ graphId } = {}) {
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        const index = state.graphs.findIndex((item) => item.graphId === graphId)
        if (index < 0) {
          throw createManagerError({
            message: "Reusable scenario graph does not exist.",
            status: 404,
            code: "SCENARIO_GRAPH_NOT_FOUND",
          })
        }
        if (state.profiles.some((profile) => profile.graphId === graphId) ||
            state.sessions.some((session) => session.graphId === graphId)) {
          throw createManagerError({
            message: "Delete profiles and graph sessions that reference this graph before deleting it.",
            status: 409,
            code: "SCENARIO_GRAPH_IN_USE",
          })
        }
        state.graphs.splice(index, 1)
        await coordinator.write({ state })
        return true
      },
    })
  }
}

function createGraphOperations({ catalog, coordinator, now, createId }) {
  return Object.freeze({
    listGraphs: createGraphListOperation({ coordinator }),
    getGraph: createGraphGetOperation({ coordinator }),
    saveGraph: createGraphSaveOperation({
      catalog,
      coordinator,
      now,
      createId,
    }),
    deleteGraph: createGraphDeleteOperation({ coordinator }),
  })
}

function normalizeReplaySequence({ graph,
   replaySequence = [] }) {
  if (!Array.isArray(replaySequence) || replaySequence.length > graph.maxTransitions) {
    throw createManagerError({
      message: "Graph replay sequence exceeds the canonical transition bound.",
    })
  }
  let currentNodeId = graph.startNodeId
  const normalized = []
  for (const [index, step] of replaySequence.entries()) {
    if (!isPlainRecord(step) || typeof step.transitionId !== "string" ||
        !isPlainRecord(step.event) || typeof step.event.type !== "string") {
      throw createManagerError({
        message: `Graph replay step ${index} is invalid.`,
      })
    }
    const transition = graph.transitions.find((item) =>
      item.id === step.transitionId && item.from === currentNodeId)
    if (!transition) {
      throw createManagerError({
        message: `Graph replay transition "${step.transitionId}" is not available from current node "${currentNodeId}".`,
      })
    }
    if (step.event.type !== transition.eventType) {
      throw createManagerError({
        message: `Graph replay event type must be ${transition.eventType}.`,
      })
    }
    currentNodeId = transition.to
    normalized.push({
      transitionId: transition.id,
      event: clone(step.event),
    })
  }
  return {
    replaySequence: normalized,
    currentNodeId,
  }
}

function createSessionSnapshot(session) {
  return Object.freeze(clone(session))
}

function updateSessionFromRun({ session,
   run,
   now }) {
  const next = clone(session)
  next.latestRunId = run.runId
  next.latestRunStatus = run.status
  next.updatedAt = now()
  if (run.status !== "Completed" || !isPlainRecord(run.output)) {
    if (run.status === "Cancelled") {
      next.status = "CANCELLED"
    } else if (run.status === "Blocked") {
      next.status = "BLOCKED"
    } else {
      next.status = "FAILED"
    }
    next.diagnostics = Array.isArray(run.diagnostics) ? clone(run.diagnostics) : []
    next.availableTransitionIds = []
    return next
  }
  const { output } = run
  const history = Array.isArray(output.history) ? output.history : []
  const normalized = normalizeReplaySequence({
    graph: session.graph,
    replaySequence: history.map((step) => ({
      transitionId: step.transitionId,
      event: step.event,
    })),
  })
  next.replaySequence = normalized.replaySequence
  next.currentNodeId = typeof output.currentNodeId === "string"
    ? output.currentNodeId
    : normalized.currentNodeId
  next.status = typeof output.status === "string" ? output.status : "PAUSED"
  next.diagnostics = Array.isArray(output.diagnostics) ? clone(output.diagnostics) : []
  next.availableTransitionIds = TERMINAL_GRAPH_STATUSES.has(next.status)
    ? []
    : getAvailableScenarioGraphTransitionIds({
      graph: session.graph,
      currentNodeId: next.currentNodeId,
      input: session.input,
      businessState: output.businessState,
    })
  return next
}

function createProfileListOperation({ coordinator }) {
  return async function listProfiles() {
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        return Object.freeze(state.profiles.map((profile) => Object.freeze(clone(profile))))
      },
    })
  }
}

function createProfileGetOperation({ coordinator }) {
  return async function getProfile({ profileId } = {}) {
    const state = await coordinator.read()
    const profile = state.profiles.find((item) => item.profileId === profileId)
    if (!profile) {
      throw createManagerError({
        message: "Saved graph profile does not exist.",
        status: 404,
        code: "SCENARIO_PROFILE_NOT_FOUND",
      })
    }
    return Object.freeze(clone(profile))
  }
}

async function persistSavedProfile({ coordinator, now, profileId, name, strategyId, scenarioId, graphId, scenario, input, replaySequence }) {
  return coordinator.serialize({
    action: async () => {
      const state = await coordinator.read()
      const existingProfile = state.profiles.find((item) => item.profileId === profileId)
      if (existingProfile &&
          (existingProfile.strategyId !== strategyId || existingProfile.scenarioId !== scenarioId)) {
        throw createManagerError({
          message: "Saved graph profile does not exist for the requested strategy and scenario.",
          status: 404,
          code: "SCENARIO_PROFILE_NOT_FOUND",
        })
      }
      const selectedGraph = resolveGraphDefinition({
        state,
        strategyId,
        scenarioId,
        scenario,
        graphId,
      })
      const normalized = replaySequence === undefined
        ? undefined
        : normalizeReplaySequence({
          graph: selectedGraph.graph,
          replaySequence,
        })
      const profile = {
        profileId,
        name: name.trim(),
        strategyId,
        scenarioId,
        graphId: selectedGraph.graphId,
        input: clone(input),
        ...(normalized === undefined ? {} : {
          replaySequence: normalized.replaySequence,
          currentNodeId: normalized.currentNodeId,
        }),
        updatedAt: now(),
      }
      state.profiles = state.profiles.filter((item) => item.profileId !== profileId)
      state.profiles.unshift(profile)
      if (state.profiles.length > 100) {
        throw createManagerError({
          message: "The saved graph profile limit of 100 has been reached.",
          status: 409,
          code: "SCENARIO_PROFILE_LIMIT_REACHED",
        })
      }
      await coordinator.write({ state })
      return Object.freeze(clone(profile))
    },
  })
}

function createProfileSaveOperation({ catalog, coordinator, now, createId }) {
  return async function saveProfile({
    profileId = createId(),
    name,
    strategyId,
    scenarioId,
    graphId,
    input,
    replaySequence,
  } = {}) {
    if (typeof profileId !== "string" || !profileId.trim() || profileId.length > 256 ||
        typeof name !== "string" || !name.trim() || name.length > 120) {
      throw createManagerError({
        message: "Saved graph profile requires a valid identity and name.",
      })
    }
    const scenario = resolveScenario({
      catalog,
      strategyId,
      scenarioId,
    })
    validateInput({
      scenario,
      input,
    })
    return persistSavedProfile({
      coordinator,
      now,
      profileId,
      name,
      strategyId,
      scenarioId,
      graphId,
      scenario,
      input,
      replaySequence,
    })
  }
}

function createProfileDeleteOperation({ coordinator }) {
  return async function deleteProfile({ profileId } = {}) {
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        const { profiles } = state
        const before = profiles.length
        state.profiles = profiles.filter((item) => item.profileId !== profileId)
        if (state.profiles.length === before) {
          throw createManagerError({
            message: "Saved graph profile does not exist.",
            status: 404,
            code: "SCENARIO_PROFILE_NOT_FOUND",
          })
        }
        await coordinator.write({ state })
        return true
      },
    })
  }
}

function createProfileOperations({ catalog,
   coordinator,
   now,
   createId }) {
  return Object.freeze({
    listProfiles: createProfileListOperation({ coordinator }),
    getProfile: createProfileGetOperation({ coordinator }),
    saveProfile: createProfileSaveOperation({ catalog,
       coordinator,
       now,
       createId }),
    deleteProfile: createProfileDeleteOperation({ coordinator }),
  })
}

function createSessionRecord({ sessionId, strategyId, scenarioId, selectedGraph, input, now }) {
  const initialNodeId = selectedGraph.graph.startNodeId
  return {
    sessionId,
    strategyId,
    scenarioId,
    graphId: selectedGraph.graphId,
    graphUpdatedAt: selectedGraph.graphUpdatedAt,
    input: clone(input),
    graph: clone(selectedGraph.graph),
    replaySequence: [],
    currentNodeId: initialNodeId,
    availableTransitionIds: getAvailableScenarioGraphTransitionIds({
      graph: selectedGraph.graph,
      currentNodeId: initialNodeId,
      input,
    }),
    status: "READY",
    latestRunId: null,
    latestRunStatus: null,
    diagnostics: [],
    createdAt: now(),
    updatedAt: now(),
  }
}

function createSessionCreationOperation({ catalog, coordinator, now, createId }) {
  return async function createSession({ strategyId, scenarioId, graphId, input } = {}) {
    const scenario = resolveScenario({
      catalog,
      strategyId,
      scenarioId,
    })
    validateInput({
      scenario,
      input,
    })
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        if (state.sessions.length >= MAX_PERSISTED_SESSIONS) {
          throw createManagerError({
            message: "The persistent graph session limit of 100 has been reached. Delete an old session before creating another.",
            status: 409,
            code: "SCENARIO_GRAPH_SESSION_LIMIT_REACHED",
          })
        }
        const selectedGraph = resolveGraphDefinition({
          state,
          strategyId,
          scenarioId,
          scenario,
          graphId,
        })
        const sessionId = createId()
        if (state.sessions.some((item) => item.sessionId === sessionId)) {
          throw new Error("Scenario graph session identity collision.")
        }
        const session = createSessionRecord({
          sessionId,
          strategyId,
          scenarioId,
          selectedGraph,
          input,
          now,
        })
        state.sessions.push(session)
        await coordinator.write({ state })
        return createSessionSnapshot(session)
      },
    })
  }
}

function isCurrentGraph({ catalog, state, session }) {
  const registration = catalog.find((item) => item.strategyId === session.strategyId)
  const scenario = registration?.scenarios.find((item) => item.id === session.scenarioId)
  if (scenario?.executable !== true || scenario.graph === undefined) {
    return false
  }
  if (!session.graphId) {
    return isDeepStrictEqual(session.graph, scenario.graph)
  }
  const graphRecord = state?.graphs.find((item) => item.graphId === session.graphId)
  return graphRecord !== undefined &&
    graphRecord.updatedAt === session.graphUpdatedAt &&
    isDeepStrictEqual(session.graph, graphRecord.graph)
}

function markSessionStale({ session,
   now }) {
  return {
    ...session,
    status: "STALE",
    availableTransitionIds: [],
    diagnostics: [{
      code: "SCENARIO_GRAPH_SESSION_DEFINITION_CHANGED",
      message: "The selected reusable graph or canonical scenario changed. Reset the session to use the current graph definition.",
    }],
    updatedAt: now(),
  }
}

function markSessionInterrupted({ session,
   now }) {
  return {
    ...session,
    status: "INTERRUPTED",
    availableTransitionIds: [],
    diagnostics: [{
      code: "SCENARIO_GRAPH_SESSION_RUN_UNAVAILABLE",
      message: "The previous worker result is unavailable after the Scenario Runner process restarted. Reset the session before continuing.",
    }],
    updatedAt: now(),
  }
}

async function reconcileScenarioGraphSession({
  session,
  runner,
  catalog,
  coordinator,
  now,
}) {
  if (session.status === "RUNNING" && session.latestRunId) {
    const run = runner.getRun(session.latestRunId)
    if (!run) {
      return markSessionInterrupted({
        session,
        now,
      })
    }
    if (!TERMINAL_RUN_STATUSES.has(run.status)) {
      return session
    }
    const updated = updateSessionFromRun({
      session,
      run,
      now,
    })
    const current = await coordinator.read()
    return isCurrentGraph({
      catalog,
      state: current,
      session: updated,
    })
      ? updated
      : markSessionStale({
        session: updated,
        now,
      })
  }
  const current = await coordinator.read()
  return isCurrentGraph({
    catalog,
    state: current,
    session,
  })
    ? session
    : markSessionStale({
      session,
      now,
    })
}

function createSessionReadOperations({ runner, catalog, coordinator, now }) {
  const reconcileSession = ({ session }) => reconcileScenarioGraphSession({
    session,
    runner,
    catalog,
    coordinator,
    now,
  })

  async function getSession({ sessionId } = {}) {
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
        if (index < 0) {
          throw createManagerError({
            message: "Scenario graph session does not exist.",
            status: 404,
            code: "SCENARIO_GRAPH_SESSION_NOT_FOUND",
          })
        }
        const reconciled = await reconcileSession({
          session: state.sessions[index],
        })
        if (reconciled !== state.sessions[index]) {
          state.sessions[index] = reconciled
          await coordinator.write({ state })
        }
        return createSessionSnapshot(reconciled)
      },
    })
  }

  async function listSessions() {
    const state = await coordinator.read()
    return Object.freeze(await Promise.all(state.sessions.map((session) =>
      getSession({
        sessionId: session.sessionId,
      }))))
  }

  return Object.freeze({
    reconcileSession,
    getSession,
    listSessions,
  })
}

function findSessionIndex({ state,
   sessionId }) {
  const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
  if (index < 0) {
    throw createManagerError({
      message: "Scenario graph session does not exist.",
      status: 404,
      code: "SCENARIO_GRAPH_SESSION_NOT_FOUND",
    })
  }
  return index
}

async function assertSessionCanAdvance({ current,
   state,
   coordinator }) {
  if (current.status === "RUNNING") {
    await coordinator.write({ state })
    throw createManagerError({
      message: "A graph step is already running for this session.",
      status: 409,
      code: "SCENARIO_GRAPH_SESSION_BUSY",
    })
  }
  if (current.status === "INTERRUPTED") {
    await coordinator.write({ state })
    throw createManagerError({
      message: "The previous graph step was interrupted. Reset the session before continuing.",
      status: 409,
      code: "SCENARIO_GRAPH_SESSION_INTERRUPTED",
    })
  }
  if (TERMINAL_GRAPH_STATUSES.has(current.status)) {
    await coordinator.write({ state })
    throw createManagerError({
      message: "A terminal graph session cannot advance. Reset it to start again.",
      status: 409,
      code: "SCENARIO_GRAPH_SESSION_TERMINAL",
    })
  }
}

function resolveSessionTransition({ current,
   transitionId,
   event }) {
  const transition = current.graph.transitions.find((item) =>
    item.id === transitionId && item.from === current.currentNodeId)
  if (!transition) {
    throw createManagerError({
      message: `Graph transition "${transitionId}" is not available from current node "${current.currentNodeId}".`,
    })
  }
  if (!current.availableTransitionIds?.includes(transitionId)) {
    throw createManagerError({
      message: "Graph transition guard is not currently satisfied.",
      status: 409,
      code: "SCENARIO_GRAPH_TRANSITION_GUARD_UNSATISFIED",
    })
  }
  if (!isPlainRecord(event) || event.type !== transition.eventType) {
    throw createManagerError({
      message: `Graph event type must be ${transition.eventType}.`,
    })
  }
  return transition
}

async function submitGraphStep({ runner,
   current,
   transition,
   event,
   now }) {
  const run = await runner.submit({
    strategyId: current.strategyId,
    scenarioId: current.scenarioId,
    input: current.input,
    execution: {
      mode: "graph",
      graphId: current.graphId,
      graph: clone(current.graph),
      replaySequence: clone(current.replaySequence),
      nextStep: {
        transitionId: transition.id,
        event: clone(event),
      },
    },
  })
  return {
    ...current,
    latestRunId: run.runId,
    latestRunStatus: run.status,
    status: run.status === "Blocked" ? "BLOCKED" : "RUNNING",
    diagnostics: Array.isArray(run.diagnostics) ? clone(run.diagnostics) : [],
    updatedAt: now(),
  }
}

function createSessionStepPreparation({ runner,
   coordinator,
   now,
   reconcileSession }) {
  return async function prepareStep({ sessionId,
     transitionId,
     event }) {
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        const index = findSessionIndex({ state,
           sessionId })
        const current = await reconcileSession({ session: state.sessions[index] })
        state.sessions[index] = current
        await assertSessionCanAdvance({ current,
           state,
           coordinator })
        const transition = resolveSessionTransition({ current,
           transitionId,
           event })
        const updated = await submitGraphStep({
          runner,
          current,
          transition,
          event,
          now,
        })
        state.sessions[index] = updated
        await coordinator.write({ state })
        return {
          runId: updated.latestRunId,
          session: updated,
        }
      },
    })
  }
}

function createSessionStepCompletion({ runner,
   coordinator,
   now }) {
  return async function completeStep({ sessionId,
     accepted }) {
    try {
      const run = await runner.waitForRun(accepted.runId)
      return coordinator.serialize({
        action: async () => {
          const state = await coordinator.read()
          const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
          if (index < 0 || state.sessions[index].latestRunId !== accepted.runId) {
            throw createManagerError({
              message: "Graph session changed while its step was running.",
              status: 409,
              code: "SCENARIO_GRAPH_SESSION_CHANGED",
            })
          }
          const updated = updateSessionFromRun({
            session: state.sessions[index],
            run,
            now,
          })
          state.sessions[index] = updated
          await coordinator.write({ state })
          return createSessionSnapshot(updated)
        },
      })
    } catch (error) {
      await coordinator.serialize({
        action: async () => {
          const state = await coordinator.read()
          const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
          if (index >= 0 && state.sessions[index].latestRunId === accepted.runId) {
            state.sessions[index] = {
              ...state.sessions[index],
              status: "FAILED",
              diagnostics: [{
                code: error?.code ?? "SCENARIO_GRAPH_SESSION_STEP_FAILED",
                message: error instanceof Error ? error.message : "Graph worker execution failed.",
              }],
              updatedAt: now(),
            }
            await coordinator.write({ state })
          }
        },
      })
      throw error
    }
  }
}

function createSessionStepOperation({ runner,
   coordinator,
   now,
   reconcileSession }) {
  const prepareStep = createSessionStepPreparation({
    runner,
    coordinator,
    now,
    reconcileSession,
  })
  const completeStep = createSessionStepCompletion({
    runner,
    coordinator,
    now,
  })
  return async function stepSession({ sessionId,
     transitionId,
     event } = {}) {
    const accepted = await prepareStep({ sessionId,
       transitionId,
       event })
    if (accepted.session.status !== "RUNNING") {
      return createSessionSnapshot(accepted.session)
    }
    return completeStep({ sessionId,
       accepted })
  }
}

function createResetSessionOperation({ catalog,
   coordinator,
   now,
   reconcileSession }) {
  return async function resetSession({ sessionId } = {}) {
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        const index = findSessionIndex({ state,
           sessionId })
        const current = await reconcileSession({ session: state.sessions[index] })
        if (current.status === "RUNNING") {
          throw createManagerError({
            message: "Cancel the active graph run before resetting the session.",
            status: 409,
            code: "SCENARIO_GRAPH_SESSION_BUSY",
          })
        }
        const scenario = resolveScenario({
          catalog,
          strategyId: current.strategyId,
          scenarioId: current.scenarioId,
        })
        const selectedGraph = resolveGraphDefinition({
          state,
          strategyId: current.strategyId,
          scenarioId: current.scenarioId,
          scenario,
          graphId: current.graphId,
        })
        const reset = {
          ...current,
          graphId: selectedGraph.graphId,
          graphUpdatedAt: selectedGraph.graphUpdatedAt,
          graph: clone(selectedGraph.graph),
          replaySequence: [],
          currentNodeId: selectedGraph.graph.startNodeId,
          availableTransitionIds: getAvailableScenarioGraphTransitionIds({
            graph: selectedGraph.graph,
            currentNodeId: selectedGraph.graph.startNodeId,
            input: current.input,
          }),
          status: "READY",
          latestRunId: null,
          latestRunStatus: null,
          diagnostics: [],
          updatedAt: now(),
        }
        state.sessions[index] = reset
        await coordinator.write({ state })
        return createSessionSnapshot(reset)
      },
    })
  }
}

function createDeleteSessionOperation({ coordinator,
   reconcileSession }) {
  return async function deleteSession({ sessionId } = {}) {
    return coordinator.serialize({
      action: async () => {
        const state = await coordinator.read()
        const index = findSessionIndex({ state,
           sessionId })
        const current = await reconcileSession({ session: state.sessions[index] })
        if (current.status === "RUNNING") {
          throw createManagerError({
            message: "Cancel the active graph run before deleting the session.",
            status: 409,
            code: "SCENARIO_GRAPH_SESSION_BUSY",
          })
        }
        state.sessions.splice(index, 1)
        await coordinator.write({ state })
        return true
      },
    })
  }
}

function createCancelSessionOperation({ runner,
   getSession }) {
  return async function cancelSession({ sessionId } = {}) {
    const session = await getSession({ sessionId })
    if (session.status !== "RUNNING" || !session.latestRunId) {
      return session
    }
    await runner.cancel(session.latestRunId)
    return getSession({ sessionId })
  }
}

function createSessionResetOperations(dependencies) {
  return Object.freeze({
    resetSession: createResetSessionOperation(dependencies),
    cancelSession: createCancelSessionOperation(dependencies),
    deleteSession: createDeleteSessionOperation(dependencies),
  })
}

function createSessionFromProfileOperation({ listProfiles, createSession, stepSession }) {
  return async function createSessionFromProfile({ profileId } = {}) {
    const profiles = await listProfiles()
    const profile = profiles.find((item) => item.profileId === profileId)
    if (!profile) {
      throw createManagerError({
        message: "Saved graph profile does not exist.",
        status: 404,
        code: "SCENARIO_PROFILE_NOT_FOUND",
      })
    }
    let session = await createSession({
      strategyId: profile.strategyId,
      scenarioId: profile.scenarioId,
      graphId: profile.graphId,
      input: profile.input,
    })
    for (const step of profile.replaySequence ?? []) {
      if (TERMINAL_GRAPH_STATUSES.has(session.status)) {
        break
      }
      session = await stepSession({
        sessionId: session.sessionId,
        transitionId: step.transitionId,
        event: step.event,
      })
    }
    return session
  }
}

function createSessionOperations({ runner,
   catalog,
   coordinator,
   now,
   createId,
   listProfiles }) {
  const creation = createSessionCreationOperation({
    catalog,
    coordinator,
    now,
    createId,
  })
  const reads = createSessionReadOperations({
    runner,
    catalog,
    coordinator,
    now,
  })
  const stepSession = createSessionStepOperation({
    runner,
    coordinator,
    now,
    reconcileSession: reads.reconcileSession,
  })
  const reset = createSessionResetOperations({
    runner,
    catalog,
    coordinator,
    now,
    getSession: reads.getSession,
    reconcileSession: reads.reconcileSession,
  })
  const createSessionFromProfile = createSessionFromProfileOperation({
    listProfiles,
    createSession: creation,
    stepSession,
  })
  return Object.freeze({
    createSession: creation,
    createSessionFromProfile,
    getSession: reads.getSession,
    listSessions: reads.listSessions,
    stepSession,
    ...reset,
  })
}

/**
 * Create the DSR persistence and graph-session application service.
 *
 * User graph definitions and run profiles are stored separately. Sessions replay accepted
 * events through the isolated Scenario Runner worker using immutable graph snapshots.
 *
 * @param {object} options
 * @param {object} options.runner - Scenario Runner application port.
 * @param {object[]} options.catalog - Backend-owned scenario catalogue.
 * @param {object} options.store - Persistent read/write workspace port.
 * @param {() => string} [options.now] - ISO timestamp provider.
 * @param {() => string} [options.createId] - Session/profile identity provider.
 * @returns {Readonly<object>} Profile and graph-session lifecycle operations.
 */
function assertRunnerPort(runner) {
  if (typeof runner?.submit !== "function" ||
      typeof runner?.getRun !== "function" ||
      typeof runner?.waitForRun !== "function" ||
      typeof runner?.cancel !== "function") {
    throw new TypeError("Scenario graph session manager requires the Scenario Runner application port.")
  }
}

function assertWorkspacePorts({ catalog,
   store }) {
  if (!Array.isArray(catalog) ||
      typeof store?.read !== "function" ||
      typeof store?.write !== "function") {
    throw new TypeError("Scenario graph session manager requires a catalogue and workspace persistence port.")
  }
}

function assertFactoryPorts({ now,
   createId }) {
  if (typeof now !== "function" || typeof createId !== "function") {
    throw new TypeError("Scenario graph session manager requires clock and identity functions.")
  }
}

export function createScenarioGraphSessionManager({
  runner,
  catalog = [],
  store,
  now = () => new Date().toISOString(),
  createId = randomUUID,
} = {}) {
  assertRunnerPort(runner)
  assertWorkspacePorts({ catalog,
     store })
  assertFactoryPorts({ now,
     createId })
  const coordinator = createWorkspaceCoordinator({ store })
  const graphOperations = createGraphOperations({
    catalog,
    coordinator,
    now,
    createId,
  })
  const profileOperations = createProfileOperations({
    catalog,
    coordinator,
    now,
    createId,
  })
  const sessionOperations = createSessionOperations({
    runner,
    catalog,
    coordinator,
    now,
    createId,
    listProfiles: profileOperations.listProfiles,
  })
  return Object.freeze({
    ...graphOperations,
    ...profileOperations,
    ...sessionOperations,
    close: coordinator.close,
  })
}
