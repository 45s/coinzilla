function createShutdownBlocker({ dependencies, order, symbol }) {
  if (dependencies?.isStopping?.() !== true) {
    return null
  }
  return {
    allowed: false,
    reason: "SHUTDOWN_IN_PROGRESS",
    explanation: `REASON: ${order.side} Grid submission blocked because Harvester shutdown is in progress for ${symbol}.`,
    details: { symbol },
  }
}

export function createGridSubmissionPolicy() {
  return Object.freeze({
    isRecoverySell: () => false,
    getShutdownSubmissionBlocker: createShutdownBlocker,
  })
}
