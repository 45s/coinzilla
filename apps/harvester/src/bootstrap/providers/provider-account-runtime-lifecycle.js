function collectRuntimeStopErrors({
  result,
  providerInstanceId,
  operation,
}) {
  if (result?.ok === true) {
    return []
  }
  if (Array.isArray(result?.errors) && result.errors.length > 0) {
    return result.errors
  }
  return [new Error(
    `Provider account ${providerInstanceId} ${operation} did not complete successfully`,
  )]
}

function collectProcessLockReleaseErrors({
  result,
  providerInstanceId,
}) {
  if (
    result?.ok === true &&
    (result?.released === true ||
      (result?.released === false && result?.alreadyReleased === true))
  ) {
    return []
  }
  if (Array.isArray(result?.errors) && result.errors.length > 0) {
    return result.errors
  }
  return [new Error(`Provider account ${providerInstanceId} process-lock release was not confirmed`)]
}

async function stopOneStartedAccount({ entry }) {
  if (!entry.runtimeStopped) {
    try {
      const result = await entry.runtime.stop?.()
      const stopErrors = collectRuntimeStopErrors({
        result,
        providerInstanceId: entry.provider.providerInstanceId,
        operation: "runtime stop",
      })
      if (stopErrors.length > 0) {
        return stopErrors
      }
      if (result.status !== "STOPPED") {
        return [new Error(
          `Provider account ${entry.provider.providerInstanceId} did not confirm STOPPED status`,
        )]
      }
      entry.durableProcessStopAcknowledged =
        result?.data?.durableProcessStopAcknowledged === true
      entry.runtimeStopped = true
    } catch (error) {
      return [error]
    }
  }
  if (
    !entry.marketDataStopped &&
    typeof entry.runtime.stopMarketData === "function"
  ) {
    try {
      const result = await entry.runtime.stopMarketData()
      const stopErrors = collectRuntimeStopErrors({
        result,
        providerInstanceId: entry.provider.providerInstanceId,
        operation: "market-data stop",
      })
      if (stopErrors.length > 0) {
        return stopErrors
      }
      entry.marketDataStopped = true
    } catch (error) {
      return [error]
    }
  }
  // Active account locks remain held until the outer process cleanup completes.
  return []
}

async function stopStartedAccounts({ startedAccounts }) {
  const errors = []
  for (const entry of [...startedAccounts].reverse()) {
    errors.push(...await stopOneStartedAccount({ entry }))
  }
  return errors
}

async function stopMultiAccountRuntime({ startedAccounts }) {
  const errors = await stopStartedAccounts({ startedAccounts })
  if (errors.length > 0) {
    return {
      ok: false,
      errors,
    }
  }
  const durableProcessStopAcknowledged = startedAccounts.every((entry) =>
    entry.durableProcessStopAcknowledged === true)
  return {
    ok: true,
    status: "STOPPED",
    stopped: true,
    data: {
      durableProcessStopAcknowledged,
    },
  }
}

export function createMultiAccountRuntime({
  appConfig,
  startedAccounts,
  failedAccounts,
}) {
  const stop = () => stopMultiAccountRuntime({ startedAccounts })
  const primary = startedAccounts[0].runtime
  const providerAccounts = Object.freeze(startedAccounts.map(({ provider, runtime, executionEnabled }) => Object.freeze({
    providerInstanceId: provider.providerInstanceId,
    providerType: provider.providerType,
    accountId: provider.accountId,
    environment: provider.environment,
    required: provider.required !== false,
    executionEnabled: executionEnabled !== false,
    executionSymbols: Object.freeze([...(runtime.executionSymbols ?? [])]),
    executionRoutes: Object.freeze([...(runtime.executionRoutes ?? [])]),
    marketDataSources: Object.freeze({ ...(runtime.marketDataSources ?? {}) }),
    marketDataProviderTypes: Object.freeze({ ...(runtime.marketDataProviderTypes ?? {}) }),
    marketDataProviderIdentities: Object.freeze({ ...(runtime.marketDataProviderIdentities ?? {}) }),
  })))
  const subscriptions = Object.freeze([...new Set(
    startedAccounts.flatMap(({ runtime }) => runtime.subscriptions ?? []),
  )])
  return Object.freeze({
    appConfig,
    account: primary.account ?? providerAccounts[0],
    providerAccounts,
    accountRuntimes: Object.freeze(startedAccounts.map(({ runtime }) => runtime)),
    failedAccounts: Object.freeze(failedAccounts),
    brokerName: providerAccounts.length === 1 ? providerAccounts[0].providerType : "multiple",
    environment: primary.environment,
    tradingMode: providerAccounts[0].environment,
    tradingEnabled: startedAccounts.some(({ runtime, executionEnabled }) =>
      runtime.tradingEnabled === true && runtime.executionEnabled !== false && executionEnabled !== false),
    strategyMode: primary.strategyMode ?? "conservative",
    connected: startedAccounts.every(({ runtime }) => runtime.connected !== false),
    subscriptions,
    get userDataReady() {
      return startedAccounts.every(({ runtime }) => runtime.userDataReady === true)
    },
    stop,
  })
}

async function retainFailedAccountLock({
  provider,
  retainProviderLock,
}) {
  if (typeof retainProviderLock !== "function") {
    return []
  }
  try {
    const result = await retainProviderLock(provider.providerInstanceId)
    if (result?.ok === true) {
      return []
    }
    if (Array.isArray(result?.errors) && result.errors.length > 0) {
      return result.errors
    }
    return [new Error(`Provider account ${provider.providerInstanceId} process-lock retention was not confirmed`)]
  } catch (error) {
    return [error]
  }
}

async function releaseFailedAccountLock({
  provider,
  releaseProviderLock,
}) {
  if (typeof releaseProviderLock !== "function") {
    return []
  }
  try {
    const result = await releaseProviderLock(provider.providerInstanceId)
    return collectProcessLockReleaseErrors({
      result,
      providerInstanceId: provider.providerInstanceId,
    })
  } catch (error) {
    return [error]
  }
}

export function createFailedAccount({
  provider,
  error,
  cleanupErrors,
  lockRetained,
  lockReleasePending,
  executionSymbols,
}) {
  return Object.freeze({
    providerInstanceId: provider.providerInstanceId,
    providerType: provider.providerType,
    accountId: provider.accountId,
    environment: provider.environment,
    required: provider.required !== false,
    executionSymbols: Object.freeze([...(executionSymbols ?? [])]),
    errorName: error?.name ?? "Error",
    errorCode: error?.code,
    errorMessage: error?.message ?? String(error),
    lockRetained,
    lockReleasePending,
    executionEnabled: false,
    cleanupErrors: Object.freeze(cleanupErrors.map((cleanupError) => Object.freeze({
      name: cleanupError?.name ?? "Error",
      code: cleanupError?.code,
      message: cleanupError?.message ?? String(cleanupError),
    }))),
  })
}

export function throwIfNoAccountStarted({
  providers,
  startedAccounts,
  failedErrors,
}) {
  if (startedAccounts.length > 0 || failedErrors.length === 0) {
    return
  }
  if (providers.length === 1 && failedErrors.length === 1) {
    throw failedErrors[0]
  }
  throw new AggregateError(
    failedErrors,
    "No configured Harvester provider account could be started",
    { cause: failedErrors[0] },
  )
}

export async function throwIfRequiredProviderFailed({
  startedAccounts,
  failedAccounts,
  failedErrors,
}) {
  const requiredFailures = failedAccounts.filter(({ required }) => required !== false)
  if (requiredFailures.length === 0) {
    return
  }
  const cleanupErrors = await stopStartedAccounts({ startedAccounts })
  throw new AggregateError(
    [...failedErrors, ...cleanupErrors],
    "A required provider account failed to start; all started provider accounts were rolled back",
    { cause: failedErrors[0] },
  )
}

export async function handleProviderAccountStartFailure({
  provider,
  error,
  providerBrokers,
  releaseProviderLock,
  retainProviderLock,
}) {
  providerBrokers.delete(provider.providerInstanceId)
  const cleanupConfirmed = error?.startupCleanupConfirmed === true
  const cleanupErrors = cleanupConfirmed
    ? await releaseFailedAccountLock({
      provider,
      releaseProviderLock,
    })
    : await retainFailedAccountLock({
      provider,
      retainProviderLock,
    })
  return {
    runtime: undefined,
    error,
    cleanupErrors,
    lockRetained: !cleanupConfirmed,
    lockReleasePending: cleanupConfirmed && cleanupErrors.length > 0,
  }
}

export async function startDeferredProviderMarketData({
  startedAccounts,
  failedAccounts,
  releaseProviderLock,
}) {
  for (const entry of startedAccounts) {
    try {
      await entry.runtime.startMarketData()
    } catch (error) {
      if (entry.provider.required !== false) {
        const cleanupErrors = await stopStartedAccounts({
          startedAccounts,
          releaseProviderLock,
        })
        throw new AggregateError(
          [error, ...cleanupErrors],
          "Required provider market-data startup failed",
          { cause: error },
        )
      }
      const cleanupErrors = []
      try {
        const result = await entry.runtime.stopMarketData()
        cleanupErrors.push(...collectRuntimeStopErrors({
          result,
          providerInstanceId: entry.provider.providerInstanceId,
        }))
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError)
      }
      entry.executionEnabled = false
      failedAccounts.push(createFailedAccount({
        provider: entry.provider,
        error,
        cleanupErrors,
        lockRetained: true,
        lockReleasePending: false,
        executionSymbols: entry.runtime.executionSymbols,
      }))
    }
  }
}