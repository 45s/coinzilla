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

function sendScenarioWorkerMessage({ processLike, message } = {}) {
  if (typeof processLike.send !== "function") {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const send = processLike.send
    const complete = (error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    }
    try {
      if (send.length >= 4) {
        send.call(processLike, message, undefined, undefined, complete)
        return
      }
      Promise.resolve(send.call(processLike, message)).then(resolve, reject)
    } catch (error) {
      reject(error)
    }
  })
}

export async function startScenarioWorker({
  adapters,
  loadAdapters,
  processLike = process,
  installGuards = installScenarioWorkerGuards,
} = {}) {
  installGuards()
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
      send: (message) => sendScenarioWorkerMessage({
        processLike,
        message,
      }),
      disconnect: () => processLike.disconnect?.(),
    })
    processLike.on("message", handleWorkerMessage)
    await sendScenarioWorkerMessage({
      processLike,
      message: { type: "ready" },
    })
    return handleWorkerMessage
  } catch (error) {
    const failure = createBootstrapFailureMessage({ error })
    try {
      if (typeof processLike.send === "function") {
        await sendScenarioWorkerMessage({
          processLike,
          message: failure,
        })
      } else {
        processLike.disconnect?.()
      }
    } catch {
      processLike.disconnect?.()
    }
    return null
  }
}
