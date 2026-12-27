import { JournalProjectionError, JOURNAL_PROJECTION_ERROR_CODES } from "../journal-projection-error.js"
import { addDecimal, compareDecimal } from "@coinzilla/utils"
import { requireString, requireDecimal, requireProjectedOrder, assertJournalOrderFieldsMatch, requireJournalOrderOwnership } from "./projection-primitives.js"
import { EVENT, ORDER_SIDES } from "./event-contracts.js"


function requireFillIdentity({ data, validateStrategySubmissionOwnership }) {
  const fillId = requireString({
    value: data.fillId,
    field: "fillId",
  })
  const tradeId = requireString({
    value: data.tradeId,
    field: "tradeId",
  })
  const brokerOrderId = requireString({
    value: data.brokerOrderId,
    field: "brokerOrderId",
  })
  const clientOrderId = data.clientOrderId === undefined
    ? undefined
    : requireString({
        value: data.clientOrderId,
        field: "clientOrderId",
      })
  const providerFields = ["providerInstanceId", "providerType", "accountId"]
  const providerValues = providerFields.map((field) => data[field])
  const hasProviderIdentity = providerValues.some((value) => value !== undefined)
  if (hasProviderIdentity && (
    providerValues.some((value) => typeof value !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)) ||
    clientOrderId === undefined
  )) {
    throw new TypeError("Journal fill provenance requires all three provider identifiers and clientOrderId")
  }
  const providerIdentity = hasProviderIdentity ? {
    providerInstanceId: data.providerInstanceId,
    providerType: data.providerType,
    accountId: data.accountId,
  } : {}
  const ownership = requireJournalOrderOwnership({
    data,
    validateStrategySubmissionOwnership,
  })
  return {
    fillId,
    tradeId,
    brokerOrderId,
    ...(clientOrderId === undefined ? {} : { clientOrderId }),
    ...providerIdentity,
    ...ownership,
  }
}


function requireFillCommissions({ data }) {
  if (!Array.isArray(data.commissions)) {
    throw new TypeError("fill commissions must be an array")
  }
  return data.commissions.map((commission) => ({
    amount: requireDecimal({
      value: commission?.amount,
      field: "commission.amount",
    }),
    assetId: requireString({
      value: commission?.assetId,
      field: "commission.assetId",
    }),
    asset: requireString({
      value: commission?.asset,
      field: "commission.asset",
    }),
    ...(commission?.quoteValue === undefined ? {} : {
      quoteValue: {
        amount: requireDecimal({
          value: commission.quoteValue?.amount,
          field: "commission.quoteValue.amount",
        }),
        assetId: requireString({
          value: commission.quoteValue?.assetId,
          field: "commission.quoteValue.assetId",
        }),
        asset: requireString({
          value: commission.quoteValue?.asset,
          field: "commission.quoteValue.asset",
        }),
      },
    }),
  }))
}


function requireFill({ data, validateStrategySubmissionOwnership }) {
  const identity = requireFillIdentity({
    data,
    validateStrategySubmissionOwnership,
  })
  const symbol = requireString({
    value: data.symbol,
    field: "symbol",
  })
  if (!ORDER_SIDES.has(data.side)) {
    throw new TypeError("fill side must be BUY or SELL")
  }
  const price = requireDecimal({
    value: data.price,
    field: "price",
    positive: true,
  })
  const quantity = requireDecimal({
    value: data.quantity,
    field: "quantity",
    positive: true,
  })
  const quoteQuantity = requireDecimal({
    value: data.quoteQuantity,
    field: "quoteQuantity",
    positive: true,
  })
  const liquidityRole = requireString({
    value: data.liquidityRole,
    field: "liquidityRole",
  })
  const commissionStatus = requireString({
    value: data.commissionStatus,
    field: "commissionStatus",
  })
  const commissions = requireFillCommissions({ data })
  if (data.duplicate !== undefined && typeof data.duplicate !== "boolean") {
    throw new TypeError("fill duplicate marker must be a boolean")
  }
  return {
    ...identity,
    symbol,
    side: data.side,
    price,
    quantity,
    quoteQuantity,
    liquidityRole,
    ...(data.executedAt === undefined ? {} : { executedAt: data.executedAt }),
    commissions,
    commissionStatus,
    ...(data.duplicate === true ? { duplicate: true } : {}),
  }
}


function fillFingerprint({ fill }) {
  const facts = Object.fromEntries(
    Object.entries(fill).filter(([key]) => key !== "duplicate"),
  )
  return JSON.stringify(facts)
}


function assertAppliedFillProvenanceMatchesOrder({ fill, order } = {}) {
  if (fill.providerInstanceId === undefined && fill.strategyId === undefined) {
    return
  }
  const fields = [
    ...(fill.providerInstanceId === undefined
      ? []
      : ["providerInstanceId", "providerType", "accountId"]),
    ...(fill.strategyId === undefined
      ? []
      : ["purpose", "strategyId", "positionId", "cycleId"]),
  ]
  assertJournalOrderFieldsMatch({
    data: fill,
    order,
    fields,
    message: "Applied fill provenance conflicts with its journaled order",
  })
}


function resolveFillOrder({ fill, state }) {
  const clientOrderId = fill.clientOrderId ?? state.clientIdByBrokerId.get(fill.brokerOrderId)
  if (!clientOrderId) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Applied fill cannot be assigned to a journaled Harvester order: ${fill.fillId}`,
    })
  }
  const order = requireProjectedOrder({
    state,
    clientOrderId,
    eventName: EVENT.FILL_APPLIED,
  })
  assertAppliedFillProvenanceMatchesOrder({
    fill,
    order,
  })
  if (order.submissionOutcome === "REJECTED") {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Applied fill references a definitively rejected submission: ${fill.fillId}`,
    })
  }
  if (order.brokerOrderId === undefined) {
    const existingOwner = state.clientIdByBrokerId.get(fill.brokerOrderId)
    if (existingOwner && existingOwner !== order.clientOrderId) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: "Applied fill brokerOrderId is already owned by another clientOrderId",
    })
    }
    order.brokerOrderId = fill.brokerOrderId
    order.submissionOutcome = "ACKNOWLEDGED"
    order.exchangeStatusHint = "UNKNOWN"
    order.recoveryStatus = "UNKNOWN"
    state.clientIdByBrokerId.set(fill.brokerOrderId, order.clientOrderId)
  }
  if (order.brokerOrderId !== fill.brokerOrderId || order.symbol !== fill.symbol || order.side !== fill.side) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Applied fill identity conflicts with its journaled order: ${fill.fillId}`,
    })
  }
  if (fill.clientOrderId !== undefined && fill.clientOrderId !== order.clientOrderId) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: "Applied fill clientOrderId conflicts with its journaled order",
    })
  }
  return order
}


function assertUniqueAppliedFill({ fill, fingerprint, state }) {
  const existing = state.fillsById.get(fill.fillId)
  if (existing) {
    if (existing.fingerprint !== fingerprint || fill.duplicate !== true) {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Duplicate execution ID has conflicting or unmarked replay facts: ${fill.fillId}`,
    })
    }
    return false
  }
  if (fill.duplicate === true) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Duplicate fill marker has no original execution record: ${fill.fillId}`,
    })
  }
  return true
}


function applyFillToProjection({ fill, fingerprint, order, sequence, state }) {
  const tradeKey = `${fill.symbol}:${fill.tradeId}`
  const existingTrade = state.tradeIdBySymbol.get(tradeKey)
  if (existingTrade && existingTrade !== fill.fillId) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Exchange trade ID maps to multiple execution IDs: ${tradeKey}`,
    })
  }
  const cumulativeFillQuantity = addDecimal({
    left: order.cumulativeFillQuantity,
    right: fill.quantity,
  })
  if (compareDecimal({ left: cumulativeFillQuantity,
right: order.quantity }) > 0) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Journaled fills exceed original order quantity for ${order.clientOrderId}`,
    })
  }
  order.cumulativeFillQuantity = cumulativeFillQuantity
  order.fillIds.push(fill.fillId)
  order.requiresExchangeReconciliation = true
  state.fillsById.set(fill.fillId, { fill,
fingerprint,
sequence })
  state.tradeIdBySymbol.set(tradeKey, fill.fillId)
  if (order.side === "BUY") {
    order.lastBuyFillSequence = sequence
  }
  if (
    order.side === "SELL" &&
    state.isStrategyManagedSellOrder?.({ order }) !== true &&
    compareDecimal({
      left: cumulativeFillQuantity,
      right: order.quantity,
    }) === 0
  ) {
    const previousFullyFilledSell = state.lastFullyFilledSellBySymbol.get(order.symbol)
    if (previousFullyFilledSell && previousFullyFilledSell.outcome !== "CONTINUE_SELL_THROUGH") {
      throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.FILL_IDENTITY_INVALID,
      message: `Multiple fully filled Harvester SELL orders require an explicit continue-sell-through outcome for ${order.symbol}`,
    })
    }
    state.lastFullyFilledSellBySymbol.set(order.symbol, {
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
      sequence,
    })
  }
}


export function handleFillAppliedEvent({ data, sequence, state }) {
  const fill = requireFill({
    data,
    validateStrategySubmissionOwnership: state.validateStrategySubmissionOwnership,
  })
  const order = resolveFillOrder({
    fill,
    state,
  })
  const fingerprint = fillFingerprint({
    fill,
  })
  if (!assertUniqueAppliedFill({
    fill,
    fingerprint,
state })) {
    return
  }
  applyFillToProjection({ fill,
fingerprint,
order,
sequence,
state })
}
