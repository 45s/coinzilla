import { drainUserDataQueue } from "./drain-user-data.js"

function getResultErrors({ result, fallbackMessage }) {
  if (Array.isArray(result)) {
    return result
  }
  if (result?.ok === false) {
    return result.errors?.length > 0 ? result.errors : [new Error(fallbackMessage)]
  }
  return []
}
function getSettledMarketTaskErrors({ results, fallbackMessage }) {
  return results.flatMap((entry) => {
    if (entry.status === "rejected") {
      return [entry.reason ?? new Error(fallbackMessage)]
    }
    if (entry.status === "fulfilled") {
      return getResultErrors({
        result: entry.value,
        fallbackMessage,
      })
    }
    return [new Error(fallbackMessage)]
  })
}
async function drainAcceptedMarketWork({
  context,
  marketPhase,
  userDataPhase,
} = {}) {
  // Subscription callbacks register their latest task synchronously. The
  // engine serializes price and book transitions, so each latest task covers
  // all earlier accepted tasks from that stream.
  const pendingMarketTasks = [...context.marketPriceIntake.values()]
    .flatMap(({ latestWebSocketPriceTask, latestWebSocketBookTask }) => [
      latestWebSocketPriceTask,
      latestWebSocketBookTask,
    ])
    .filter(Boolean)
  const marketWorkResult = await context.failureRecorder.runPhaseSafely({
    phase: marketPhase,
    operation: () => Promise.allSettled(pendingMarketTasks),
    stage: marketPhase,
    message: "Shutdown market-work drain failed",
    auditReason: "MARKET_WORK_DRAIN_FAILED",
    isFailure: (results) => getSettledMarketTaskErrors({
      results,
      fallbackMessage: "Shutdown market-work drain failed",
    }).length > 0,
  })
  const marketWorkErrors = Array.isArray(marketWorkResult)
    ? getSettledMarketTaskErrors({
      results: marketWorkResult,
      fallbackMessage: "Shutdown market-work drain failed",
    })
    : getResultErrors({
      result: marketWorkResult,
      fallbackMessage: "Shutdown market-work drain failed",
    })

  // Market tasks can submit recovery SELLs and enqueue their acknowledgements/fills.
  // Keep user-data intake connected and drain its queue to a stable generation.
  const userDataDrainResult = await context.failureRecorder.runPhaseSafely({
    phase: userDataPhase,
    operation: () => drainUserDataQueue(context),
    stage: userDataPhase,
    message: "Shutdown user-data drain failed",
    auditReason: "USER_DATA_DRAIN_FAILED",
  })
  const userDataDrainErrors = getResultErrors({
    result: userDataDrainResult,
    fallbackMessage: "Shutdown user-data drain failed",
  })

  return [...marketWorkErrors, ...userDataDrainErrors]
}

export { drainAcceptedMarketWork }
