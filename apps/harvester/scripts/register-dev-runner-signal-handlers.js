/**
 * Register persistent signal handlers for the Harvester DEV runner.
 *
 * A failed shutdown must remain retryable: a later signal is forwarded to the
 * child after its previous shutdown attempt has settled.
 *
 * @param {{ processRef: NodeJS.Process, handleSignal: (signal: NodeJS.Signals) => void }} options
 * @returns {() => void} Idempotent listener cleanup.
 */
export function registerDevRunnerSignalHandlers({ processRef, handleSignal } = {}) {
  const onSigint = () => handleSignal("SIGINT")
  const onSigterm = () => handleSignal("SIGTERM")
  processRef.on("SIGINT", onSigint)
  processRef.on("SIGTERM", onSigterm)
  let registered = true
  return () => {
    if (!registered) {
      return
    }
    registered = false
    processRef.removeListener("SIGINT", onSigint)
    processRef.removeListener("SIGTERM", onSigterm)
  }
}
