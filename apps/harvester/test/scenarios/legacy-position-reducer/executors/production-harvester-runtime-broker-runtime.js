import { addDecimal, subtractDecimal } from "@coinzilla/utils"
import { createHsrBrokerBoundary } from "../../../../src/infrastructure/scenario-runner/create-hsr-broker-boundary.js"
import { CanonicalOrder, Money, Quantity, createBrokerTestState, createOpenOrderSnapshot } from "../../../bootstrap/broker-test-support.js"
import {
  createScenarioBrokerPorts,
  createScenarioAccountSnapshot,
  createScenarioPlaceOrder,
  createScenarioBrokerLifecycle,
  createScenarioBrokerReadMethods,
  createScenarioCanonicalOrderLookup,
  createScenarioCancelOrder,
  createScenarioBrokerIdentityPorts,
} from "./production-harvester-runtime-broker-ports.js"

export function createScenarioBrokerInstance({
  input,
  state,
  calls,
  submissions,
  rejectedStrategyIds,
  account,
  priceState,
  market,
  marketMetadata,
  baseAsset,
  quoteAsset,
  providerIdentity,
  orderOwnershipReader,
  now,
}) {
  const orderPorts = createScenarioBrokerPorts({
    state,
    calls,
  })
  const cancelSimulatedOrder = createScenarioCancelOrder({
    state,
    submissions,
    now,
  })
  return {
    ...orderPorts,
    cancelSimulatedOrder,
    getCanonicalOrder: createScenarioCanonicalOrderLookup({ state }),
    ...createScenarioBrokerLifecycle({
      calls,
    }),
    ...createScenarioBrokerReadMethods({
      account,
      baseAsset,
      quoteAsset,
      marketMetadata,
      priceState,
      now,
      calls,
    }),
    ...createScenarioBrokerIdentityPorts({ providerIdentity }),
    submitSimulatedOrder: createScenarioPlaceOrder({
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
    }),
  }
}

export function sumCommissionAmountForAsset({ fill, assetId }) {
  if (typeof assetId !== "string" || !assetId) {
    return "0"
  }
  let total = "0"
  for (const commission of fill.commissions ?? []) {
    if (commission.amount.asset.id === assetId) {
      total = addDecimal({
        left: total,
        right: commission.amount.amount,
      })
    }
  }
  return total
}

export function createScenarioBalanceUpdater({ account }) {
  return (fill) => {
    const isBuy = fill.side === "BUY"
    const baseCommission = sumCommissionAmountForAsset({
      fill,
      assetId: fill.quantity?.asset?.id,
    })
    const quoteCommission = sumCommissionAmountForAsset({
      fill,
      assetId: fill.quoteQuantity?.asset?.id,
    })
    const baseQuantity = isBuy
      ? subtractDecimal({
        left: fill.quantity.amount,
        right: baseCommission,
      })
      : addDecimal({
        left: fill.quantity.amount,
        right: baseCommission,
      })
    const quoteQuantity = isBuy
      ? addDecimal({
        left: fill.quoteQuantity.amount,
        right: quoteCommission,
      })
      : subtractDecimal({
        left: fill.quoteQuantity.amount,
        right: quoteCommission,
      })
    const baseOperation = isBuy ? addDecimal : subtractDecimal
    const quoteOperation = isBuy ? subtractDecimal : addDecimal
    account.baseFree = baseOperation({
      left: account.baseFree,
      right: baseQuantity,
    })
    account.quoteFree = quoteOperation({
      left: account.quoteFree,
      right: quoteQuantity,
    })
  }
}

export function createScenarioBrokerState({
  input,
  market,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  const { externalOpenOrderSymbol } = input
  const externalOpenOrders = externalOpenOrderSymbol
    ? [createOpenOrderSnapshot({
      order: new CanonicalOrder({
        clientOrderId: `external-client-${externalOpenOrderSymbol}`,
        brokerOrderId: `external-broker-${externalOpenOrderSymbol}`,
        providerInstanceId: providerIdentity.providerInstanceId,
        providerType: providerIdentity.providerType,
        accountId: providerIdentity.accountId,
        market,
        side: "BUY",
        type: "LIMIT",
        limitPrice: new Money({
          amount: input.marketPrice,
          asset: quoteAsset,
        }),
        originalQuantity: new Quantity({
          amount: "1",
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
      }),
    })]
    : []
  return {
    state: createBrokerTestState({ externalOpenOrders }),
    calls: [],
    submissions: [],
    orderOwnershipReader: { current: undefined },
    rejectedStrategyIds: new Set(),
    account: {
      baseFree: String(input.baseBalanceFree ?? "0"),
      quoteFree: String(input.quoteBalanceFree),
      snapshotSequence: 0,
    },
    priceState: {
      value: String(input.initialBuyPrice),
    },
  }
}

export function createScenarioBrokerRuntime({ dependencies }) {
  return createScenarioBrokerInstance(dependencies)
}

export function createScenarioBrokerResult({
  rawBroker,
  brokerBoundary,
  brokerBoundaryTrace,
  state,
  submissions,
  orderOwnershipReader,
  account,
  priceState,
  calls,
}) {
  return Object.freeze({
    broker: brokerBoundary.broker,
    state,
    submissions,
    orderOwnershipReader,
    brokerBoundaryTrace,
    getPriceBoundsCallCount: () => calls.filter((call) => call === "getOrderPriceBounds").length,
    getBlockedBrokerOperations: brokerBoundary.getBlockedOperations,
    emitPrice: (...arguments_) => rawBroker.emitPrice(...arguments_),
    emitBookTicker: (...arguments_) => rawBroker.emitBookTicker(...arguments_),
    emitUserDataEvent: (...arguments_) => rawBroker.emitUserDataEvent(...arguments_),
    setCurrentPrice: (price) => {
      priceState.value = String(price)
    },
    applyFillToBalances: createScenarioBalanceUpdater({ account }),
  })
}

export function createScenarioBroker({
  input,
  market,
  marketMetadata,
  baseAsset,
  quoteAsset,
  providerIdentity,
  now,
}) {
  const brokerState = createScenarioBrokerState({
    input,
    market,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
  })
  const dependencies = {
    input,
    market,
    marketMetadata,
    baseAsset,
    quoteAsset,
    providerIdentity,
    now,
    ...brokerState,
  }
  const rawBroker = createScenarioBrokerRuntime({ dependencies })
  const brokerBoundaryTrace = []
  const brokerBoundary = createHsrBrokerBoundary({
    broker: rawBroker,
    trace: brokerBoundaryTrace,
  })
  return createScenarioBrokerResult({
    rawBroker,
    brokerBoundary,
    brokerBoundaryTrace,
    ...brokerState,
  })
}
