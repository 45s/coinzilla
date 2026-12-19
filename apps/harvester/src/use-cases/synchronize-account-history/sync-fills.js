import { createEnrichedFill } from "../../domain/entities/fill/create-enriched-fill.js"

async function resolveClientOrderId({
  fill,
  market,
  providerIdentity,
  environment,
  orderRepository,
  clientOrderIdsByBrokerOrderId,
} = {}) {
  const brokerOrderId = String(fill.brokerOrderId)
  if (clientOrderIdsByBrokerOrderId.has(brokerOrderId)) {
    return clientOrderIdsByBrokerOrderId.get(brokerOrderId)
  }
  const clientOrderId = await orderRepository.findByExchangeOrderIdentity({
    providerIdentity,
    environment,
    marketId: market.id,
    brokerOrderId,
  })
  clientOrderIdsByBrokerOrderId.set(brokerOrderId, clientOrderId ?? null)
  return clientOrderId ?? null
}

/**
 * Enriches one broker trade-history page and projects it into compact
 * per-market position summaries. The cache is page-scoped so account history
 * size does not determine Harvester memory usage.
 */
export async function persistMarketFillPage({
  fills,
  repositories,
  providerIdentity,
  environment,
  now = Date.now,
  state,
  lastTradeId,
  lastExecutedAt,
} = {}) {
  if (!Array.isArray(fills) || fills.length === 0) {
    return {
      persisted: 0,
      lastTradeId: null,
      lastExecutedAt: null,
    }
  }
  const market = fills[0].market
  const clientOrderIdsByBrokerOrderId = new Map()
  const canonicalFills = []
  for (const [index, fill] of fills.entries()) {
    state.currentOperation = "FILL_PAGE_ENRICH"
    state.currentRecordIndex = index + 1
    state.currentBrokerOrderId = String(fill.brokerOrderId)
    state.currentTradeId = fill.tradeId
    const clientOrderId = await resolveClientOrderId({
      fill,
      market,
      providerIdentity,
      environment,
      orderRepository: repositories.orderRepository,
      clientOrderIdsByBrokerOrderId,
    })
    canonicalFills.push(createEnrichedFill({
      fill,
      providerIdentity,
      environment,
      clientOrderId,
    }))
  }
  const pageLastTradeId = lastTradeId ?? canonicalFills.at(-1).tradeId
  const pageLastExecutedAt = lastExecutedAt ?? canonicalFills.at(-1).executedAt
  state.currentOperation = "FILL_PAGE_PERSIST"
  await repositories.fillRepository.upsertPage({
    canonicalFills,
    environment,
    lastTradeId: pageLastTradeId,
    lastExecutedAt: pageLastExecutedAt,
    updatedAt: new Date(now()).toISOString(),
  })
  state.fillsPersisted += canonicalFills.length
  state.lastPersistedTradeId = pageLastTradeId
  state.lastExecutedAt = pageLastExecutedAt
  state.currentOperation = null
  state.currentRecordIndex = null
  state.currentBrokerOrderId = null
  state.currentTradeId = null
  return {
    persisted: canonicalFills.length,
    lastTradeId: pageLastTradeId,
    lastExecutedAt: pageLastExecutedAt,
  }
}
