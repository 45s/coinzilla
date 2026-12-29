import { StrategyId } from "../../../shared/domain/strategy-ids.js"

export function createClassicSpotGridShutdownParticipant({ runtime } = {}) {
  if (typeof runtime?.stop !== "function" || typeof runtime?.getSnapshot !== "function") {
    throw new TypeError("Classic Spot Grid shutdown participant requires its runtime")
  }
  let stopPromise
  const stop = () => {
    if (!stopPromise) {
      stopPromise = runtime.stop().catch((error) => {
        stopPromise = undefined
        throw error
      })
    }
    return stopPromise
  }
  const getSafetySnapshot = () => {
    const snapshot = runtime.getSnapshot()
    const activeOrders = [...snapshot.levels.values()].flatMap((level) => level.orders)
    return Object.freeze({
      strategyId: StrategyId.CLASSIC_SPOT_GRID,
      symbol: snapshot.symbol,
      stopped: snapshot.stopped,
      activeOrderCount: activeOrders.length,
      submissionUnresolved: snapshot.submissionUnresolved === true,
      fillReconciliationPendingCount: snapshot.fillReconciliationPendingCount ?? 0,
      safeToShutdown: snapshot.stopped === true && activeOrders.length === 0 &&
        snapshot.submissionUnresolved !== true && (snapshot.fillReconciliationPendingCount ?? 0) === 0,
    })
  }
  return Object.freeze({
    strategyId: StrategyId.CLASSIC_SPOT_GRID,
    beginShutdown: stop,
    waitUntilSafe: async () => {
      await stop()
      const snapshot = getSafetySnapshot()
      if (!snapshot.safeToShutdown) { throw new Error("Classic Spot Grid shutdown did not confirm terminal state for all owned orders") }
      return { ok: true, snapshot }
    },
    isSafeToShutdown: () => getSafetySnapshot().safeToShutdown,
    getSafetySnapshot,
  })
}
