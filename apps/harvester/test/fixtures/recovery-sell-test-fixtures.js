import { Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity } from "@coinzilla/entities"

export function fixture(status = "OPEN") {
  const baseAsset = new Asset({ id: "asset:ADA",
    code: "ADA" })
  const quoteAsset = new Asset({ id: "asset:USDT",
    code: "USDT" })
  const market = new Market({ venue: "binance",
    symbol: "ADAUSDT",
    baseAsset,
    quoteAsset })
  const order = new CanonicalOrder({
    clientOrderId: "client-1",
    brokerOrderId: "broker-1",
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "1",
      asset: quoteAsset }),
    originalQuantity: new Quantity({ amount: "10",
      asset: baseAsset }),
    executedQuantity: new Quantity({ amount: "0",
      asset: baseAsset }),
    status,
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
  })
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
  return { baseAsset,
    quoteAsset,
    market,
    order,
    ownedOrder,
    registry,
    context,
    calls }
}
