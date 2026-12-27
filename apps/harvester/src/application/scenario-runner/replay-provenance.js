import { createHash } from "node:crypto"

export function createJsonDigest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

function isPlainRecord(value) {
  return value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
}

function isJsonValue({ value, seen = new WeakSet() }) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
  }
  if (typeof value !== "object" || seen.has(value)) {
    return false
  }
  if (!Array.isArray(value) && !isPlainRecord(value)) {
    return false
  }
  seen.add(value)
  const values = Array.isArray(value) ? value : Object.values(value)
  const valid = values.every((item) => isJsonValue({
    value: item,
    seen,
  }))
  seen.delete(value)
  return valid
}

export function normalizeExecutionPayload({ execution }) {
  if (execution === undefined || execution === null) {
    return null
  }
  if (!isPlainRecord(execution) || !isJsonValue({ value: execution })) {
    throw Object.assign(
      new TypeError("Scenario Runner execution payload must be a JSON-serializable plain object"),
      {
        status: 400,
        code: "SCENARIO_RUNNER_EXECUTION_INVALID",
      },
    )
  }
  return structuredClone(execution)
}


export function createScenarioIdentity({
  strategyId,
  scenarioId,
}) {
  return `${strategyId}/${scenarioId}`
}

function collectMissingReplayProvenance({ identity, replayProvenance, sourceRevision }) {
  const missing = new Set(replayProvenance?.missing ?? [])
  const requiredHashes = [
    ["sourceCommitSha", /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i],
    ["checkedOutCommitSha", /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i],
    ["sourceTreeSha", /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i],
    ["dependencyLockSha256", /^[a-f0-9]{64}$/i],
    ["buildArtifactSha256", /^[a-f0-9]{64}$/i],
    ["scenarioRegistrySha256", /^[a-f0-9]{64}$/i],
  ]
  for (const [field, pattern] of requiredHashes) {
    if (typeof identity[field] !== "string" || !pattern.test(identity[field])) {
      missing.add(`verified ${field} is unavailable`)
    }
  }
  const missingRuntimeIdentity = typeof identity.runtimeIdentity !== "string" ||
    !identity.runtimeIdentity.trim()
  if (missingRuntimeIdentity) {
    missing.add("runtime identity is unavailable")
  }
  if (replayProvenance?.verified === true) {
    missing.add("caller-supplied verified replay provenance claim is not trusted")
  } else {
    missing.add("trusted build-artifact verification is not integrated into the Scenario Runner trust boundary")
  }
  if (sourceRevision && identity.sourceCommitSha !== sourceRevision) {
    missing.add("active source commit does not match the recorded source revision")
  }
  return missing
}

export function normalizeReplayProvenance({
  replayProvenance,
  sourceRevision,
}) {
  const identity = replayProvenance?.identity ?? {}
  const missing = collectMissingReplayProvenance({
    identity,
    replayProvenance,
    sourceRevision,
  })
  return {
    verified: missing.size === 0,
    missing: [...missing],
    identity: {
      sourceCommitSha: identity.sourceCommitSha ?? null,
      checkedOutCommitSha: identity.checkedOutCommitSha ?? null,
      sourceTreeSha: identity.sourceTreeSha ?? null,
      dependencyLockSha256: identity.dependencyLockSha256 ?? null,
      buildArtifactSha256: identity.buildArtifactSha256 ?? null,
      runtimeIdentity: identity.runtimeIdentity ?? null,
      scenarioRegistrySha256: identity.scenarioRegistrySha256 ?? null,
    },
  }
}

function appendUnverifiedProvenanceReasons({ missing, provenance, unavailableReason }) {
  if (provenance?.verified !== true) {
    missing.push(...(provenance?.missing ?? [unavailableReason]))
  }
}

function hasMatchingReplayInput({ original }) {
  const originalInput = original.replayInput ?? original.input
  return Boolean(original.inputSha256) &&
    createJsonDigest(originalInput) === original.inputSha256
}

function hasMatchingReplayExecution({ original }) {
  const originalExecution = original.replayExecution ?? original.execution
  return Boolean(original.executionSha256) &&
    createJsonDigest(originalExecution) === original.executionSha256
}

function hasMatchingReplayScenarioIdentity({ original }) {
  const scenarioIdentity = createScenarioIdentity({
    strategyId: original.strategyId,
    scenarioId: original.scenarioId,
  })
  return original.scenarioIdentity === scenarioIdentity
}

function collectReplayBlockReasons({ original, context }) {
  const missing = []
  const originalProvenance = original.replayProvenance
  const activeProvenance = context.replayProvenance
  appendUnverifiedProvenanceReasons({
    missing,
    provenance: originalProvenance,
    unavailableReason: "original run provenance is unavailable",
  })
  appendUnverifiedProvenanceReasons({
    missing,
    provenance: activeProvenance,
    unavailableReason: "active runtime provenance is unavailable",
  })
  if (JSON.stringify(originalProvenance?.identity) !==
      JSON.stringify(activeProvenance?.identity)) {
    missing.push("active source/build/runtime/registry provenance differs from the original run")
  }
  if (!hasMatchingReplayInput({ original })) {
    missing.push("original scenario input identity cannot be verified")
  }
  if (!hasMatchingReplayExecution({ original })) {
    missing.push("original graph execution payload identity cannot be verified")
  }
  if (!hasMatchingReplayScenarioIdentity({ original })) {
    missing.push("original strategy/scenario identity cannot be verified")
  }
  return missing
}
export function createReplayBlockDiagnostic({ original, context }) {
  const missing = collectReplayBlockReasons({
    original,
    context,
  })
  return missing.length
    ? `Exact replay is blocked because provenance is incomplete or mismatched: ${[...new Set(missing)].join("; ")}.`
    : null
}
