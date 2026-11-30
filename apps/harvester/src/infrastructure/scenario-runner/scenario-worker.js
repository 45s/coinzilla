import { installScenarioWorkerGuards } from "./scenario-worker-guards.js"
import { createScenarioWorkerDispatcher } from "./scenario-worker-dispatch.js"
import { createScenarioWorkerMessageHandler } from "./scenario-worker-message-handler.js"

export function startScenarioWorker({
  adapters,
  processLike = process,
} = {}) {
  if (!Array.isArray(adapters)) {
    throw new TypeError("Scenario worker requires an injected adapter list")
  }
  installScenarioWorkerGuards()
  const dispatchScenarioWorkerRequest = createScenarioWorkerDispatcher({
    adapters,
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
}
