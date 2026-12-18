/**
 * Coordinate shutdown signals and failure cleanup for the root app launcher.
 *
 * @param {object} options
 * @param {Map<string, import("node:child_process").ChildProcess>} options.children
 * @param {NodeJS.Process} [options.processRef]
 * @returns {{
 *   stopChildren: (options?: { exitCode?: number, terminateChildren?: boolean }) => void,
 *   handleSignal: (signal: NodeJS.Signals) => void,
 *   handleChildExit: (options: { code: number|null, signal: NodeJS.Signals|null, stopOnSuccessfulExit?: boolean }) => void
 * }}
 */
export function createAppProcessSupervisor({
  children,
  processRef = process,
} = {}) {
  let stopping = false

  function stopChildren({ exitCode = 0, terminateChildren = true } = {}) {
    if (stopping) {
      if (processRef.exitCode === 130 && exitCode !== 0) {
        processRef.exitCode = exitCode
      }
      return
    }
    stopping = true

    if (terminateChildren) {
      for (const child of children.values()) {
        if (child.exitCode === null && !child.killed) {
          child.kill("SIGTERM")
        }
      }
    }

    processRef.exitCode = exitCode
  }

  function handleSignal(signal) {
    stopChildren({
      exitCode: signal === "SIGINT" ? 130 : 143,
      terminateChildren: signal !== "SIGINT",
    })
  }

  function handleChildExit({ code, signal, stopOnSuccessfulExit = false } = {}) {
    const exitCode = code ?? (signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : signal ? 1 : 0)
    if (stopping) {
      if (processRef.exitCode === 130 && exitCode !== 0) {
        processRef.exitCode = exitCode
      }
      return
    }
    if (exitCode !== 0 || stopOnSuccessfulExit) {
      stopChildren({ exitCode })
    }
  }

  return Object.freeze({
    stopChildren,
    handleSignal,
    handleChildExit,
  })
}
