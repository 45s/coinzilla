/**
 * Coordinate shutdown signals and failure cleanup for the root app launcher.
 *
 * @param {object} options
 * @param {Map<string, import("node:child_process").ChildProcess>} options.children
 * @param {NodeJS.Process} [options.processRef]
 * @returns {{ stopChildren: (exitCode?: number) => void, handleSignal: (signal: NodeJS.Signals) => void }}
 */
export function createAppProcessSupervisor({
  children,
  processRef = process,
} = {}) {
  let stopping = false

  function stopChildren(exitCode = 0) {
    if (stopping) {
      return
    }
    stopping = true

    for (const child of children.values()) {
      if (child.exitCode === null && !child.killed) {
        child.kill("SIGTERM")
      }
    }

    processRef.exitCode = exitCode
  }

  function handleSignal(signal) {
    stopChildren(signal === "SIGINT" ? 130 : 143)
  }

  return Object.freeze({
    stopChildren,
    handleSignal,
    isStopping: () => stopping,
  })
}
