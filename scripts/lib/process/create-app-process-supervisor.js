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
  let expectedSignalExitCode = null
  if (shutdownSignal === "SIGINT") {
    expectedSignalExitCode = 130
  } else if (shutdownSignal === "SIGTERM") {
    expectedSignalExitCode = 143
  }
  const childReportedFailure = code !== null && code !== undefined && code !== 0
  const childTerminatedUnexpectedly = Boolean(shutdownSignal &&
    exitCode !== 0 && exitCode !== expectedSignalExitCode)
  return childReportedFailure || childTerminatedUnexpectedly
}

function emitSupervisorDiagnostic({ onDiagnostic, diagnosticEvent, fields = {} } = {}) {
  try {
    onDiagnostic?.({
      diagnosticArea: "ROOT_APP_PROCESS_SUPERVISOR",
      diagnosticEvent,
      ...fields,
    })
  } catch {
    // Diagnostics must never interrupt child supervision or shutdown.
  }
}

function terminateChildProcesses({ children, processRef, onDiagnostic } = {}) {
  for (const [childName, child] of children.entries()) {
    if (child.exitCode !== null || child.killed) {
      continue
    }
    let sent = false
    let failure
    try {
      sent = child.kill("SIGTERM")
    } catch (error) {
      failure = error
      processRef.exitCode = 1
    }
    emitSupervisorDiagnostic({
      onDiagnostic,
      diagnosticEvent: failure ? "CHILD_TERMINATION_FAILED" : "CHILD_TERMINATION_REQUESTED",
      fields: {
        childName,
        signal: "SIGTERM",
        sent,
        ...(failure ? {
          failureName: failure.name ?? "Error",
          failureMessage: failure.message ?? String(failure),
        } : {}),
      },
    })
  }
}

function createStopChildrenHandler({ children, processRef, state, onDiagnostic } = {}) {
  return ({ exitCode = 0, terminateChildren = true, signal } = {}) => {
    emitSupervisorDiagnostic({
      onDiagnostic,
      diagnosticEvent: state.stopping
        ? "SUPERVISOR_STOP_ALREADY_ACTIVE"
        : "SUPERVISOR_STOP_REQUESTED",
      fields: {
        exitCode,
        terminateChildren,
        signal: signal ?? null,
      },
    })
    if (state.stopping) {
      if (exitCode !== 0 && exitCode !== 130 && exitCode !== 143) {
        processRef.exitCode = exitCode
      }
      return
    }
    state.stopping = true
    state.shutdownSignal = signal
    if (terminateChildren) {
      terminateChildProcesses({
        children,
        processRef,
        onDiagnostic,
      })
    }
    processRef.exitCode = processRef.exitCode === 1 ? 1 : exitCode
  }
}

function createSignalHandler({ children, onDiagnostic, stopChildren } = {}) {
  return function handleSignal(signal) {
    emitSupervisorDiagnostic({
      onDiagnostic,
      diagnosticEvent: "LAUNCHER_SIGNAL_RECEIVED",
      fields: {
        signal,
        activeChildren: [...children.keys()],
      },
    })
    stopChildren({
      exitCode: signal === "SIGINT" ? 130 : 143,
      terminateChildren: signal !== "SIGINT",
      signal,
    })
  }
}

function createChildExitHandler({ onDiagnostic,
  processRef,
  state,
  stopChildren } = {}) {
  return function handleChildExit({ childName, code, signal, stopOnSuccessfulExit = false } = {}) {
    const exitCode = resolveChildExitCode({
      code,
      signal,
    })
    emitSupervisorDiagnostic({
      onDiagnostic,
      diagnosticEvent: "CHILD_EXIT_OBSERVED",
      fields: {
        childName: childName ?? null,
        code,
        signal,
        resolvedExitCode: exitCode,
        stopping: state.stopping,
      },
    })
    if (state.stopping) {
      const overridesShutdownStatus = shouldOverrideShutdownExitCode({
        code,
        exitCode,
        shutdownSignal: state.shutdownSignal,
      })
      if (overridesShutdownStatus) {
        processRef.exitCode = exitCode
      }
      emitSupervisorDiagnostic({
        onDiagnostic,
        diagnosticEvent: overridesShutdownStatus
          ? "CHILD_EXIT_OVERRIDES_SHUTDOWN_STATUS"
          : "CHILD_EXIT_DURING_SHUTDOWN",
        fields: {
          childName: childName ?? null,
          code,
          signal,
          resolvedExitCode: exitCode,
          shutdownSignal: state.shutdownSignal,
        },
      })
      return
    }
    if (exitCode !== 0 || stopOnSuccessfulExit) {
      stopChildren({ exitCode })
    }
  }
}

/**
 * Coordinate shutdown signals and failure cleanup for the root app launcher.
 *
 * @param {object} options
 * @param {Map<string, import("node:child_process").ChildProcess>} options.children
 * @param {NodeJS.Process} [options.processRef]
 * @returns {{
 *   stopChildren: (options?: { exitCode?: number, terminateChildren?: boolean, signal?: NodeJS.Signals }) => void,
 *   handleSignal: (signal: NodeJS.Signals) => void,
 *   handleChildExit: (options: { childName?: string, code: number|null, signal: NodeJS.Signals|null, stopOnSuccessfulExit?: boolean }) => void
 * }}
 */
export function createAppProcessSupervisor({
  children,
  processRef = process,
  onDiagnostic,
} = {}) {
  const state = {
    stopping: false,
    shutdownSignal: undefined,
  }
  const stopChildren = createStopChildrenHandler({
    children,
    processRef,
    state,
    onDiagnostic,
  })

  const handleSignal = createSignalHandler({
    children,
    onDiagnostic,
    stopChildren,
  })
  const handleChildExit = createChildExitHandler({
    onDiagnostic,
    processRef,
    state,
    stopChildren,
  })

  return Object.freeze({
    stopChildren,
    handleSignal,
    handleChildExit,
  })
}
