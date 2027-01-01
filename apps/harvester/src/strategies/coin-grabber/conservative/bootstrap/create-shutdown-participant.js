import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { awaitWithShutdownSignal, throwIfShutdownAborted, updateStageDiagnostics, runStage } from "./shutdown/stage-execution.js"
import { drainUserData } from "./shutdown/user-data-drain.js"
import { CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS, MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITHOUT_SIGNAL, MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITH_SIGNAL } from "./shutdown/shutdown-limits.js"
import { createMarketSafetyError, secureMarket } from "./shutdown/market-safety.js"


export function createMarketFailure({ symbol,
  result } = {}) {
  let { blockers } = result
  if (!Array.isArray(blockers) || blockers.length === 0) {
    blockers = [result.error?.message ?? "MARKET_SAFETY_ASSESSMENT_FAILED"]
  }
  return {
    symbol,
    blockers,
    ...(result.marketSafetyDiagnostics === undefined
      ? {}
      : { marketSafetyDiagnostics: result.marketSafetyDiagnostics }),
    ...(result.shutdownSafetyRevision === undefined
      ? {}
      : { shutdownSafetyRevision: result.shutdownSafetyRevision }),
    ...(result.marketRevision === undefined
      ? {}
      : { marketRevision: result.marketRevision }),
    ...(result.failure === undefined
      ? {}
      : { failure: result.failure }),
  }
}


export const RETRYABLE_CONSERVATIVE_SHUTDOWN_FAILURE_PREFIXES = Object.freeze([
  "OWNED_ORDER_RECONCILIATION:",
  "OWNED_BUY_CANCELLATION:",
  "FINAL_OWNED_ORDER_RECONCILIATION:",
  "POST_RECOVERY_OWNED_ORDER_RECONCILIATION:",
  "RECOVERY_SELL_COVERAGE:LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
  "LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
  "LATE_MARKET_PRICE_INVALIDATED_RECOVERY_COVERAGE",
  "LATE_MARKET_PRICE_EVIDENCE",
])


export const RETRYABLE_CONSERVATIVE_SHUTDOWN_DERIVED_BLOCKERS = Object.freeze([
  "ORDER_OR_FILL_RECONCILIATION_INCOMPLETE",
  "RECOVERY_SELL_COVERAGE_UNVERIFIED",
])


export function isRetryableConservativeShutdownFailure({ failedMarkets } = {}) {
  if (!Array.isArray(failedMarkets) || failedMarkets.length === 0) {
    return false
  }
  const isRetryableRecoveryPriceRefreshFailure = (blocker) =>
    typeof blocker === "string" &&
    (
      blocker.startsWith("RECOVERY_SELL_RECONCILIATION:SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE:MARKET_PRICE_REFRESH_TIMEOUT:") ||
      blocker.startsWith("RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_TIMEOUT:")
    ) &&
    blocker.includes(":retryable=true")
  const isNonRetryableRecoveryCoverageRefreshFailure = (blocker) =>
    typeof blocker === "string" &&
    (blocker === "RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_ABORTED" ||
      blocker.startsWith("RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_ABORTED:"))
  const isRetryableStageFailure = (blocker) =>
    typeof blocker === "string" &&
    !isNonRetryableRecoveryCoverageRefreshFailure(blocker) &&
    (
      RETRYABLE_CONSERVATIVE_SHUTDOWN_FAILURE_PREFIXES.some((prefix) =>
        blocker.startsWith(prefix)
      ) ||
      isRetryableRecoveryPriceRefreshFailure(blocker)
    )
  return failedMarkets.every(({ blockers }) => {
    if (!Array.isArray(blockers) || blockers.length === 0) {
      return false
    }
    const hasRetryableStageFailure = blockers.some(isRetryableStageFailure)
    return hasRetryableStageFailure && blockers.every((blocker) =>
      isRetryableStageFailure(blocker) ||
      RETRYABLE_CONSERVATIVE_SHUTDOWN_DERIVED_BLOCKERS.includes(blocker)
    )
  })
}


export function throwIfConservativeShutdownFailureCannotRetry({ failedMarkets } = {}) {
  if (failedMarkets.length > 0 &&
      !isRetryableConservativeShutdownFailure({ failedMarkets })) {
    throwForUnsafeConservativeMarkets({ failedMarkets })
  }
}


export function throwForUnsafeConservativeMarkets({ failedMarkets } = {}) {
  if (failedMarkets.length === 0) {
    return
  }
  const blockerSummary = failedMarkets.map(({ symbol,
    blockers }) =>
    `${symbol}: ${blockers.join(", ")}`).join("; ")
  const error = new AggregateError(
    failedMarkets.map(({ symbol,
      blockers }) =>
      createMarketSafetyError({
        symbol,
        blockers,
      })),
    `Conservative shutdown safety could not be proven for every market: ${blockerSummary}`,
  )
  error.code = "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN"
  error.shutdownDiagnostics = Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    markets: Object.freeze(failedMarkets),
  })
  throw error
}


export async function secureUnsafeMarket({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  symbol,
  initialDrainBlockers,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  try {
    throwIfShutdownAborted(signal)
    const result = await secureMarket({
      engine,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      symbol,
      initialDrainBlockers,
      signal,
      stageDiagnostics,
      getPriceRefreshTimeoutMs,
    })
    return {
      symbol,
      result,
    }
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return {
      symbol,
      result: {
        ok: false,
        blockers: [error?.code ?? error?.message ?? "MARKET_SAFETY_ASSESSMENT_FAILED"],
        error,
      },
    }
  }
}


export async function secureUnsafeMarkets({
  engine,
  snapshot,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  initialDrainBlockers,
  forceAllMarkets = false,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const unsafeMarkets = initialDrainBlockers.length > 0 || forceAllMarkets
    ? snapshot.markets
    : snapshot.markets.filter((market) => market.status !== "SAFE_TO_SHUTDOWN")
  const results = await Promise.all(unsafeMarkets.map(({ symbol }) => secureUnsafeMarket({
    engine,
    eventPublisher,
    drainUserDataEvents,
    getShutdownBlockers,
    logger,
    symbol,
    initialDrainBlockers,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })))
  const failedMarkets = results
    .filter(({ result }) => result.ok !== true)
    .map(({ symbol,
      result }) => createMarketFailure({
      symbol,
      result,
    }))
  return {
    snapshot: engine.getShutdownSafetySnapshot(),
    failedMarkets,
  }
}


export function createSafetyReevaluationLimitFailures({ snapshot } = {}) {
  return snapshot.markets
    .filter((market) => market.status !== "SAFE_TO_SHUTDOWN")
    .map(({ symbol }) => ({
      symbol,
      blockers: [
        `SHUTDOWN_SAFETY_REEVALUATION_LIMIT_EXCEEDED:${MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITHOUT_SIGNAL}`,
      ],
    }))
}



export async function prepareConservativeShutdown({
  engine,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
} = {}) {
  throwIfShutdownAborted(signal)
  const initialCancellationBlockers = await runStage({
    stage: "INITIAL_OWNED_BUY_CANCELLATION",
    operation: () => engine.cancelOwnedBuysForShutdown(),
    signal,
    symbol: "*",
    stageDiagnostics,
  })
  const initialDrainBlockers = await drainUserData({
    drainUserDataEvents,
    signal,
    symbol: "*",
    stageDiagnostics,
  })
  throwIfShutdownAborted(signal)
  return {
    initialCancellationBlockers,
    initialDrainBlockers,
  }
}


export async function waitForConservativeMarkets({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  signal,
  stageDiagnostics = new Map(),
  getPriceRefreshTimeoutMs = () => CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
} = {}) {
  const {
    initialCancellationBlockers,
    initialDrainBlockers,
  } = await prepareConservativeShutdown({
    engine,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
  })
  let snapshot = engine.getShutdownSafetySnapshot()
  let failedMarkets = []
  // Both direct and signal-driven proof use a finite pass budget. The coordinator's
  // shared deadline remains an outer time bound, not permission to repeat transient
  // failures indefinitely. Exhaustion fails closed with the last market evidence.
  const maxPasses = signal
    ? MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITH_SIGNAL
    : MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITHOUT_SIGNAL
  for (let pass = 0; pass < maxPasses; pass += 1) {
    throwIfShutdownAborted(signal)
    const result = await secureUnsafeMarkets({
      engine,
      snapshot,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      initialDrainBlockers,
      forceAllMarkets: initialCancellationBlockers.length > 0 && pass === 0,
      signal,
      stageDiagnostics,
      getPriceRefreshTimeoutMs,
    })
    ;({ snapshot,
      failedMarkets } = result)
    throwIfShutdownAborted(signal)
    throwIfConservativeShutdownFailureCannotRetry({ failedMarkets })
    if (failedMarkets.length === 0 &&
        snapshot.markets.every((market) => market.status === "SAFE_TO_SHUTDOWN")) {
      return {
        ok: true,
        data: {
          markets: snapshot.markets,
          revision: snapshot.revision,
        },
      }
    }
  }
  return throwForUnsafeConservativeMarkets({
    failedMarkets: failedMarkets.length > 0
      ? failedMarkets
      : createSafetyReevaluationLimitFailures({ snapshot }),
  })
}


export async function waitForShutdownGate({ engine, signal, stageDiagnostics } = {}) {
  if (typeof engine.waitForShutdownGate !== "function") {
    return
  }
  const stage = "WAIT_FOR_SHUTDOWN_GATE"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol: "*",
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
    await awaitWithShutdownSignal({
      operation: () => engine.waitForShutdownGate(),
      signal,
    })
    throwIfShutdownAborted(signal)
    updateStageDiagnostics({
      stageDiagnostics,
      symbol: "*",
      stage,
      status: "COMPLETED",
    })
  } catch (error) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol: "*",
      stage,
      status: signal?.aborted ? "ABORTED" : "FAILED",
      error: signal?.reason ?? error,
    })
    throw error
  }
}


/**
 * Conservative owns BUY cancellation, fill/commission reconciliation and
 * recovery SELL coverage. The application coordinator only waits for this proof.
 */
export function createWaitUntilSafe({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  stageDiagnostics,
  now = Date.now,
} = {}) {
  return async function waitUntilSafe({
    signal,
    timeoutMs = CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
    now: participantNow = now,
  } = {}) {
    const deadlineAt = participantNow() + timeoutMs
    const getPriceRefreshTimeoutMs = () => Math.max(1, deadlineAt - participantNow())
    await waitForShutdownGate({
      engine,
      signal,
      stageDiagnostics,
    })
    throwIfShutdownAborted(signal)
    return waitForConservativeMarkets({
      engine,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      signal,
      stageDiagnostics,
      getPriceRefreshTimeoutMs,
    })
  }
}


export function createConservativeSafetySnapshot({ engine,
  stageDiagnostics } = {}) {
  const snapshot = engine.getShutdownSafetySnapshot()
  const orders = typeof engine.getOrders === "function" ? engine.getOrders() : []
  return Object.freeze({
    ...snapshot,
    strategyId: StrategyId.COIN_GRABBER,
    markets: Object.freeze(snapshot.markets.map((market) => {
      const marketStages = stageDiagnostics.get(market.symbol) ?? {}
      const globalStages = stageDiagnostics.get("*") ?? {}
      const pendingOrders = orders
        .filter((order) =>
          order.market?.symbol === market.symbol &&
          ["PENDING", "UNKNOWN", "OPEN", "PARTIALLY_FILLED", "NEW", "PARTIAL"].includes(order.status))
        .map((order) => Object.freeze({
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId ?? null,
          side: order.side,
          status: order.status,
          remainingQuantity: order.remainingQuantity?.amount ?? null,
        }))
      return Object.freeze({
        ...market,
        lastSuccessfulStep: marketStages.lastSuccessfulStep ?? globalStages.lastSuccessfulStep ?? null,
        currentOperation: marketStages.currentOperation ?? globalStages.currentOperation ?? null,
        operationStatus: marketStages.operationStatus ?? globalStages.operationStatus ?? null,
        missingEvidence: Object.freeze([...market.blockers]),
        marketSafetyDiagnostics: market.diagnostics ?? null,
        pendingOrders: Object.freeze(pendingOrders),
        nestedError: marketStages.lastError ?? globalStages.lastError ?? null,
      })
    })),
  })
}


export function createConservativeShutdownParticipant({
  engine,
  eventPublisher,
  drainUserDataEvents = async () => {},
  getShutdownBlockers = () => [],
  logger,
  shutdownCorrelationId,
  now = Date.now,
} = {}) {
  if (!engine) {
    throw new TypeError("Conservative shutdown participant requires its trading engine")
  }
  const stageDiagnostics = new Map()
  stageDiagnostics.logger = logger
  stageDiagnostics.shutdownCorrelationId = shutdownCorrelationId ?? null
  stageDiagnostics.startedAt = new Map()
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    beginShutdown: () => engine.beginShutdown(),
    waitUntilSafe: createWaitUntilSafe({
      engine,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      stageDiagnostics,
      now,
    }),
    isSafeToShutdown: () => engine.getShutdownSafetySnapshot().markets
      .every((market) => market.status === "SAFE_TO_SHUTDOWN"),
    getSafetySnapshot: () => createConservativeSafetySnapshot({
      engine,
      stageDiagnostics,
    }),
  })
}
