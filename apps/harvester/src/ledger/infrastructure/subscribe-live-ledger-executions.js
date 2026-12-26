import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { describeProcessError } from "../../infrastructure/logging/describe-process-error.js"

function logLiveHistorySync({ logger, level, details } = {}) {
  try {
    logger?.[level]?.({
      component: "ledger-live-history-sync",
      ...details,
    })
  } catch {
    // Optional Ledger diagnostics must not affect trading or EventBus delivery.
  }
}

function resolveAccount({ accounts, data } = {}) {
  const matches = accounts.filter((account) =>
    account.providerIdentity.providerType === data.providerType
    && account.providerIdentity.providerInstanceId === data.providerInstanceId
    && account.providerIdentity.accountId === data.accountId
    && account.symbols.includes(data.symbol)
    && (data.environment === undefined || account.environment === data.environment))
  return matches.length === 1 ? matches[0] : null
}

function validateLiveFillTrigger({ data, account } = {}) {
  if (!account || typeof data.symbol !== "string" || typeof data.tradeId !== "string"
    || typeof data.brokerOrderId !== "string") {
    return false
  }
  return account.symbols.includes(data.symbol)
    && Boolean(account.broker)
}

function logUnmappedLiveFill({ logger, data } = {}) {
  logLiveHistorySync({
    logger,
    level: "warn",
    details: {
      message: "Live fill could not be mapped to one active broker-history account; no per-fill write was attempted.",
      errorCode: "LEDGER_LIVE_FILL_ACCOUNT_UNAVAILABLE",
      symbol: data?.symbol ?? null,
      tradeId: data?.tradeId ?? null,
      brokerOrderId: data?.brokerOrderId ?? null,
    },
  })
}

function createLiveFillDetails({ account, data } = {}) {
  return {
    environment: account.environment,
    ...account.providerIdentity,
    symbol: data.symbol,
    tradeId: data.tradeId,
    brokerOrderId: data.brokerOrderId,
  }
}

function createLiveHistorySyncFailure({ logger, details, error } = {}) {
  const diagnostic = describeProcessError(error)
  const code = diagnostic.code ?? error?.code ?? "LEDGER_LIVE_HISTORY_SYNC_FAILED"
  logLiveHistorySync({
    logger,
    level: "error",
    details: {
      message: "Live fill could not trigger broker-history synchronization.",
      ...details,
      errorName: diagnostic.name ?? error?.name ?? "Error",
      errorMessage: diagnostic.message ?? "Broker-history synchronization failed without an error message.",
      errorCauseMessage: diagnostic.cause?.message ?? null,
      errorCode: code,
    },
  })
  return {
    status: "failed",
    code,
  }
}

async function startLiveHistorySynchronization({ account, data, synchronization, logger } = {}) {
  const details = createLiveFillDetails({
    account,
    data,
  })
  try {
    const result = await synchronization.start(account)
    logLiveHistorySync({
      logger,
      level: "info",
      details: {
        message: "Live fill triggered the canonical broker-history synchronization workflow.",
        ...details,
        synchronizationStatus: result?.status ?? "unknown",
        synchronizationRunId: result?.runId ?? null,
      },
    })
    return result
  } catch (error) {
    return createLiveHistorySyncFailure({
      logger,
      details,
      error,
    })
  }
}

async function synchronizeLiveFillEvent({ event, accounts, synchronization, logger } = {}) {
  const data = event?.data
  const account = resolveAccount({
    accounts,
    data,
  })
  if (!validateLiveFillTrigger({
    data,
    account,
  })) {
    logUnmappedLiveFill({
      logger,
      data,
    })
    return {
      status: "unavailable",
      code: "LEDGER_LIVE_FILL_ACCOUNT_UNAVAILABLE",
    }
  }
  return startLiveHistorySynchronization({
    account,
    data,
    synchronization,
    logger,
  })
}

export function subscribeLiveLedgerExecutions({
  eventBus,
  accounts,
  synchronization,
  logger,
  eventName = HARVESTER_EVENT_NAMES.FILL_APPLIED,
} = {}) {
  if (typeof eventBus?.subscribe !== "function"
    || !Array.isArray(accounts)
    || typeof synchronization?.start !== "function") {
    throw new TypeError("Live Ledger history sync requires an EventBus, account scopes and synchronization service")
  }
  const pending = new Set()
  const result = eventBus.subscribe({
    name: eventName,
    handler: (event) => {
      const delivery = synchronizeLiveFillEvent({
        event,
        accounts,
        synchronization,
        logger,
      })
      pending.add(delivery)
      void delivery.finally(() => pending.delete(delivery)).catch(() => {})
    },
  })
  if (result?.ok !== true || typeof result.subscription?.unsubscribe !== "function") {
    throw result?.errors?.[0] ?? new Error("Live Ledger history synchronization subscription could not be created")
  }
  return {
    unsubscribe: async () => {
      result.subscription.unsubscribe()
      await eventBus.flush()
      await Promise.all([...pending])
    },
  }
}
