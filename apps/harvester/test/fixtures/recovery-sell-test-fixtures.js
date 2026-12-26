import { Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity } from "@coinzilla/entities"

export function createMarket() {
  const baseAsset = new Asset({ id: "asset:ADA",
    code: "ADA" })
  const quoteAsset = new Asset({ id: "asset:USDT",
    code: "USDT" })
  return new Market({ venue: "binance",
    symbol: "ADAUSDT",
    baseAsset,
    quoteAsset })
}

export function createCanonicalOrder({ status = "OPEN",
  clientOrderId = "client-1",
  brokerOrderId = "broker-1",
  market = createMarket(),
  side = "SELL",
  executedQuantity = status === "FILLED" ? "10" : "0" } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    market,
    side,
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "1",
      asset: market.quoteAsset }),
    originalQuantity: new Quantity({ amount: "10",
      asset: market.baseAsset }),
    executedQuantity: new Quantity({ amount: executedQuantity,
      asset: market.baseAsset }),
    status,
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
  })
}

export function fixture(status = "OPEN") {
  const market = createMarket()
  const order = createCanonicalOrder({ status,
    market })
  const ownedOrder = { clientOrderId: "client-1",
    brokerOrderId: undefined,
    market,
    side: "SELL",
    status: "UNKNOWN" }
  const registry = {
    getOrder: () => ownedOrder,
    getOwnership: () => ({ strategyId: "RS_recoverySeller" }),
    attachAcknowledgedBrokerOrderId: () => ({ registry }),
    applyUpdate: () => ({ registry,
      unknown: false,
      stale: false }),
  }
  const calls = []
  const context = {
    state: { registry,
      completedOrderTransitions: new Map() },
    broker: { getCanonicalOrder: async () => ({ ok: true,
      data: order }) },
    publishOrderCancelFailed: (event) => calls.push(["failed", event]),
    publishOrderCancelled: (event) => calls.push(["cancelled", event]),
    pause: async (event) => calls.push(["pause", event]),
    reconcileOwnedOrderFills: async () => ({ ok: true }),
    reconcileTerminalOrderFills: async () => ({ ok: true }),
  }
  return { baseAsset: market.baseAsset,
    quoteAsset: market.quoteAsset,
    market,
    order,
    ownedOrder,
    registry,
    context,
    calls }
}
