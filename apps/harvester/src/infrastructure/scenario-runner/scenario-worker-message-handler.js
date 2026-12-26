function createWorkerFailureMessage({ request, error } = {}) {
  return {
    runId: request.runId,
    ok: false,
    error: error instanceof Error ? error.message : "Scenario worker failed",
    ...(typeof error?.name === "string" && error.name !== "Error"
      ? { errorName: error.name }
      : {}),
    ...(typeof error?.code === "string" ? { errorCode: error.code } : {}),
    ...(typeof error?.operation === "string" ? { errorOperation: error.operation } : {}),
  }
}

export function createScenarioWorkerMessageHandler({ dispatch, send, disconnect }) {
  if (typeof dispatch !== "function" || typeof send !== "function") {
    throw new TypeError("Scenario worker message handler requires dispatch and send functions")
  }
  let activeExecution = null
  async function execute(request) {
    const controller = new AbortController()
    const execution = {
      runId: request.runId,
      controller,
    }
    activeExecution = execution
    try {
      await send({
        type: "started",
        runId: request.runId,
      })
      const output = await dispatch({
        request,
        signal: controller.signal,
      })
      if (controller.signal.aborted) {
        throw new Error("Scenario worker was cancelled")
      }
      await send({
        runId: request.runId,
        ok: true,
        output,
      })
    } catch (error) {
      try {
        await send(createWorkerFailureMessage({
          request,
          error,
        }))
      } catch {
        // A failed IPC transport must not become an unhandled worker rejection.
      }
    } finally {
      if (activeExecution === execution) {
        activeExecution = null
      }
      await disconnect?.()
    }
  }
  return function handleMessage(message) {
    if (message?.type === "cancel") {
      if (activeExecution?.runId === message.runId) {
        activeExecution.controller.abort()
      }
      return Promise.resolve()
    }
    if (message?.type === "execute" && !activeExecution) {
      return execute(message)
    }
    return Promise.resolve()
  }
}
