import { BASE_ASSET, QUOTE_ASSET, MARKET, NOW, APP_CONFIG, CanonicalOrder, Commission, Fill, Money, Quantity, multiplyDecimal, StrategyId, createUserDataEventHandler, recordProcessStarted, recordConfigurationBaseline } from "./shared.js"
import { readOperationalStateRecords } from "./runtime.js"

export function createBook({ bid, ask }) {
  return {
    symbol: MARKET.symbol,
    bestBidPrice: bid,
    bestBidQuantity: "1000",
    bestAskPrice: ask,
    bestAskQuantity: "1000",
    timestamp: NOW,
  }
}

export async function publishMarket({ engine, price, bid, ask }) {
  await engine.processBookTicker({
    symbol: MARKET.symbol,
    bookTicker: createBook({
      bid,
      ask,
    }),
  })
  const result = await engine.processMarketPrice({
    symbol: MARKET.symbol,
    priceEvent: {
      symbol: MARKET.symbol,
      price,
      timestamp: NOW,
    },
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? new Error("Production Conservative market evaluation failed")
  }
  return result
}

export function createTerminalOrder({ order, executedAt }) {
  return new CanonicalOrder({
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
    executedQuantity: new Quantity({
      amount: order.originalQuantity.amount,
      asset: BASE_ASSET,
    }),
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt ?? executedAt,
    updatedAt: executedAt,
    completedAt: executedAt,
  })
}

export function createFill({ order, tradeId, commissionAsset, commissionAmount, executedAt }) {
  const price = order.limitPrice.amount
  const quantity = order.originalQuantity.amount
  const quoteQuantity = multiplyDecimal({
    left: price,
    right: quantity,
  })
  return new Fill({
    tradeId,
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: MARKET,
    side: order.side,
    price: new Money({
      amount: price,
      asset: QUOTE_ASSET,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: BASE_ASSET,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: QUOTE_ASSET,
    }),
    commissions: commissionAmount === "0"
      ? []
      : [new Commission({
          amount: new Money({
            amount: commissionAmount,
            asset: commissionAsset,
          }),
        })],
    commissionStatus: "COMPLETE",
    executedAt,
  })
}

export async function deliverTerminalFill({ runtime, order, tradeId, commissionAsset, commissionAmount, executedAt }) {
  const fill = createFill({
    order,
    tradeId,
    commissionAsset,
    commissionAmount,
    executedAt,
  })
  runtime.userDataEventHandler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: createTerminalOrder({
        order,
        executedAt,
      }),
      fill,
    },
  })
  await runtime.userDataState.eventQueue
  if (runtime.userDataState.accountingFailed || runtime.userDataState.safetyHaltRequired) {
    throw new Error(`Production bootstrap user-data handler failed for ${tradeId}: ${runtime.userDataState.status}`)
  }
  return fill
}

export function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: actual === expected,
    actual,
    expected,
  })
}

export function createTraceStep({ id, source, label, outputs }) {
  return Object.freeze({
    id,
    kind: "production-application-flow",
    source,
    label,
    inputs: {},
    outputs,
  })
}

export async function persistProcessStart({ store }) {
  const baseline = await recordConfigurationBaseline({
    operationalStateStore: store,
    appConfig: APP_CONFIG,
  })
  if (baseline?.ok !== true || baseline.data?.durable !== true) {
    throw baseline?.errors?.[0] ?? new Error("Scenario configuration baseline simulated commit was not acknowledged")
  }
  const result = await recordProcessStarted({
    operationalStateStore: store,
    configurationFingerprint: baseline.data.fingerprint,
    strategyName: baseline.data.strategyName,
    markets: baseline.data.markets,
    tradingEnabled: true,
  })
  if (result?.ok !== true || result.data?.durable !== true) {
    throw result?.errors?.[0] ?? new Error("Scenario process-start simulated commit was not acknowledged")
  }
}

export function createBuyAdmissionDiagnostic({ runtime, buyEvaluation }) {
  return JSON.stringify({
    marketEvaluation: buyEvaluation?.data ?? buyEvaluation,
    pausedMarkets: runtime.engine.getPausedMarkets(),
    recoveryIntents: runtime.engine.getRecoveryIntents(),
    submittedOrders: runtime.brokerState.orders.map((order) => ({
      side: order.side,
      price: order.price,
      quantity: order.quantity,
    })),
    publishedEvents: runtime.eventPublisher.events.map((event) => ({
      name: event.name,
      data: event.data,
    })),
    accountSnapshot: runtime.brokerState.accountSnapshot,
  })
}

export async function appendBuyFillTrace({ runtime, trace, buyFill }) {
  const records = await readOperationalStateRecords({ store: runtime.store })
  trace.push(createTraceStep({
    id: "ada-buy-ingested",
    source: "createUserDataEventHandler.processOrderUpdate",
    label: "Production user-data event workflow reconciled and accounted the BUY fill",
    outputs: {
      fillId: buyFill.id,
      fillFactCount: records.filter((record) =>
        record.factType === "EXECUTION_FILL_APPLIED").length,
      positionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).baseQuantity.amount,
    },
  }))
}

export async function executeBuyStage({
    runtime,
    trace,
    signal,
  }) {
  const buyEvaluation = await publishMarket({
    engine: runtime.engine,
    price: "0.1524",
    bid: "0.1523",
    ask: "0.1525",
  })
  const buyOrder = runtime.engine.getOrders().find((order) => order.side === "BUY")
  if (!buyOrder) {
    throw new Error(createBuyAdmissionDiagnostic({
      runtime,
      buyEvaluation,
    }))
  }
  trace.push(createTraceStep({
    id: "ada-buy-submitted",
    source: "createHarvesterTradingEngine.processMarketPrice",
    label: "Production engine evaluated ADA and submitted the BUY through the simulated broker",
    outputs: {
      clientOrderId: buyOrder.clientOrderId,
      brokerOrderId: buyOrder.brokerOrderId,
      price: buyOrder.limitPrice.amount,
      quantity: buyOrder.originalQuantity.amount,
      brokerSubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "BUY").length,
    },
  }))
  const buyBaseCommission = multiplyDecimal({
    left: buyOrder.originalQuantity.amount,
    right: "0.001",
  })
  const buyFill = await deliverTerminalFill({
    runtime,
    order: buyOrder,
    tradeId: "dsr-ada-buy-fill",
    commissionAsset: BASE_ASSET,
    commissionAmount: buyBaseCommission,
    executedAt: NOW + 1,
  })
  await appendBuyFillTrace({
    runtime,
    trace,
    buyFill,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  return {
    buyOrder,
    buyFill,
  }
}

export async function submitRecoverySell({
    runtime,
    trace,
  }) {
  await publishMarket({
    engine: runtime.engine,
    price: "0.16",
    bid: "0.1531",
    ask: "0.1533",
  })
  const sellOrder = runtime.engine.getOrders().find((order) => order.side === "SELL")
  if (!sellOrder) {
    throw new Error("Production Conservative engine did not submit the recovery SELL after the ADA BUY fill")
  }
  trace.push(createTraceStep({
    id: "ada-recovery-sell-submitted",
    source: "createHarvesterTradingEngine.processMarketPrice",
    label: "Production Conservative evaluator and order orchestration submitted the recovery SELL",
    outputs: {
      clientOrderId: sellOrder.clientOrderId,
      brokerOrderId: sellOrder.brokerOrderId,
      price: sellOrder.limitPrice.amount,
      quantity: sellOrder.originalQuantity.amount,
      brokerSubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "SELL").length,
    },
  }))
  return sellOrder
}

export async function ingestRecoverySellFill({
    runtime,
    trace,
    sellOrder,
  }) {
  const sellGross = multiplyDecimal({
    left: sellOrder.limitPrice.amount,
    right: sellOrder.originalQuantity.amount,
  })
  const sellQuoteCommission = multiplyDecimal({
    left: sellGross,
    right: "0.001",
  })
  const sellFill = await deliverTerminalFill({
    runtime,
    order: sellOrder,
    tradeId: "dsr-ada-recovery-sell-fill",
    commissionAsset: QUOTE_ASSET,
    commissionAmount: sellQuoteCommission,
    executedAt: NOW + 2,
  })
  const records = await readOperationalStateRecords({ store: runtime.store })
  trace.push(createTraceStep({
    id: "ada-recovery-sell-ingested",
    source: "createUserDataEventHandler.processOrderUpdate",
    label: "Production terminal SELL reconciliation, accounting, completion gate, and production completion recorder ran and the simulated store accepted the commit",
    outputs: {
      fillId: sellFill.id,
      completionFactCount: records.filter((record) =>
        record.factType === "RECOVERY_CYCLE_COMPLETED").length,
      activeOrders: runtime.engine.getActiveOrders().length,
      activePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).baseQuantity.amount,
      freePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).freeBaseQuantity.amount,
    },
  }))
  trace.push(createTraceStep({
    id: "ada-bootstrap-user-data-reevaluation",
    source: "createUserDataEventHandler.finalizeUserDataEvent",
    label: "Production bootstrap finalizer re-evaluated the market after the terminal SELL and ran the residual dust completion gate",
    outputs: {
      completionFactCount: records.filter((record) =>
        record.factType === "RECOVERY_CYCLE_COMPLETED").length,
      activePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).baseQuantity.amount,
      freePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).freeBaseQuantity.amount,
    },
  }))
  return sellFill
}

export async function executeSellStage({
    runtime,
    trace,
    signal,
  }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const sellOrder = await submitRecoverySell({
    runtime,
    trace,
  })
  const sellFill = await ingestRecoverySellFill({
    runtime,
    trace,
    sellOrder,
  })
  return {
    sellOrder,
    sellFill,
  }
}
