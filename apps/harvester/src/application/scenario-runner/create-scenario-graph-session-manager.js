import { randomUUID } from "node:crypto"
import { validateScenarioInput } from "./validate-scenario-input.js"

const TERMINAL_RUN_STATUSES = new Set(["Completed", "Failed", "Cancelled", "Timed out", "Blocked"])
const TERMINAL_GRAPH_STATUSES = new Set(["COMPLETED", "FAILED", "BLOCKED", "LIMIT_REACHED"])

function createManagerError(message, status = 400, code = "SCENARIO_GRAPH_SESSION_INVALID") {
  return Object.assign(new Error(message), { status, code })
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

function normalizeWorkspaceState(value) {
  if (!isPlainRecord(value) ||
      !Array.isArray(value.profiles) ||
      !Array.isArray(value.sessions)) {
    throw new Error("Scenario workspace persistence contains an invalid state document.")
  }
  return {
    profiles: clone(value.profiles),
    sessions: clone(value.sessions),
  }
}

function resolveScenario({ catalog, strategyId, scenarioId }) {
  const registration = catalog.find((item) => item.strategyId === strategyId)
  if (!registration) {
    throw createManagerError(`Scenario registration "${strategyId}" is not registered.`, 404, "SCENARIO_REGISTRATION_NOT_FOUND")
  }
  const scenario = registration.scenarios.find((item) => item.id === scenarioId)
  if (!scenario) {
    throw createManagerError(`Scenario "${scenarioId}" is not registered.`, 404, "SCENARIO_NOT_FOUND")
  }
  if (scenario.executable !== true) {
    throw createManagerError(
      scenario.readinessReasons?.join("; ") || "The selected scenario is not executable.",
      409,
      "SCENARIO_NOT_EXECUTABLE",
    )
  }
  if (!scenario.graph) {
    throw createManagerError("The selected scenario does not publish a canonical execution graph.", 409, "SCENARIO_GRAPH_NOT_AVAILABLE")
  }
  return scenario
}

function validateInput({ scenario, input }) {
  const result = validateScenarioInput({
    schema: scenario.inputSchema,
    input,
  })
  if (result.valid !== true) {
    throw createManagerError(result.errors.join("; "), 400, "SCENARIO_GRAPH_SESSION_INPUT_INVALID")
  }
}

function normalizeReplaySequence({ graph, replaySequence = [] }) {
  if (!Array.isArray(replaySequence) || replaySequence.length > graph.maxTransitions) {
    throw createManagerError("Graph replay sequence exceeds the canonical transition bound.")
  }
  let currentNodeId = graph.startNodeId
  const normalized = replaySequence.map((step, index) => {
    if (!isPlainRecord(step) || typeof step.transitionId !== "string" ||
        !isPlainRecord(step.event) || typeof step.event.type !== "string") {
      throw createManagerError(`Graph replay step ${index} is invalid.`)
    }
    const transition = graph.transitions.find((item) =>
      item.id === step.transitionId && item.from === currentNodeId)
    if (!transition) {
      throw createManagerError(`Graph replay transition "${step.transitionId}" is not available from current node "${currentNodeId}".`)
    }
    if (step.event.type !== transition.eventType) {
      throw createManagerError(`Graph replay event type must be ${transition.eventType}.`)
    }
    currentNodeId = transition.to
    return {
      transitionId: transition.id,
      event: clone(step.event),
    }
  })
  if (normalized.length > 0 &&
      graph.nodes.find((node) => node.id === currentNodeId)?.kind === "TERMINAL" &&
      normalized.length < graph.maxTransitions) {
    // A terminal path is valid as a saved profile; it simply cannot be advanced.
  }
  return {
    replaySequence: normalized,
    currentNodeId,
  }
}

function createSessionSnapshot(session) {
  return Object.freeze(clone(session))
}

function updateSessionFromRun({ session, run, now }) {
  const next = clone(session)
  next.latestRunId = run.runId
  next.latestRun = clone(run)
  next.updatedAt = now()
  if (run.status === "Completed" && isPlainRecord(run.output)) {
    const output = run.output
    const graphStatus = typeof output.status === "string" ? output.status : "PAUSED"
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
    next.status = graphStatus
    next.diagnostics = Array.isArray(output.diagnostics) ? clone(output.diagnostics) : []
  } else {
    next.status = run.status === "Cancelled"
      ? "CANCELLED"
      : run.status === "Timed out"
        ? "FAILED"
        : run.status === "Blocked"
          ? "BLOCKED"
          : "FAILED"
    next.diagnostics = Array.isArray(run.diagnostics) ? clone(run.diagnostics) : []
  }
  return next
}

/**
 * Coordinate persisted DSR profiles and resumable, manually stepped canonical graph sessions.
 * The manager never accepts user-authored graph definitions; all graph semantics come from the backend catalogue.
 */
export function createScenarioGraphSessionManager({
  runner,
  catalog = [],
  store,
  now = () => new Date().toISOString(),
  createId = randomUUID,
} = {}) {
  if (typeof runner?.submit !== "function" ||
      typeof runner?.getRun !== "function" ||
      typeof runner?.waitForRun !== "function" ||
      typeof runner?.cancel !== "function") {
    throw new TypeError("Scenario graph session manager requires the Scenario Runner application port.")
  }
  if (!Array.isArray(catalog) || typeof store?.read !== "function" || typeof store?.write !== "function") {
    throw new TypeError("Scenario graph session manager requires a catalogue and workspace persistence port.")
  }
  if (typeof now !== "function" || typeof createId !== "function") {
    throw new TypeError("Scenario graph session manager requires clock and identity functions.")
  }

  let operationQueue = Promise.resolve()
  const serialize = (action) => {
    const next = operationQueue.then(action, action)
    operationQueue = next.then(() => undefined, () => undefined)
    return next
  }

  async function readState() {
    return normalizeWorkspaceState(await store.read())
  }

  async function writeState(state) {
    await store.write(normalizeWorkspaceState(state))
  }

  function resolveProfileScenario({ strategyId, scenarioId, input, replaySequence }) {
    const scenario = resolveScenario({ catalog, strategyId, scenarioId })
    validateInput({ scenario, input })
    const normalized = normalizeReplaySequence({
      graph: scenario.graph,
      replaySequence,
    })
    return { scenario, ...normalized }
  }

  async function listProfiles() {
    return serialize(async () => {
      const state = await readState()
      return Object.freeze(state.profiles.map((profile) => Object.freeze(clone(profile))))
    })
  }

  async function saveProfile({
    profileId = createId(),
    name,
    strategyId,
    scenarioId,
    input,
    replaySequence = [],
  } = {}) {
    if (typeof profileId !== "string" || !profileId.trim() || profileId.length > 256 ||
        typeof name !== "string" || !name.trim() || name.length > 120) {
      throw createManagerError("Saved graph profile requires a valid identity and name.")
    }
    const { replaySequence: normalizedSequence, currentNodeId } = resolveProfileScenario({
      strategyId,
      scenarioId,
      input,
      replaySequence,
    })
    return serialize(async () => {
      const state = await readState()
      const profile = {
        profileId,
        name: name.trim(),
        strategyId,
        scenarioId,
        input: clone(input),
        replaySequence: normalizedSequence,
        currentNodeId,
        updatedAt: now(),
      }
      state.profiles = state.profiles.filter((item) => item.profileId !== profileId)
      state.profiles.push(profile)
      state.profiles.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      if (state.profiles.length > 100) {
        throw createManagerError("The saved graph profile limit of 100 has been reached.", 409, "SCENARIO_PROFILE_LIMIT_REACHED")
      }
      await writeState(state)
      return Object.freeze(clone(profile))
    })
  }

  async function deleteProfile({ profileId } = {}) {
    return serialize(async () => {
      const state = await readState()
      const before = state.profiles.length
      state.profiles = state.profiles.filter((item) => item.profileId !== profileId)
      if (state.profiles.length === before) {
        throw createManagerError("Saved graph profile does not exist.", 404, "SCENARIO_PROFILE_NOT_FOUND")
      }
      await writeState(state)
      return true
    })
  }

  async function createSession({ strategyId, scenarioId, input } = {}) {
    const scenario = resolveScenario({ catalog, strategyId, scenarioId })
    validateInput({ scenario, input })
    return serialize(async () => {
      const state = await readState()
      const sessionId = createId()
      if (state.sessions.some((item) => item.sessionId === sessionId)) {
        throw new Error("Scenario graph session identity collision.")
      }
      const session = {
        sessionId,
        strategyId,
        scenarioId,
        input: clone(input),
        graph: clone(scenario.graph),
        replaySequence: [],
        currentNodeId: scenario.graph.startNodeId,
        status: "READY",
        latestRunId: null,
        latestRun: null,
        diagnostics: [],
        createdAt: now(),
        updatedAt: now(),
      }
      state.sessions.push(session)
      await writeState(state)
      return createSessionSnapshot(session)
    })
  }

  async function reconcileSession(session) {
    if (session.status !== "RUNNING" || !session.latestRunId) {
      return session
    }
    const run = runner.getRun(session.latestRunId)
    if (!run) {
      const interrupted = {
        ...session,
        status: "INTERRUPTED",
        diagnostics: [{
          code: "SCENARIO_GRAPH_SESSION_RUN_UNAVAILABLE",
          message: "The previous worker result is unavailable after the Scenario Runner process restarted. Reset the session before continuing.",
        }],
        updatedAt: now(),
      }
      return interrupted
    }
    if (!TERMINAL_RUN_STATUSES.has(run.status)) {
      return session
    }
    return updateSessionFromRun({
      session,
      run,
      now,
    })
  }

  async function getSession({ sessionId } = {}) {
    return serialize(async () => {
      const state = await readState()
      const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
      if (index < 0) {
        throw createManagerError("Scenario graph session does not exist.", 404, "SCENARIO_GRAPH_SESSION_NOT_FOUND")
      }
      const reconciled = await reconcileSession(state.sessions[index])
      if (reconciled !== state.sessions[index]) {
        state.sessions[index] = reconciled
        await writeState(state)
      }
      return createSessionSnapshot(reconciled)
    })
  }

  async function listSessions() {
    const state = await readState()
    const sessions = []
    for (const session of state.sessions) {
      sessions.push(await getSession({ sessionId: session.sessionId }))
    }
    return Object.freeze(sessions)
  }

  async function stepSession({ sessionId, transitionId, event } = {}) {
    const accepted = await serialize(async () => {
      const state = await readState()
      const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
      if (index < 0) {
        throw createManagerError("Scenario graph session does not exist.", 404, "SCENARIO_GRAPH_SESSION_NOT_FOUND")
      }
      const current = await reconcileSession(state.sessions[index])
      if (current !== state.sessions[index]) {
        state.sessions[index] = current
      }
      if (current.status === "RUNNING") {
        await writeState(state)
        throw createManagerError("A graph step is already running for this session.", 409, "SCENARIO_GRAPH_SESSION_BUSY")
      }
      if (current.status === "INTERRUPTED") {
        await writeState(state)
        throw createManagerError("The previous graph step was interrupted. Reset the session before continuing.", 409, "SCENARIO_GRAPH_SESSION_INTERRUPTED")
      }
      if (TERMINAL_GRAPH_STATUSES.has(current.status)) {
        throw createManagerError("A terminal graph session cannot advance. Reset it to start again.", 409, "SCENARIO_GRAPH_SESSION_TERMINAL")
      }
      const transition = current.graph.transitions.find((item) =>
        item.id === transitionId && item.from === current.currentNodeId)
      if (!transition) {
        throw createManagerError(`Graph transition "${transitionId}" is not available from current node "${current.currentNodeId}".`)
      }
      if (!isPlainRecord(event) || event.type !== transition.eventType) {
        throw createManagerError(`Graph event type must be ${transition.eventType}.`)
      }
      const run = await runner.submit({
        strategyId: current.strategyId,
        scenarioId: current.scenarioId,
        input: current.input,
        execution: {
          mode: "graph",
          replaySequence: clone(current.replaySequence),
          nextStep: {
            transitionId: transition.id,
            event: clone(event),
          },
        },
      })
      const updated = {
        ...current,
        latestRunId: run.runId,
        latestRun: clone(run),
        status: run.status === "Blocked" ? "BLOCKED" : "RUNNING",
        diagnostics: Array.isArray(run.diagnostics) ? clone(run.diagnostics) : [],
        updatedAt: now(),
      }
      state.sessions[index] = updated
      await writeState(state)
      return {
        runId: run.runId,
        session: updated,
      }
    })

    if (accepted.session.status === "RUNNING") {
      try {
        const completedRun = await runner.waitForRun(accepted.runId)
        return serialize(async () => {
          const state = await readState()
          const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
          if (index < 0 || state.sessions[index].latestRunId !== accepted.runId) {
            throw createManagerError("Graph session changed while its step was running.", 409, "SCENARIO_GRAPH_SESSION_CHANGED")
          }
          const updated = updateSessionFromRun({
            session: state.sessions[index],
            run: completedRun,
            now,
          })
          state.sessions[index] = updated
          await writeState(state)
          return createSessionSnapshot(updated)
        })
      } catch (error) {
        await serialize(async () => {
          const state = await readState()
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
            await writeState(state)
          }
        })
        throw error
      }
    }
    return createSessionSnapshot(accepted.session)
  }

  async function resetSession({ sessionId } = {}) {
    return serialize(async () => {
      const state = await readState()
      const index = state.sessions.findIndex((item) => item.sessionId === sessionId)
      if (index < 0) {
        throw createManagerError("Scenario graph session does not exist.", 404, "SCENARIO_GRAPH_SESSION_NOT_FOUND")
      }
      const current = await reconcileSession(state.sessions[index])
      if (current.status === "RUNNING") {
        throw createManagerError("Cancel the active graph run before resetting the session.", 409, "SCENARIO_GRAPH_SESSION_BUSY")
      }
      const reset = {
        ...current,
        replaySequence: [],
        currentNodeId: current.graph.startNodeId,
        status: "READY",
        latestRunId: null,
        latestRun: null,
        diagnostics: [],
        updatedAt: now(),
      }
      state.sessions[index] = reset
      await writeState(state)
      return createSessionSnapshot(reset)
    })
  }

  async function cancelSession({ sessionId } = {}) {
    const session = await getSession({ sessionId })
    if (session.status !== "RUNNING" || !session.latestRunId) {
      return session
    }
    await runner.cancel(session.latestRunId)
    return getSession({ sessionId })
  }

  async function close() {
    await operationQueue
  }

  return Object.freeze({
    listProfiles,
    saveProfile,
    deleteProfile,
    listSessions,
    createSession,
    getSession,
    stepSession,
    resetSession,
    cancelSession,
    close,
  })
}
