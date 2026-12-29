import { createGridRuntimeState,
restoreGridRuntimeOrders } from "./runtime-state.js"
import { createGridOrderManager } from "./create-order-manager.js"
import { createGridFillManager } from "./create-fill-manager.js"
import { createGridMarketManager } from "./create-market-manager.js"
import { createGridShutdownManager } from "./create-shutdown-manager.js"

function createGridSnapshot(context) {
  const levels = new Map([...context.levelsInfo].map(([price,
  level]) => [price,
  {
    buyPrice: level.buyPrice,
    sellPrice: level.sellPrice,
    orders: level.orders.map((order) => ({ ...order })),
  }]))
  return Object.freeze({
    symbol: context.settings.symbol,
    currentPrice: context.currentPrice,
    running: context.running,
    stopped: context.stopped,
    stopping: context.stopping,
    submissionUnresolved: context.submissionUnresolved,
    unresolvedSubmissionOrder: context.unresolvedSubmissionOrder,
    pendingFillReconciliation: [...context.pendingFillReconciliation],
    pendingFilledOrderIds: [...context.pendingFilledOrders.keys()],
    fillReconciliationPendingCount: context.pendingFillReconciliation.size,
    levels,
    stats: context.stats.value,
  })
}

export function createGridRuntime(options = {}) {
  const context = createGridRuntimeState(options)
  const hostIsTradingReady = context.isTradingReady
  context.isTradingReady = (request) => context.stopping !== true && hostIsTradingReady(request)
  const { placeOrder } = createGridOrderManager({ context })
  const fillManager = createGridFillManager({ context,
  placeOrder })
  const marketManager = createGridMarketManager({
    context,
    placeOrder,
    processPendingFilledOrders: fillManager.processPendingFilledOrders,
  })
  const shutdown = createGridShutdownManager({ context })
  async function stop() {
    if (context.stopped) {
      return {
        stopped: true,
        alreadyStopped: true,
      }
    }
    context.stopping = true
    const result = await shutdown.stop()
    context.stopped = true
    context.stopping = false
    return result
  }
  return Object.freeze({
    start: marketManager.start,
    stop,
    observePrice: marketManager.observePrice,
    observeOrder: fillManager.observeOrder,
    getSnapshot: () => createGridSnapshot(context),
    restoreOwnedOrders: (orders) => restoreGridRuntimeOrders({
      context,
      orders,
    }),
    setRestoring: (restoring) => {
      context.restoring = restoring === true
    },
    confirmSubmissionReconciled: () => {
      context.submissionUnresolved = false
      context.unresolvedSubmissionOrder = undefined
    },
  })
}
