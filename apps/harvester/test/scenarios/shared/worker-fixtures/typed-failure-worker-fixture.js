process.on("message", (request) => {
  if (request?.type !== "execute") {
    return
  }
  process.send?.({
    type: "started",
    runId: request.runId,
  })
  process.send?.({
    runId: request.runId,
    ok: false,
    error: "NOT_ALLOWED_IN_HSR: broker mutation blocked",
    errorName: "HsrBrokerOperationBlockedError",
    errorCode: "NOT_ALLOWED_IN_HSR",
    errorOperation: "cancelOrder",
  })
  process.disconnect?.()
})

process.send?.({ type: "ready" })
