import { GridStats } from "../domain/grid-stats.js"

export function createGridRuntimeState(options = {}) {
  const {
    settings,
    submitLimitOrder,
    cancelOwnedOrders,
    isTradingReady,
    now = Date.now,
    wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve,
    milliseconds)),
    logger = { info() {},
    warn() {},
    error() {} },
  } = options
  if (!(settings?.levelsInfo instanceof Map)) {
    throw new TypeError("Grid settings are required")
  }
  if (typeof submitLimitOrder !== "function") {
    throw new TypeError("An ownership-aware submitLimitOrder port is required")
  }
  if (typeof cancelOwnedOrders !== "function") {
    throw new TypeError("An ownership-aware cancelOwnedOrders port is required")
  }
  if (typeof isTradingReady !== "function") {
    throw new TypeError("An authoritative isTradingReady port is required")
  }
  return {
    settings,
    submitLimitOrder,
    cancelOwnedOrders,
    isTradingReady,
    now,
    wait,
    logger,
    levelsInfo: settings.levelsInfo,
    processing: new Set(),
    inFlightSubmissions: new Set(),
    accumulatedFills: new Map(),
    seenFillIds: new Map(),
    pendingFilledOrders: new Map(),
    pendingFillReconciliation: new Set(),
    pendingFillIdsByOrder: new Map(),
    stats: new GridStats({ now }),
    currentPrice: 0,
    running: false,
    stopped: false,
    submissionUnresolved: false,
    startPromise: undefined,
  }
}
