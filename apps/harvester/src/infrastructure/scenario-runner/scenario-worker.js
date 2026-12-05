import { installScenarioWorkerGuards } from "./scenario-worker-guards.js"
import { createScenarioWorkerDispatcher } from "./scenario-worker-dispatch.js"
import { createScenarioWorkerMessageHandler } from "./scenario-worker-message-handler.js"

function createBootstrapFailureMessage({ error }) {
  const errorCode = typeof error?.code === "string" ? error.code : undefined
  const errorOperation = typeof error?.operation === "string" ? error.operation : undefined
  const message = error instanceof Error ? error.message : "Scenario worker bootstrap failed"
  const diagnostic = [
    errorCode && !message.includes(errorCode) ? errorCode : null,
    message,
    errorOperation && !message.includes(errorOperation) ? `operation: ${errorOperation}` : null,
  ].filter(Boolean).join(": ")
  return {
    type: "bootstrap-failed",
    error: diagnostic,
    ...(errorCode === undefined ? {} : { errorCode }),
    ...(errorOperation === undefined ? {} : { errorOperation }),
  }
}

export async function startScenarioWorker({
  adapters,
  loadAdapters,
  processLike = process,
} = {}) {
  installScenarioWorkerGuards()
  try {
    if (loadAdapters !== undefined && typeof loadAdapters !== "function") {
      throw new TypeError("Scenario worker adapter loader must be a function")
    }
    const resolvedAdapters = typeof loadAdapters === "function"
      ? await loadAdapters()
      : adapters
    if (!Array.isArray(resolvedAdapters)) {
      throw new TypeError("Scenario worker requires an injected adapter list")
    }
    const dispatchScenarioWorkerRequest = createScenarioWorkerDispatcher({
      adapters: resolvedAdapters,
    })
    const handleWorkerMessage = createScenarioWorkerMessageHandler({
      dispatch: dispatchScenarioWorkerRequest,
      send: (message) => processLike.send?.(message),
      disconnect: () => processLike.disconnect?.(),
    })
    processLike.on("message", handleWorkerMessage)
    processLike.send?.({
      type: "ready",
    })
    return handleWorkerMessage
  } catch (error) {
    const failure = createBootstrapFailureMessage({ error })
    try {
      if (typeof processLike.send === "function") {
        processLike.send(failure)
      } else {
        processLike.disconnect?.()
      }
    } catch {
      processLike.disconnect?.()
    }
    return null
  }
}
