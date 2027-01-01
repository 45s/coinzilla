const SHUTDOWN_PHASE_STATUSES = new Set(["STARTED", "COMPLETED", "FAILED"])
const SHUTDOWN_STAGE_STATUSES = new Set([
  "STARTED",
  "COMPLETED",
  "FAILED",
  "BLOCKED",
  "ABORTED",
  "TIMED_OUT",
])
const SHUTDOWN_PHASE_PATTERN = /^[A-Z][A-Z0-9_]*$/
const SHUTDOWN_MILESTONE_MESSAGES = Object.freeze({
  SHUTDOWN_REQUESTED: "shutdown requested",
  STOP_STATE_ESTABLISHED: "shutdown state established",
})

function normalizeShutdownStageDetail({ value, maxLength = 48 } = {}) {
  if (typeof value !== "string" || value.length === 0) {
    return null
  }
  const normalized = value.replace(/[\\r\\n]+/g, " ").trim()
  if (!/^[A-Za-z0-9 _.,:;()/%+=-]+$/.test(normalized)
    || /(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+/i.test(normalized)) {
    return null
  }
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength - 3)}...`
    : normalized
}

function isValidShutdownStageIdentity({ stage, status, symbol } = {}) {
  return typeof stage === "string"
    && SHUTDOWN_PHASE_PATTERN.test(stage)
    && stage.length <= 64
    && SHUTDOWN_STAGE_STATUSES.has(status)
    && typeof symbol === "string"
    && /^[A-Z0-9_*.-]{1,40}$/.test(symbol)
}

function createShutdownStageDetails(data) {
  const details = []
  if (Number.isFinite(data.durationMs)) {
    details.push(`durationMs=${Math.max(0, data.durationMs)}`)
  }
  const failureCode = normalizeShutdownStageDetail({ value: data.failureCode })
  const failureReason = normalizeShutdownStageDetail({
    value: data.failureReason,
    maxLength: 64,
  })
  if (failureCode) {
    details.push(`code=${failureCode}`)
  }
  if (failureReason) {
    details.push(`reason=${failureReason}`)
  }
  if (Number.isFinite(data.timeoutMs)) {
    details.push(`timeoutMs=${Math.max(0, data.timeoutMs)}`)
  }
  if (typeof data.retryable === "boolean") {
    details.push(`retryable=${data.retryable}`)
  }
  return details
}

function createShutdownStageConsolePresentation({ timestamp, data } = {}) {
  if (!data || data.diagnosticEvent !== "CONSERVATIVE_SHUTDOWN_STAGE_TRANSITION") {
    return null
  }
  const stage = typeof data.shutdownStage === "string"
    ? data.shutdownStage.trim().toUpperCase()
    : ""
  const status = typeof data.stageStatus === "string"
    ? data.stageStatus.trim().toUpperCase()
    : ""
  const symbol = typeof data.symbol === "string"
    ? data.symbol.trim().toUpperCase()
    : ""
  if (!isValidShutdownStageIdentity({
    stage,
    status,
    symbol,
  })) {
    return null
  }
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
  const details = createShutdownStageDetails(data)
  const identity = `shutdown stage ${stage} ${status} ${symbol}`
  const suffix = details.length > 0 ? ` | ${details.join(" ")}` : ""
  const message = `${identity}${suffix}`
  return {
    phase: `STAGE:${stage}:${symbol}`,
    status,
    message,
    line: `${time} ${message}`,
  }
}

export function createShutdownPhaseConsolePresentation({ timestamp, data } = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return null
  }

  const stagePresentation = createShutdownStageConsolePresentation({
    timestamp,
    data,
  })
  if (stagePresentation) {
    return stagePresentation
  }

  const phase = typeof data.shutdownPhase === "string"
    ? data.shutdownPhase.trim().toUpperCase()
    : ""
  const status = typeof data.phaseStatus === "string"
    ? data.phaseStatus.trim().toUpperCase()
    : ""
  if (
    !SHUTDOWN_PHASE_PATTERN.test(phase) ||
    phase.length > 64 ||
    !SHUTDOWN_PHASE_STATUSES.has(status)
  ) {
    return null
  }

  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return null
  }

  const milestoneMessage = status === "COMPLETED" && Object.hasOwn(SHUTDOWN_MILESTONE_MESSAGES, phase)
    ? SHUTDOWN_MILESTONE_MESSAGES[phase]
    : undefined
  const message = milestoneMessage ?? `shutdown phase ${phase} ${status}`
  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })

  return {
    phase,
    status,
    message,
    line: `${time} ${message}`,
  }
}
