import { AccountSnapshot } from "../../../../src/domain/account/account-snapshot.js"
import {
  Balance,
  CanonicalOrder,
  Money,
  Quantity,
  createBinanceCapabilities,
  createBrokerAccountPorts,
  createBrokerCandlePorts,
  createBrokerOrderPorts,
  createBrokerPriceStreamPorts,
  createBrokerUserDataPorts,
} from "../../../bootstrap/broker-test-support.js"

export function createScenarioBrokerPorts({ state, calls }) {
  return {
    ...createBrokerOrderPorts({
      state,
    }),
    ...createBrokerAccountPorts({
      calls,
      state,
    }),
    ...createBrokerCandlePorts(),
    ...createBrokerPriceStreamPorts({
      calls,
      state,
      subscribeResultBySymbol: {},
    }),
    ...createBrokerUserDataPorts({
      calls,
      state,
    }),
  }
}

export function createScenarioAccountSnapshot({ account, baseAsset, quoteAsset, now }) {
  const sourceTime = now() + account.snapshotSequence
  account.snapshotSequence += 1
  return new AccountSnapshot({
    balances: [
      new Balance({
        free: new Quantity({
          amount: account.baseFree,
          asset: baseAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: baseAsset,
        }),
      }),
      new Balance({
        free: new Quantity({
          amount: account.quoteFree,
          asset: quoteAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: quoteAsset,
        }),
      }),
    ],
    sourceTime,
    quoteCashFlowBaseline: [],
    portfolioBaseQuantityBaseline: [],
    additionalTrackedBaseQuantityBaseline: account.baseFree === "0"
      ? []
      : [{
        assetId: baseAsset.id,
        amount: account.baseFree,
      }],
  })
}

export function createScenarioAcknowledgedOrder({
  order,
  price,
  quantity,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: `hsr-${order.clientOrderId}`,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: order.side,
    type: order.type,
    limitPrice: new Money({
      amount: price,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: now(),
    acknowledgedAt: now(),
    updatedAt: now(),
  })
}

export function createScenarioOrderDetails({ order }) {
  const price = String(order.price ?? order.limitPrice?.amount ?? "")
  const quantity = String(order.quantity ?? order.originalQuantity?.amount ?? "")
  if (!order.clientOrderId || !price || !quantity) {
    return undefined
  }
  return {
    price,
    quantity,
  }
}

export function createScenarioOrderRejection({
  input,
  order,
  ownership,
  rejectedStrategyIds,
}) {
  if (input.rejectSide === "NONE" && input.rejectStrategyId === "NONE") {
    return false
  }
  if (input.rejectSide !== "NONE" && input.rejectSide !== order.side) {
    return false
  }
  if (input.rejectStrategyId !== "NONE" && input.rejectStrategyId !== ownership.strategyId) {
    return false
  }
  if (rejectedStrategyIds.has(ownership.strategyId)) {
    return false
  }
  rejectedStrategyIds.add(ownership.strategyId)
  return true
}

export function rejectScenarioOrder({ order, ownership, price, quantity, submissions }) {
  submissions.push(Object.freeze({
    strategyId: ownership.strategyId,
    clientOrderId: order.clientOrderId,
    side: order.side,
    price,
    quantity,
    status: "REJECTED",
    rejectionReason: `Configured production simulation rejection for ${order.side}.`,
  }))
  return {
    ok: false,
    errors: [new Error(`Simulation broker rejected the ${order.side} order.`)],
  }
}

export function acknowledgeScenarioOrder({
  order,
  ownership,
  price,
  quantity,
  state,
  submissions,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  const acknowledgedOrder = createScenarioAcknowledgedOrder({
    order,
    price,
    quantity,
    market,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
  })
  state.canonicalOrdersByBrokerId.set(acknowledgedOrder.brokerOrderId, acknowledgedOrder)
  submissions.push(Object.freeze({
    strategyId: ownership.strategyId,
    clientOrderId: acknowledgedOrder.clientOrderId,
    side: acknowledgedOrder.side,
    price,
    quantity,
    acknowledgedOrder,
  }))
  return {
    ok: true,
    data: acknowledgedOrder,
  }
}

async function submitScenarioOrder({
  order,
  input,
  state,
  submissions,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  orderOwnershipReader,
  rejectedStrategyIds,
  now,
}) {
  const details = createScenarioOrderDetails({ order })
  if (!details) {
    return {
      ok: false,
      errors: [new TypeError("Simulation broker received an incomplete order request.")],
    }
  }
  const ownership = orderOwnershipReader.current?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (!ownership?.strategyId) {
    return {
      ok: false,
      errors: [new Error("Simulation broker requires registered Harvester order ownership.")],
    }
  }
  if (createScenarioOrderRejection({
    input,
    order,
    ownership,
    rejectedStrategyIds,
  })) {
    return rejectScenarioOrder({
      order,
      ownership,
      ...details,
      submissions,
    })
  }
  return acknowledgeScenarioOrder({
    order,
    ownership,
    ...details,
    state,
    submissions,
    market,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
  })
}

export function createScenarioPlaceOrder(dependencies) {
  return async ({ order }) => submitScenarioOrder({
    ...dependencies,
    order,
  })
}

export function createScenarioBrokerLifecycle({ calls }) {
  return {
    connect: async () => {
      calls.push("connect")
      return { ok: true }
    },
    disconnect: async () => {
      calls.push("disconnect")
      return { ok: true }
    },
  }
}

export function createScenarioBrokerReadMethods({
  account,
  baseAsset,
  quoteAsset,
  marketMetadata,
  priceState,
  now,
  calls,
}) {
  return {
    getAccountSnapshot: async () => ({
      ok: true,
      data: createScenarioAccountSnapshot({
        account,
        baseAsset,
        quoteAsset,
        now,
      }),
    }),
    getSymbolFilters: async () => ({
      ok: true,
      data: marketMetadata,
    }),
    getOrderPriceBounds: async ({ symbol, side }) => {
      calls.push("getOrderPriceBounds")
      if (symbol !== marketMetadata.market.symbol || side !== "SELL") {
        return {
          ok: false,
          errors: [new TypeError("Scenario price bounds require the exact market and SELL side.")],
        }
      }
      return {
        ok: true,
        data: marketMetadata.orderPriceBounds,
      }
    },
    getPrices: async ({ symbol }) => ({
      ok: true,
      data: {
        symbol,
        price: priceState.value,
      },
    }),
  }
}

export function createScenarioCanonicalOrderLookup({ state }) {
  return async ({ symbol, orderId, clientOrderId } = {}) => {
    if ((orderId === undefined) === (clientOrderId === undefined)) {
      return {
        ok: false,
        errors: [new TypeError("Simulation canonical order lookup requires exactly one order identifier.")],
      }
    }
    const canonicalOrder = orderId !== undefined
      ? state.canonicalOrdersByBrokerId.get(String(orderId))
      : [...state.canonicalOrdersByBrokerId.values()].find((order) =>
        order.clientOrderId === clientOrderId)
    if (!canonicalOrder || canonicalOrder.market.symbol !== symbol) {
      return {
        ok: true,
        data: null,
      }
    }
    return {
      ok: true,
      data: canonicalOrder,
    }
  }
}

export function createScenarioCancelOrder({ state, submissions, now }) {
  let lastTimestamp = 0
  return async ({ order } = {}) => {
    const timestamp = Math.max(now(), Number(order.updatedAt) + 1, lastTimestamp + 1)
    if (timestamp <= Number(order.updatedAt)) {
      throw new Error("Scenario broker cancellation timestamp must advance the canonical order version")
    }
    lastTimestamp = timestamp
    const canceledOrder = new CanonicalOrder({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
      providerInstanceId: order.providerInstanceId,
      providerType: order.providerType,
      accountId: order.accountId,
      market: order.market,
      side: order.side,
      type: order.type,
      limitPrice: order.limitPrice,
      originalQuantity: order.originalQuantity,
      executedQuantity: order.executedQuantity,
      status: "CANCELED",
      createdAt: order.createdAt,
      acknowledgedAt: order.acknowledgedAt,
      updatedAt: timestamp,
      completedAt: timestamp,
    })
    state.canonicalOrdersByBrokerId.set(canceledOrder.brokerOrderId, canceledOrder)
    const submissionIndex = submissions.findIndex((submission) =>
      submission.acknowledgedOrder?.brokerOrderId === canceledOrder.brokerOrderId)
    if (submissionIndex === -1) {
      throw new Error(`Scenario cancellation for "${canceledOrder.brokerOrderId}" has no acknowledged submission record.`)
    }
    submissions[submissionIndex] = Object.freeze({
      ...submissions[submissionIndex],
      acknowledgedOrder: canceledOrder,
    })
    return {
      ok: true,
      data: canceledOrder,
    }
  }
}

export function createScenarioBrokerIdentityPorts({ providerIdentity }) {
  return {
    capabilities: createBinanceCapabilities({
      tradingMode: "testnet",
    }),
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    environment: "testnet",
    simulationOnly: true,
  }
}
