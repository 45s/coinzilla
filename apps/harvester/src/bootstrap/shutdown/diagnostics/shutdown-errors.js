import { SystemCustomError } from "@coinzilla/utils"

export class ShutdownSafetyProofError extends SystemCustomError {
  constructor({ code, message, unresolvedOrders = [] } = {}) {
    super(message, {
      code,
      context: {
        phase: "STRATEGY_SHUTDOWN_SAFETY",
        ...(unresolvedOrders.length > 0
          ? { unresolvedOrdersJson: JSON.stringify(unresolvedOrders) }
          : {}),
      },
    })
    this.phase = "STRATEGY_SHUTDOWN_SAFETY"
    this.unresolvedOrders = Object.freeze([...unresolvedOrders])
  }
}

export class ShutdownPhaseTimeoutError extends SystemCustomError {
  constructor({ phase, timeoutMs, elapsedMs } = {}) {
    super(
      "Shutdown phase exceeded its configured deadline while the operation remained pending",
      {
        code: "SHUTDOWN_PHASE_TIMEOUT",
        context: {
          phase,
          status: "TIMED_OUT",
          timeoutMs,
          elapsedMs,
        },
      },
    )
    this.phase = phase
    this.status = "TIMED_OUT"
    this.pendingOperation = true
    this.timeoutMs = timeoutMs
    this.elapsedMs = elapsedMs
  }
}

export class ShutdownPhaseStillRunningError extends SystemCustomError {
  constructor({ phase, timeoutMs, elapsedMs } = {}) {
    super(
      "A previous shutdown phase operation is still pending",
      {
        code: "SHUTDOWN_PHASE_STILL_RUNNING",
        context: {
          phase,
          status: "PENDING",
          timeoutMs,
          elapsedMs,
        },
      },
    )
    this.phase = phase
    this.status = "PENDING"
    this.pendingOperation = true
    this.timeoutMs = timeoutMs
    this.elapsedMs = elapsedMs
  }
}
