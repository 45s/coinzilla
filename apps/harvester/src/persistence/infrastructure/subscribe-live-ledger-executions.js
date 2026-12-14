import { setTimeout as delay } from "node:timers/promises"
import { Asset, Commission, Fill, Money, Quantity } from "@coinzilla/entities"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"

function createAsset({ id, code, baseAsset, quoteAsset } = {}) {
  if (id === baseAsset.id) {
    if (code !== baseAsset.code) {
      throw new TypeError("Live Ledger commission asset code conflicts with market metadata")
    }
    return baseAsset
  }
  if (id === quoteAsset.id) {
    if (code !== quoteAsset.code) {
      throw new TypeError("Live Ledger commission asset code conflicts with market metadata")
    }
    return quoteAsset
  }
  return new Asset({
    id,
    code,
  })
}

function createCommission({ commission, market } = {}) {
  const asset = createAsset({
    id: commission.assetId,
    code: commission.asset,
    baseAsset: market.baseAsset,
    quoteAsset: market.quoteAsset,
  })
  const amount = new Money({
    amount: commission.amount,
    asset,
  })
  if (commission.quoteValue !== undefined &&
    (commission.quoteValue.assetId !== market.quoteAsset.id ||
      commission.quoteValue.asset !== market.quoteAsset.code)) {
    throw new TypeError("Live Ledger commission quote valuation does not match the market quote asset")
  }
  const quoteValue = commission.quoteValue === undefined
    ? undefined
    : new Money({
      amount: commission.quoteValue.amount,
      asset: market.quoteAsset,
    })
  return new Commission({
    amount,
    ...(quoteValue === undefined ? {} : { quoteValue }),
  })
}

function assertLiveFillScope({ data, account } = {}) {
  const identity = account.providerIdentity
  for (const field of ["providerType", "providerInstanceId", "accountId"]) {
    if (data[field] !== identity[field]) {
      throw new TypeError(`Live Ledger fill ${field} does not match its active provider account`)
    }
  }
  if (!account.symbols.includes(data.symbol)) {
    throw new TypeError("Live Ledger fill symbol is not configured for its provider account")
  }
}

function createCanonicalLiveFill({ data, account } = {}) {
  assertLiveFillScope({
    data,
    account,
  })
  const marketMetadata = account.getMarketMetadata?.({
    symbol: data.symbol,
  })
  const market = marketMetadata?.market
  if (!market || market.symbol !== data.symbol) {
    throw new TypeError("Live Ledger fill has no matching canonical market metadata")
  }
  const fill = new Fill({
    tradeId: data.tradeId,
    brokerOrderId: data.brokerOrderId,
    clientOrderId: data.clientOrderId,
    providerInstanceId: account.providerIdentity.providerInstanceId,
    providerType: account.providerIdentity.providerType,
    accountId: account.providerIdentity.accountId,
    market,
    side: data.side,
    price: new Money({
      amount: data.price,
      asset: market.quoteAsset,
    }),
    quantity: new Quantity({
      amount: data.quantity,
      asset: market.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: data.quoteQuantity,
      asset: market.quoteAsset,
    }),
    liquidityRole: data.liquidityRole,
    executedAt: data.executedAt,
    commissions: data.commissions.map((commission) => createCommission({
      commission,
      market,
    })),
    commissionStatus: data.commissionStatus,
  })
  if (fill.id !== data.fillId) {
    throw new TypeError("Live Ledger fill identity does not match its canonical market and trade ID")
  }
  return fill
}

function resolveAccount({ accounts, data } = {}) {
  return accounts.find((account) =>
    account.providerIdentity.providerType === data.providerType &&
    account.providerIdentity.providerInstanceId === data.providerInstanceId &&
    account.providerIdentity.accountId === data.accountId)
}

function createLiveFillPersistenceErrorFields({ error, persistenceStage } = {}) {
  if (!error) {
    return {}
  }
  const fields = {
    errorName: error.name,
  }
  if (error.code) {
    fields.errorCode = error.code
  } else if (persistenceStage === "UPSERT_EXECUTION") {
    fields.errorCode = "LEDGER_LIVE_FILL_PERSISTENCE_FAILED"
  }
  return fields
}

function createLiveFillPersistenceOperationIdentity(data = {}) {
  return {
    fillId: data.fillId ?? null,
    tradeId: data.tradeId ?? null,
    brokerOrderId: data.brokerOrderId ?? null,
  }
}

function createLiveFillPersistenceRecord({
  message,
  account,
  data,
  error,
  inserted,
  persistenceStatus,
  persistenceStage,
  persistenceAttempt,
} = {}) {
  const safeAccount = account ?? {}
  const safeData = data ?? {}
  return {
    message,
    component: "ledger-live-fill-persistence",
    environment: safeAccount.environment,
    ...safeAccount.providerIdentity,
    symbol: safeData.symbol,
    tradeId: safeData.tradeId,
    brokerOrderId: safeData.brokerOrderId,
    operationIdentity: createLiveFillPersistenceOperationIdentity(safeData),
    persistenceStatus,
    persistenceStage,
    ...(persistenceAttempt === undefined ? {} : { persistenceAttempt }),
    inserted,
    ...createLiveFillPersistenceErrorFields({
      error,
      persistenceStage,
    }),
  }
}

function logLiveFillPersistence({
  logger,
  level,
  message,
  account,
  data,
  error,
  inserted,
  persistenceStatus,
  persistenceStage,
  persistenceAttempt,
} = {}) {
  try {
    const log = logger?.[level]
    if (typeof log !== "function") {
      return
    }
    log.call(logger, createLiveFillPersistenceRecord({
      message,
      account,
      data,
      error,
      inserted,
      persistenceStatus,
      persistenceStage,
      persistenceAttempt,
    }))
  } catch {
    // Optional Ledger persistence diagnostics must not affect trading or EventBus delivery.
  }
}

function createFillForLedgerPersistence({ logger, account, data } = {}) {
  try {
    return createCanonicalLiveFill({
      data,
      account,
    })
  } catch (error) {
    logLiveFillPersistence({
      logger,
      level: "error",
      message: "Confirmed live fill could not be prepared for Ledger persistence",
      account,
      data,
      error,
      persistenceStatus: "not-persisted",
      persistenceStage: "CANONICALIZE_FILL",
    })
    return null
  }
}

const LIVE_FILL_SAFE_RETRY_DELAY_MS = 100

function isDefinitelyUnsentMongoTransportFailure(error) {
  const pending = [error]
  while (pending.length > 0) {
    const current = pending.shift()
    if (!current) {
      continue
    }
    if (current.outcomeUnknown === true) {
      return false
    }
    if (current.outcomeUnknown === false
      && typeof current.message === "string"
      && /MongoDB (?:transport|connection|socket)/i.test(current.message)) {
      return true
    }
    if (current.cause) {
      pending.push(current.cause)
    }
  }
  return false
}

async function persistCanonicalLiveFill({ logger, account, data, executionRepository } = {}) {
  const fill = createFillForLedgerPersistence({
    logger,
    account,
    data,
  })
  if (!fill) {
    return
  }
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const persisted = await executionRepository.upsertExecution({
        fill,
        environment: account.environment,
      })
      logLiveFillPersistence({
        logger,
        level: "info",
        message: "Confirmed live fill persisted to Ledger",
        account,
        data,
        inserted: persisted.inserted,
        persistenceStatus: "succeeded",
        persistenceStage: "UPSERT_EXECUTION",
        persistenceAttempt: attempt,
      })
      return
    } catch (error) {
      if (attempt === 1 && isDefinitelyUnsentMongoTransportFailure(error)) {
        logLiveFillPersistence({
          logger,
          level: "warn",
          message: "Confirmed live fill persistence will retry after a definitely-unsent MongoDB transport failure",
          account,
          data,
          error,
          persistenceStatus: "retrying",
          persistenceStage: "UPSERT_EXECUTION",
          persistenceAttempt: attempt,
        })
        await delay(LIVE_FILL_SAFE_RETRY_DELAY_MS)
        continue
      }
      logLiveFillPersistence({
        logger,
        level: "error",
        message: "Confirmed live fill could not be persisted to Ledger",
        account,
        data,
        error,
        persistenceStatus: "failed",
        persistenceStage: "UPSERT_EXECUTION",
        persistenceAttempt: attempt,
      })
      return
    }
  }
}

/**
 * Persist confirmed live fill events outside the trading accounting call stack.
 * The existing immutable execution repository deduplicates replayed historical/live facts.
 */
async function persistLiveFillEvent({ event, accounts, executionRepository, logger } = {}) {
  const data = event?.data
  if (!data || typeof data !== "object") {
    logLiveFillPersistence({
      logger,
      level: "error",
      message: "Confirmed fill event has an invalid payload",
      data,
      persistenceStatus: "not-persisted",
      persistenceStage: "VALIDATE_EVENT",
    })
    return
  }
  const account = resolveAccount({
    accounts,
    data,
  })
  if (!account) {
    logLiveFillPersistence({
      logger,
      level: "warn",
      message: "Confirmed fill was not persisted because its provider account scope is not active",
      data,
      persistenceStatus: "not-persisted",
      persistenceStage: "RESOLVE_ACCOUNT",
    })
    return
  }
  await persistCanonicalLiveFill({
    logger,
    account,
    data,
    executionRepository,
  })
}

/**
 * Persist confirmed live fill events outside the trading accounting call stack.
 * The existing immutable execution repository deduplicates replayed historical/live facts.
 */
export function subscribeLiveLedgerExecutions({
  eventBus,
  accounts,
  executionRepository,
  logger,
  eventName = HARVESTER_EVENT_NAMES.FILL_APPLIED,
} = {}) {
  if (typeof eventBus?.subscribe !== "function"
    || !Array.isArray(accounts)
    || typeof executionRepository?.upsertExecution !== "function") {
    throw new TypeError("Live Ledger persistence requires an EventBus, account scopes and execution repository")
  }
  const pending = new Set()
  const result = eventBus.subscribe({
    name: eventName,
    handler: (event) => {
      const delivery = persistLiveFillEvent({
        event,
        accounts,
        executionRepository,
        logger,
      })
      pending.add(delivery)
      void delivery.finally(() => pending.delete(delivery))
      return delivery
    },
  })
  if (result?.ok !== true || typeof result.subscription?.unsubscribe !== "function") {
    throw result?.errors?.[0] ?? new Error("Live Ledger fill subscription could not be created")
  }
  return {
    unsubscribe: async () => {
      result.subscription.unsubscribe()
      await eventBus.flush()
      await Promise.all([...pending])
    },
  }
}
