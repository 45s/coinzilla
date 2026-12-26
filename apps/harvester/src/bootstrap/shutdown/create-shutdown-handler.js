import { performance } from "node:perf_hooks"
import { createStrategyShutdownCoordinator } from "./create-strategy-shutdown-coordinator.js"
import { createStopHandler } from "./create-shutdown-coordinator.js"

export function createShutdownHandler(options = {}) {
  const {
    state,
    now = () => performance.now(),
    runtimeSessionId,
  } = options
  const strategyShutdownCoordinator = options.strategyShutdownCoordinator ??
    createStrategyShutdownCoordinator({
      participants: options.strategyShutdownParticipants ?? [],
      logger: options.logger,
      shutdownCorrelationId: runtimeSessionId ?? null,
    })
  return createStopHandler({
    options,
    state,
    now,
    runtimeSessionId,
    strategyShutdownCoordinator,
  })
}
