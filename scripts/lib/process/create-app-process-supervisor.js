function resolveChildExitCode({ code, signal } = {}) {
  if (code !== null && code !== undefined) {
    return code
  }
  if (signal === "SIGINT") {
    return 130
  }
  if (signal === "SIGTERM") {
    return 143
  }
  return signal ? 1 : 0
}

function shouldOverrideShutdownExitCode({ code, exitCode, shutdownSignal } = {}) {
  const expectedSignalExitCode = shutdownSignal === "SIGINT"
    ? 130
    : shutdownSignal === "SIGTERM" ? 143 : null
  const childReportedFailure = code !== null && code !== undefined && code !== 0
  const childTerminatedUnexpectedly = shutdownSignal &&
    exitCode !== 0 && exitCode !== expectedSignalExitCode
  return childReportedFailure || childTerminatedUnexpectedly
}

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
  let shutdownSignal

  function stopChildren({ exitCode = 0, terminateChildren = true, signal } = {}) {
    if (stopping) {
      if (exitCode !== 0 && exitCode !== 130 && exitCode !== 143) {
        processRef.exitCode = exitCode
      }
      return
    }
    stopping = true
    shutdownSignal = signal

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
      signal,
    })
  }

  function handleChildExit({ code, signal, stopOnSuccessfulExit = false } = {}) {
    const exitCode = resolveChildExitCode({
      code,
      signal,
    })
    if (stopping) {
      if (shouldOverrideShutdownExitCode({ code, exitCode, shutdownSignal })) {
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
