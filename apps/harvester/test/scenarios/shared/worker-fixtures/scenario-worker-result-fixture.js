process.on("message", (message) => {
  if (message?.type !== "execute") {
    return
  }
  process.send?.({
    type: "started",
    runId: message.runId,
  })
  process.send?.({
    runId: message.runId,
    ok: true,
    output: {
      output: {
        source: "original",
        strategy: message.strategyId,
      },
    },
  })
  process.disconnect?.()
})

process.send?.({ type: "ready" })
