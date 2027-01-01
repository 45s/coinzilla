import { createCheck, safeIdentity } from "./readiness-report-primitives.js"


function createRuntimeLifecycleCheck({ runtime, observedAt } = {}) {
  let status = "BLOCKED"
  let code = "RUNTIME_STATE_UNKNOWN"
  let message = "The runtime lifecycle state is not confirmed."
  if (runtime.stopping === true || ["STOPPING", "STOPPED"].includes(runtime.runtimeState)) {
    code = "RUNTIME_STOPPING"
    message = "Harvester is stopping; trading activation is prohibited."
  } else if (runtime.runtimeState === "RUNNING" || runtime.startupBoundary === true) {
    status = "PASS"
    code = "RUNTIME_ACTIVE"
    message = "The Harvester startup lifecycle is active."
  }
  return createCheck({
    id: "runtime.lifecycle",
    scope: "RUNTIME",
    status,
    code,
    message,
    expected: "An active Harvester lifecycle that is not stopping.",
    remediation: "Wait for a clean startup or inspect the original lifecycle failure.",
    observedAt,
    details: {
      runtimeState: runtime.runtimeState ?? "UNKNOWN",
      stopping: runtime.stopping === true,
      startupBoundary: runtime.startupBoundary === true,
      startupComplete: runtime.startupComplete === true,
    },
  })
}


function createConfigurationCheck({ runtime, inputs, observedAt } = {}) {
  const {configuration} = inputs
  if (!configuration && runtime.startupBoundary !== true) {
    return createCheck({
      id: "configuration.validation",
      scope: "RUNTIME",
      status: "NOT_APPLICABLE",
      code: "CONFIGURATION_NOT_IN_OPERATOR_SNAPSHOT",
      message: "Effective startup configuration was not included in this operator snapshot.",
      expected: "Configuration is validated during the startup boundary.",
      remediation: "Inspect startup diagnostics for the authoritative configuration result.",
      observedAt,
      blocksTrading: false,
    })
  }
  const {enabledMarkets} = configuration
  let valid = configuration.validated === true && Array.isArray(enabledMarkets)
  if (runtime.tradingEnabled === true && Array.isArray(enabledMarkets) && enabledMarkets.length === 0) {
    valid = false
  }
  let status = "BLOCKED"
  let code = "CONFIGURATION_NOT_VALIDATED"
  let message = "Required effective configuration evidence is unavailable."
  if (valid) {
    status = "PASS"
    code = "CONFIGURATION_VALIDATED"
    message = "Effective configuration and enabled-market selection were validated."
  }
  return createCheck({
    id: "configuration.validation",
    scope: "RUNTIME",
    status,
    code,
    message,
    expected: "Validated required settings, safety constraints and a consistent market selection.",
    remediation: "Correct the named configuration setting and restart; secret values are never included.",
    observedAt,
    details: {
      validated: configuration.validated === true,
      enabledMarketCount: Array.isArray(enabledMarkets) ? enabledMarkets.length : null,
    },
  })
}


function createBrokerConnectionCheck({ inputs, runtime, observedAt } = {}) {
  const {broker} = inputs
  if (!broker && runtime.startupBoundary !== true) {
    return createCheck({
      id: "broker.connection",
      scope: "ACCOUNT",
      status: "NOT_APPLICABLE",
      code: "BROKER_CONNECTION_NOT_IN_OPERATOR_SNAPSHOT",
      message: "Broker connection evidence was not included in this operator snapshot.",
      expected: "The execution BrokerPort is connected at startup.",
      remediation: "Inspect startup diagnostics for the authoritative BrokerPort connection result.",
      observedAt,
      blocksTrading: false,
    })
  }
  const connection = broker?.connection ?? {}
  const connected = broker?.connected === true
  let status = "BLOCKED"
  let code = "BROKER_NOT_CONNECTED"
  let message = "The execution BrokerPort connection is not confirmed."
  if (connected) {
    status = "PASS"
    code = "BROKER_CONNECTED"
    message = "The selected execution BrokerPort connection was established."
  }
  return createCheck({
    id: "broker.connection",
    scope: "ACCOUNT",
    status,
    code,
    message,
    expected: "The configured execution BrokerPort connection handshake completes successfully.",
    remediation: "Verify broker connectivity and inspect the original sanitized connection error.",
    observedAt,
    possibleCauses: connected ? [] : [
      "The provider adapter or exchange endpoint rejected the connection handshake.",
      "The network path or exchange API may be unavailable or timing out.",
    ],
    details: {
      connected,
      identity: safeIdentity(broker?.identity),
      startedAt: connection.startedAt ?? null,
      connectedAt: connection.connectedAt ?? null,
      elapsedMs: Number.isFinite(connection.elapsedMs) ? connection.elapsedMs : null,
      errorCode: connection.errorCode ?? null,
    },
  })
}

function getExchangeCapabilityValidationStatus({ required, validated }) {
  if (required.length === 0) {
    return "NOT_CONFIGURED"
  }
  return validated ? "PASS" : "FAIL"
}


function hasCompleteBrokerCapabilities({ capabilities, missing, exchangeRequired, exchangeValidated } = {}) {
  return capabilities?.validated === true &&
    Array.isArray(missing) &&
    missing.length === 0 &&
    (exchangeRequired.length === 0 || exchangeValidated)
}


function createBrokerCapabilitiesCheck({ inputs, runtime, observedAt } = {}) {
  const capabilities = inputs.broker?.capabilities
  if (!capabilities && runtime.startupBoundary !== true) {
    return createCheck({
      id: "broker.capabilities",
      scope: "ACCOUNT",
      status: "NOT_APPLICABLE",
      code: "BROKER_CAPABILITIES_NOT_IN_OPERATOR_SNAPSHOT",
      message: "BrokerPort capability evidence was not included in this operator snapshot.",
      expected: "Every method declared by BROKER_PORT_METHODS is available at startup.",
      remediation: "Inspect startup diagnostics for the authoritative BrokerPort capability result.",
      observedAt,
      blocksTrading: false,
    })
  }
  const missing = Array.isArray(capabilities?.missing) ? capabilities.missing : null
  const exchangeRequired = Array.isArray(capabilities?.exchangeRequired)
    ? capabilities.exchangeRequired
    : []
  const exchangeValidated = capabilities?.exchangeValidated === true
  const complete = hasCompleteBrokerCapabilities({
    capabilities,
    missing,
    exchangeRequired,
    exchangeValidated,
  })
  const status = complete ? "PASS" : "BLOCKED"
  const code = complete ? "BROKER_CAPABILITIES_VERIFIED" : "BROKER_CAPABILITIES_INCOMPLETE"
  const message = complete
    ? "The BrokerPort contract and configured provider capability requirements are available."
    : "One or more required BrokerPort methods or configured provider capabilities are unavailable."
  return createCheck({
    id: "broker.capabilities",
    scope: "ACCOUNT",
    status,
    code,
    message,
    expected: "Every method declared by BROKER_PORT_METHODS and every explicitly configured provider capability is available.",
    remediation: "Use a broker adapter implementing the application-owned BrokerPort contract and configure only supported provider capabilities.",
    observedAt,
    details: {
      required: Array.isArray(capabilities?.required) ? capabilities.required : [],
      missing,
      exchangeRequired,
      exchangeValidation: getExchangeCapabilityValidationStatus({
        required: exchangeRequired,
        validated: exchangeValidated,
      }),
      validationScope: "Structural BrokerPort methods and only explicitly configured provider capabilities; no broader exchange permissions are inferred.",
    },
  })
}


function getProcessRestorationCheckState(processState) {
  if (processState.storeConfigured !== true) {
    return {
      status: "NOT_APPLICABLE",
      code: "PROCESS_CONTINUITY_STORE_NOT_CONFIGURED",
      message: "No durable process-continuity store is configured; prior-process history is unknown.",
      remediation: "Configure the approved durable operational-state store if process continuity is required.",
    }
  }
  if (processState.recoveryEnabled === false) {
    return {
      status: "NOT_APPLICABLE",
      code: "PROCESS_RESTART_RECOVERY_DISABLED",
      message: processState.previousProcessStarted === true
        ? "Prior process history exists, but process restoration is disabled; the current process starts fresh after its own PREFLIGHT and treats prior-session orders/fills as external."
        : "Process-restart recovery is disabled by configuration.",
      remediation: "Do not restore prior-session state. Verify fresh account PREFLIGHT, current-process user-data readiness and the configured per-market external-order policy; unresolved ACCOUNT safety blockers remain blocking.",
    }
  }
  if (processState.previousProcessStarted === true && processState.restorationEnabled !== true) {
    return {
      status: "BLOCKED",
      code: "PROCESS_RESTART_RESTORATION_DISABLED",
      message: "A prior process session was detected. Runtime restoration remains disabled.",
      remediation: "Complete the approved restart and reconciliation procedure; this report never restores trading state.",
    }
  }
  if (processState.previousProcessStarted === false) {
    return {
      status: "NOT_APPLICABLE",
      code: "NO_PRIOR_PROCESS_SESSION",
      message: "The verified process ledger contains no prior process session.",
      remediation: "No process-restoration action is required.",
    }
  }
  return {
    status: "BLOCKED",
    code: "PROCESS_CONTINUITY_UNKNOWN",
    message: "The durable process ledger did not provide a definitive prior-process result.",
    remediation: "Inspect the durable process ledger and follow the approved recovery procedure.",
  }
}


function createProcessRestorationCheck({ inputs, runtime, observedAt } = {}) {
  const continuity = inputs.processContinuity
  if (!continuity && runtime.startupBoundary !== true) {
    return createCheck({
      id: "process.restoration",
      scope: "ACCOUNT",
      status: "NOT_APPLICABLE",
      code: "PROCESS_CONTINUITY_NOT_IN_OPERATOR_SNAPSHOT",
      message: "Prior-process continuity is a startup-only fact and is not re-inferred by this operator query.",
      expected: "Prior-process state is evaluated at the startup boundary.",
      remediation: "Inspect startup diagnostics for the authoritative process-ledger result.",
      observedAt,
      blocksTrading: false,
    })
  }
  const processState = continuity ?? {}
  const restorationState = getProcessRestorationCheckState(processState)
  return createCheck({
    id: "process.restoration",
    scope: "ACCOUNT",
    ...restorationState,
    expected: "When process recovery is disabled, a fresh process uses its own PREFLIGHT and current-process readiness; when recovery is enabled, prior process state must be accepted before trading.",
    observedAt,
    details: {
      storeConfigured: processState.storeConfigured === true,
      previousProcessStarted: processState.storeConfigured === true
        ? processState.previousProcessStarted ?? null
        : null,
      recoveryEnabled: typeof processState.recoveryEnabled === "boolean"
        ? processState.recoveryEnabled
        : null,
      restorationEnabled: processState.restorationEnabled === true,
    },
  })
}


export function createEngineSnapshotCheck({ readinessInputs, observedAt } = {}) {
  const enabledMarkets = readinessInputs.configuration?.enabledMarkets
  const configuredCount = Array.isArray(enabledMarkets) ? enabledMarkets.length : 0
  return createCheck({
    id: "engine.market-snapshots",
    scope: "RUNTIME",
    status: "BLOCKED",
    code: "ENGINE_MARKET_SNAPSHOT_UNAVAILABLE",
    message: "The engine did not provide the configured per-market readiness snapshots.",
    expected: "A successful engine operator snapshot for every configured market.",
    remediation: "Inspect engine startup and market snapshot diagnostics; trading activation remains closed.",
    observedAt,
    details: {
      configuredMarketCount: configuredCount,
    },
  })
}


export function createStartupFailureCheck({ startupFailure, observedAt } = {}) {
  const candidateCode = String(startupFailure.code ?? "")
  let safeCode = "HARVESTER_STARTUP_FAILED"
  if (/^[A-Z0-9_]{1,80}$/.test(candidateCode)) {
    safeCode = candidateCode
  }
  return createCheck({
    id: "startup.failure",
    scope: "RUNTIME",
    status: "BLOCKED",
    code: safeCode,
    message: `The ${startupFailure.component ?? "startup"} stage failed before readiness could be established.`,
    expected: "All required startup stages complete without an error.",
    remediation: "Resolve the original startup failure shown in the preceding Harvester diagnostic and retry startup.",
    observedAt,
    details: {
      component: startupFailure.component ?? "UNKNOWN",
    },
  })
}



export function createProcessReadinessChecks({ runtime, inputs, observedAt } = {}) {
  return [
    createRuntimeLifecycleCheck({
      runtime,
      observedAt,
    }),
    createConfigurationCheck({
      runtime,
      inputs,
      observedAt,
    }),
    createBrokerConnectionCheck({
      inputs,
      runtime,
      observedAt,
    }),
    createBrokerCapabilitiesCheck({
      inputs,
      runtime,
      observedAt,
    }),
    createProcessRestorationCheck({
      inputs,
      runtime,
      observedAt,
    }),
  ]
}

