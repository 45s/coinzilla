import { StrategyId } from "../../../shared/domain/strategy-ids.js"

function resolveRuntimes({ runtime,
runtimes }) {
  if (runtimes instanceof Map) {
    return [...runtimes.values()]
  }
  return runtime ? [runtime] : []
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
  const getSafetySnapshot = () => {
    const snapshots = gridRuntimes.map((item) => item.getSnapshot())
    const activeOrderCount = snapshots.reduce((total,
    snapshot) =>
      total + [...snapshot.levels.values()].reduce((count,
      level) =>
        count + level.orders.length,
        0),
        0)
    const submissionUnresolved = snapshots.some((snapshot) =>
      snapshot.submissionUnresolved === true)
    const fillReconciliationPendingCount = snapshots.reduce((total,
    snapshot) =>
      total + (snapshot.fillReconciliationPendingCount ?? 0),
      0)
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
  return Object.freeze({
    strategyId: StrategyId.GRID,
    beginShutdown: stop,
    waitUntilSafe: async () => {
      await stop()
      const snapshot = getSafetySnapshot()
      if (!snapshot.safeToShutdown) {
        throw new Error("Grid shutdown did not confirm terminal state for all owned orders")
      }
      return { ok: true,
      snapshot }
    },
    isSafeToShutdown: () => getSafetySnapshot().safeToShutdown,
    getSafetySnapshot,
  })
}
