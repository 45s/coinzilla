import {
  createMarketDataBrokerResolver,
  createProviderAccountExecutionInput,
  createRequiredCapabilitiesByProvider,
  resolveProviderAccountRouting,
} from "./provider-account-routing.js"
import {
  createFailedAccount,
  createMultiAccountRuntime,
  handleProviderAccountStartFailure,
  startDeferredProviderMarketData,
  throwIfNoAccountStarted,
  throwIfRequiredProviderFailed,
} from "./provider-account-runtime-lifecycle.js"

function createAccountEnvironment({
  env,
  provider,
  providers,
}) {
  const accountCredentials = new Set(Object.values(provider.credentialEnvironmentNames ?? {}))
  const allCredentialNames = new Set(
    providers.flatMap(({ credentialEnvironmentNames = {} }) => Object.values(credentialEnvironmentNames)),
  )
  const accountEnv = {
    ...env,
    TRADING_MODE: provider.environment,
  }
  for (const credentialName of allCredentialNames) {
    if (!accountCredentials.has(credentialName)) {
      delete accountEnv[credentialName]
    }
  }
  return accountEnv
}

function createAccountAppConfig({
  appConfig,
  isPrimary,
}) {
  if (isPrimary || appConfig.operatorControl?.telegram?.enabled !== true) {
    return appConfig
  }
  return {
    ...appConfig,
    operatorControl: {
      ...appConfig.operatorControl,
      telegram: {
        ...appConfig.operatorControl.telegram,
        enabled: false,
      },
    },
  }
}

function createProviderAccountStartInput({
  provider,
  providers,
  isPrimary,
  appConfig,
  env,
  eventPublisher,
  runtimeSessionId,
  operationalStateStore,
  executionSymbolsByProvider,
  marketDataProviderBySymbol,
  providerBrokers,
  requiredCapabilitiesByProvider,
  deferMarketDataStart,
}) {
  const executionInput = createProviderAccountExecutionInput({
    provider,
    providers,
    appConfig,
    executionSymbolsByProvider,
    marketDataProviderBySymbol,
  })
  return {
    appConfig: createAccountAppConfig({
      appConfig,
      isPrimary,
    }),
    env: createAccountEnvironment({
      env,
      provider,
      providers,
    }),
    eventPublisher,
    runtimeSessionId,
    operationalStateStore: isPrimary ? operationalStateStore : undefined,
    brokerAdapterFactory: provider.brokerAdapterFactory,
    providerIdentity: provider.identity,
    providerRequired: provider.required !== false,
    ...executionInput,
    requiredCapabilities: requiredCapabilitiesByProvider.get(provider.providerInstanceId) ?? Object.freeze([]),
    deferMarketDataStart,
    ...(deferMarketDataStart ? {
      onBrokerConnected: ({ providerInstanceId, broker } = {}) => {
        if (providerInstanceId !== provider.providerInstanceId || !broker) {
          throw new TypeError("Provider runtime registered a broker with mismatched instance identity")
        }
        providerBrokers.set(providerInstanceId, broker)
      },
      getMarketDataBroker: createMarketDataBrokerResolver({
        providerBrokers,
        marketDataProviderBySymbol,
      }),
    } : {}),
  }
}

function validateStartedProviderRuntime({
  runtime,
  provider,
  requireStop,
}) {
  if (runtime === null || typeof runtime !== "object" || Array.isArray(runtime)) {
    throw new TypeError(`Provider account ${provider.providerInstanceId} startup must return a runtime object`)
  }
  if (requireStop && typeof runtime.stop !== "function") {
    throw new TypeError(`Provider account ${provider.providerInstanceId} runtime must expose stop()`)
  }
  if (requireStop && (
    typeof runtime.startMarketData !== "function" ||
    typeof runtime.stopMarketData !== "function"
  )) {
    throw new TypeError(
      `Provider account ${provider.providerInstanceId} runtime must expose startMarketData() and stopMarketData()`,
    )
  }
}

function recordProviderAccountStartResult({
  provider,
  result,
  executionSymbolsByProvider,
  startedAccounts,
  failedAccounts,
  failedErrors,
}) {
  if (result.error === undefined) {
    startedAccounts.push({
      provider,
      runtime: result.runtime,
      executionEnabled: true,
      runtimeStopped: false,
      marketDataStopped: false,
    })
    return
  }
  failedAccounts.push(createFailedAccount({
    provider,
    error: result.error,
    cleanupErrors: result.cleanupErrors ?? [],
    lockRetained: result.lockRetained === true,
    lockReleasePending: result.lockReleasePending === true,
    executionSymbols: executionSymbolsByProvider.get(provider.providerInstanceId),
  }))
  failedErrors.push(result.error, ...(result.cleanupErrors ?? []))
}

async function startOneProviderAccount({
  provider,
  providers,
  isPrimary,
  start,
  appConfig,
  env,
  eventPublisher,
  runtimeSessionId,
  operationalStateStore,
  releaseProviderLock,
  retainProviderLock,
  requireStop,
  executionSymbolsByProvider,
  marketDataProviderBySymbol,
  providerBrokers,
  requiredCapabilitiesByProvider,
  deferMarketDataStart,
}) {
  try {
    const runtime = await start(createProviderAccountStartInput({
      provider,
      providers,
      isPrimary,
      appConfig,
      env,
      eventPublisher,
      runtimeSessionId,
      operationalStateStore,
      executionSymbolsByProvider,
      marketDataProviderBySymbol,
      providerBrokers,
      requiredCapabilitiesByProvider,
      deferMarketDataStart,
    }))
    validateStartedProviderRuntime({
      runtime,
      provider,
      requireStop,
    })
    return {
      runtime,
      error: undefined,
    }
  } catch (error) {
    return handleProviderAccountStartFailure({
      provider,
      error,
      providerBrokers,
      releaseProviderLock,
      retainProviderLock,
    })
  }
}

async function startConfiguredProviderAccounts({
  providers,
  start,
  appConfig,
  env,
  eventPublisher,
  runtimeSessionId,
  operationalStateStore,
  releaseProviderLock,
  retainProviderLock,
  executionSymbolsByProvider,
  marketDataProviderBySymbol,
  providerBrokers,
  requiredCapabilitiesByProvider,
  deferMarketDataStart,
}) {
  const startedAccounts = []
  const failedAccounts = []
  const failedErrors = []
  for (const provider of providers) {
    const result = await startOneProviderAccount({
      provider,
      providers,
      isPrimary: startedAccounts.length === 0,
      start,
      appConfig,
      env,
      eventPublisher,
      runtimeSessionId,
      operationalStateStore,
      releaseProviderLock,
      retainProviderLock,
      requireStop: providers.length > 1,
      executionSymbolsByProvider,
      marketDataProviderBySymbol,
      providerBrokers,
      requiredCapabilitiesByProvider,
      deferMarketDataStart,
    })
    recordProviderAccountStartResult({
      provider,
      result,
      executionSymbolsByProvider,
      startedAccounts,
      failedAccounts,
      failedErrors,
    })
  }
  return {
    startedAccounts,
    failedAccounts,
    failedErrors,
  }
}

function createProviderAccountStartupContext({
  providers,
  executionSymbolsByProvider,
  marketDataSymbolsByProvider,
}) {
  return {
    providerBrokers: new Map(),
    requiredCapabilitiesByProvider: createRequiredCapabilitiesByProvider({
      providers,
      executionSymbolsByProvider,
      marketDataSymbolsByProvider,
    }),
    deferMarketDataStart: providers.length > 1,
  }
}

async function finalizeProviderAccountStartup({
  providers,
  appConfig,
  startup,
  deferMarketDataStart,
  releaseProviderLock,
}) {
  throwIfNoAccountStarted({
    providers,
    startedAccounts: startup.startedAccounts,
    failedErrors: startup.failedErrors,
  })
  await throwIfRequiredProviderFailed({
    startedAccounts: startup.startedAccounts,
    failedAccounts: startup.failedAccounts,
    failedErrors: startup.failedErrors,
    releaseProviderLock,
  })
  if (deferMarketDataStart) {
    await startDeferredProviderMarketData({
      startedAccounts: startup.startedAccounts,
      failedAccounts: startup.failedAccounts,
      releaseProviderLock,
    })
  }
  if (providers.length === 1) {
    return startup.startedAccounts[0].runtime
  }
  return createMultiAccountRuntime({
    appConfig,
    startedAccounts: startup.startedAccounts,
    failedAccounts: startup.failedAccounts,
    releaseProviderLock,
  })
}

async function startProviderAccountRuntimes({
  providers,
  start,
  appConfig,
  env,
  eventPublisher,
  runtimeSessionId,
  operationalStateStore,
  releaseProviderLock,
  retainProviderLock,
  routing,
}) {
  const {
    executionSymbolsByProvider,
    marketDataSymbolsByProvider,
    marketDataProviderBySymbol,
  } = routing
  const {
    providerBrokers,
    requiredCapabilitiesByProvider,
    deferMarketDataStart,
  } = createProviderAccountStartupContext({
    providers,
    executionSymbolsByProvider,
    marketDataSymbolsByProvider,
  })
  const startup = await startConfiguredProviderAccounts({
    providers,
    start,
    appConfig,
    env,
    eventPublisher,
    runtimeSessionId,
    operationalStateStore,
    releaseProviderLock,
    retainProviderLock,
    executionSymbolsByProvider,
    marketDataProviderBySymbol,
    providerBrokers,
    requiredCapabilitiesByProvider,
    deferMarketDataStart,
  })
  return finalizeProviderAccountStartup({
    providers,
    appConfig,
    startup,
    deferMarketDataStart,
    releaseProviderLock,
  })
}

export async function startProviderAccounts({
  providers,
  start,
  appConfig,
  env = process.env,
  eventPublisher,
  runtimeSessionId,
  operationalStateStore,
  releaseProviderLock,
  retainProviderLock,
} = {}) {
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new TypeError("Harvester requires at least one configured provider account")
  }
  if (typeof start !== "function") {
    throw new TypeError("Harvester provider-account startup requires a start function")
  }
  const routing = resolveProviderAccountRouting({
    appConfig,
    providers,
  })
  return startProviderAccountRuntimes({
    providers,
    start,
    appConfig,
    env,
    eventPublisher,
    runtimeSessionId,
    operationalStateStore,
    releaseProviderLock,
    retainProviderLock,
    routing,
  })
}