import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"

function resolveRuntimes({ runtime,
runtimes }) {
  if (runtimes instanceof Map) {
    return [...runtimes.values()]
  }
  return runtime ? [runtime] : []
}

function createSafetySnapshotReader({ gridRuntimes }) {
  return () => {
    const snapshots = gridRuntimes.map((item) => item.getSnapshot())
    let activeOrderCount = 0
    let fillReconciliationPendingCount = 0
    for (const snapshot of snapshots) {
      fillReconciliationPendingCount += snapshot.fillReconciliationPendingCount ?? 0
      for (const level of snapshot.levels.values()) {
        activeOrderCount += level.orders.length
      }
    }
    const submissionUnresolved = snapshots.some((snapshot) =>
      snapshot.submissionUnresolved === true)
    const stopped = snapshots.every((snapshot) => snapshot.stopped === true)
    return Object.freeze({
      strategyId: StrategyId.GRID,
      symbol: snapshots.length === 1 ? snapshots[0].symbol : undefined,
      symbols: snapshots.map((snapshot) => snapshot.symbol),
      stopped,
      activeOrderCount,
      submissionUnresolved,
      fillReconciliationPendingCount,
      safeToShutdown: stopped && activeOrderCount === 0 &&
        !submissionUnresolved && fillReconciliationPendingCount === 0,
    })
  }
}

export function createGridShutdownParticipant({ runtime,
runtimes } = {}) {
  const gridRuntimes = resolveRuntimes({ runtime,
  runtimes })
  if (gridRuntimes.length === 0 ||
      gridRuntimes.some((item) =>
        typeof item?.stop !== "function" || typeof item?.getSnapshot !== "function")) {
    throw new TypeError("Grid shutdown participant requires one or more Grid runtimes")
  }
  let stopPromise
  const stop = () => {
    if (!stopPromise) {
      stopPromise = Promise.all(gridRuntimes.map((item) => item.stop())).catch((error) => {
        stopPromise = undefined
        throw error
      })
    }
    return stopPromise
  }
  const getSafetySnapshot = createSafetySnapshotReader({ gridRuntimes })
  return Object.freeze({
    strategyId: StrategyId.GRID,
    beginShutdown: stop,
    waitUntilSafe: async () => {
      await stop()
      const snapshot = getSafetySnapshot()
      if (!snapshot.safeToShutdown) {
        throw createGridRuntimeError({
          code: GRID_RUNTIME_ERROR_CODES.SHUTDOWN_NOT_TERMINAL,
          message: "Grid shutdown did not confirm terminal state for all owned orders",
          context: { runtimeCount: gridRuntimes.length },
        })
      }
      return { ok: true,
      snapshot }
    },
    isSafeToShutdown: () => getSafetySnapshot().safeToShutdown,
    getSafetySnapshot,
  })
}
