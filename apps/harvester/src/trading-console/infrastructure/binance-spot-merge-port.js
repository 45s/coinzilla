import { ensure } from "@coinzilla/utils"

import { createBinanceSpotMergeMutationMethods } from "./binance-spot-merge-port-mutations.js"
import { createBinanceSpotMergeReadMethods } from "./binance-spot-merge-port-reads.js"
import { resultFailure } from "./binance-spot-merge-port-protocol.js"

function setSelectedSymbol({ symbol, sourceOrderIds, symbolsByOrderId }) {
  try {
    const normalizedSymbol = ensure.nonEmptyString({
      value: symbol,
      name: "symbol",
    }).trim().toUpperCase()
    const selectedIds = ensure.nonEmptyStrings({
      value: sourceOrderIds,
      name: "sourceOrderIds",
    })
    if (selectedIds.length < 2) {
      return resultFailure({
        code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
        message: "Binance merge selection requires at least two broker order IDs.",
      })
    }
    for (const brokerOrderId of selectedIds) {
      symbolsByOrderId.set(brokerOrderId, normalizedSymbol)
    }
    return { ok: true }
  } catch (cause) {
    return resultFailure({
      code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
      message: "Binance merge selection requires one symbol and valid broker order IDs.",
      cause,
    })
  }
}

function validateBrokerPort(broker) {
  ensure.plainObject({
    value: broker,
    name: "broker",
  })
  const requiredMethods = [
    "getManualOpenOrders",
    "getManualOrder",
    "getManualMarketRules",
    "getExchangeMarkets",
    "getOrderPriceBounds",
    "getOpenOrders",
    "cancelOrder",
    "placeOrder",
    "isMutationReady",
  ]
  for (const method of requiredMethods) {
    ensure.function({
      value: broker[method],
      name: ["broker.", method].join(""),
    })
  }
}

function validateAccountIdentity(identity) {
  ensure.plainObject({
    value: identity,
    name: "identity",
  })
  ensure.oneOf({
    value: identity.providerType,
    values: ["binance"],
    name: "identity.providerType",
  })
  ensure.nonEmptyString({
    value: identity.providerInstanceId,
    name: "identity.providerInstanceId",
  })
  ensure.nonEmptyString({
    value: identity.accountId,
    name: "identity.accountId",
  })
  ensure.oneOf({
    value: identity.environment,
    values: ["testnet", "live"],
    name: "identity.environment",
  })
}

/**
 * Harvester-owned Binance Spot adapter for the exchange-neutral merge use case.
 * Provider DTOs are normalized by the broker package before crossing this boundary.
 */
export function createBinanceSpotMergePort({
  broker,
  identity,
  allowOrderMutations = false,
  logger,
} = {}) {
  validateBrokerPort(broker)
  validateAccountIdentity(identity)
  const symbolsByOrderId = new Map()
  const readMethods = createBinanceSpotMergeReadMethods({
    broker,
    identity,
    symbolsByOrderId,
    logger,
  })
  const mutationMethods = createBinanceSpotMergeMutationMethods({
    broker,
    identity,
    symbolsByOrderId,
    logger,
  })
  return Object.freeze({
    setSelectedSymbol: ({ symbol, sourceOrderIds }) => setSelectedSymbol({
      symbol,
      sourceOrderIds,
      symbolsByOrderId,
    }),
    ...readMethods,
    ...mutationMethods,
    isMutationReady: () => allowOrderMutations === true && broker.isMutationReady() === true,
  })
}
