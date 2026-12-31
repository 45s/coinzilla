import assert from "node:assert/strict";
import {
  Asset,
  Balance,
  CanonicalOrder,
  Commission,
  Fill,
  Money,
  Order,
  Quantity,
} from "@coinzilla/entities";
import { BinanceWebSocketBroker } from "@coinzilla/brokers";
import { multiplyDecimal, subtractDecimal } from "@coinzilla/utils";
import { createBinanceBrokerAdapter } from "../../src/infrastructure/brokers/binance-broker-adapter.js";
import { startHarvester } from "../../src/bootstrap/start-harvester.js";

function createOpenOrderSnapshot({ order }) {
  const openOrder = new Order({
    symbol: order.market.symbol,
    type: order.type,
    side: order.side,
    quantity: Number(subtractDecimal({
      left: order.originalQuantity.amount,
      right: order.executedQuantity.amount,
    })),
    price: Number(order.limitPrice.amount),
    id: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
  });
  openOrder.originalPrice = order.limitPrice.amount;
  openOrder.originalQuantity = order.originalQuantity.amount;
  openOrder.executedQuantity = order.executedQuantity.amount;
  openOrder.status = order.status === "OPEN" ? "NEW" : "PARTIALLY_FILLED";
  return openOrder;
}

export function createExchangeMarketMetadata({ marketSymbol, appConfig, exchangeFilters = {} }) {
  const baseAsset = marketSymbol.slice(0, -4);
  const marketConfiguration = appConfig.strategies.CG_coinGrabber.pairs[marketSymbol];
  const {
    tickSize = marketConfiguration.pricePrecision === 5 ? "0.00001" : "0.001",
    minQty = marketConfiguration.quantityPrecision === 0 ? "1" : "0.01",
    stepSize = marketConfiguration.quantityPrecision === 0 ? "1" : "0.01",
    minNotional = "5",
  } = exchangeFilters;
  return {
    symbol: marketSymbol,
    baseAsset,
    quoteAsset: "USDT",
    orderTypes: ["LIMIT", "LIMIT_MAKER", "MARKET"],
    filters: [
      {
        filterType: "PRICE_FILTER",
        minPrice: "0",
        maxPrice: "100000",
        tickSize,
      },
      {
        filterType: "LOT_SIZE",
        minQty,
        maxQty: "100000000",
        stepSize,
      },
      {
        filterType: "MIN_NOTIONAL",
        minNotional,
        applyToMarket: true,
        avgPriceMins: 5,
      },
    ],
  };
}

export function createScenarioExpectations() {
  return {
    initialPrice: "0.07161000",
    buyPrice: "0.07157",
    nextBuyPrice: "0.07153",
    sellPrice: "0.07203",
    sellFillPrice: "0.07204",
    expectedSellQuantity: "398",
    expectedFreeQuantity: "1.6",
    expectedProfit: "0.01524808",
  };
}

export function createDogeReplayState({ marketSymbol, appConfig, exchangeFilters, scenarioExpectations }) {
  return {
    marketSymbol,
    marketConfiguration: appConfig.strategies.CG_coinGrabber.pairs[marketSymbol],
    dogeExchangeInfo: createExchangeMarketMetadata({ marketSymbol,
appConfig,
exchangeFilters }),
    scenarioExpectations: scenarioExpectations ?? createScenarioExpectations(),
    submittedCanonicalOrders: [],
    brokerOrderPlacementRequests: [],
    receivedMarketPriceEvents: [],
    receivedExecutionReports: [],
    receivedLifecycleEvents: [],
    lifecycleEventWaiters: [],
    harvesterRuntimeErrors: [],
    marketPriceEventHandlers: new Map(),
    exchangeOpenOrders: new Map(),
    exchangeOrderHistory: new Map(),
    exchangeCanonicalFills: new Map(),
    baseBalanceFree: "0",
    quoteBalanceFree: "1000",
    appliedFillIds: new Set(),
    confirmedCanceledOrders: [],
    submittedOrderWaiters: [],
    nextExchangeOrderId: 1,
    publishUserDataEvent: undefined,
    recoveryCycleCompletionResult: undefined,
    recoveryCycleCompletionWaiter: undefined,
  };
}

export function notifyOrderWaiters(state) {
  for (let index = state.submittedOrderWaiters.length - 1; index >= 0; index -= 1) {
    const waiter = state.submittedOrderWaiters[index];
    if (!waiter.isReady()) {
      continue;
    }
    state.submittedOrderWaiters.splice(index, 1);
    waiter.resolve();
  }
}

export function waitForSubmittedOrder({ state, side, occurrence = 1 }) {
  const matches = (order) => order.market.symbol === state.marketSymbol && order.side === side;
  const getOrders = () => state.submittedCanonicalOrders.filter(matches);
  const existing = getOrders();
  if (existing.length >= occurrence) {
    return Promise.resolve(existing[occurrence - 1]);
  }
  return new Promise((...settlers) => {
    const [resolve, reject] = settlers;
    const timeoutRef = { current: undefined };
    const waiter = {
      matches,
      isReady: () => getOrders().length >= occurrence,
      resolve: () => {
        clearTimeout(timeoutRef.current);
        resolve(getOrders()[occurrence - 1]);
      },
    };
    timeoutRef.current = setTimeout(() => {
      const index = state.submittedOrderWaiters.indexOf(waiter);
      if (index >= 0) {
        state.submittedOrderWaiters.splice(index, 1);
      }
      reject(new Error(
        `Timed out waiting for ${state.marketSymbol} ${side} order #${occurrence}; observed ${getOrders().length} matching orders`,
      ));
    }, 5000);
    state.submittedOrderWaiters.push(waiter);
  });
}

export function waitForRecoveryCycleCompletion(state) {
  if (state.recoveryCycleCompletionResult) {
    return Promise.resolve(state.recoveryCycleCompletionResult);
  }
  return new Promise((...settlers) => {
    const [resolve, reject] = settlers;
    const timeoutRef = { current: undefined };
    const resolveCycle = (data) => {
      clearTimeout(timeoutRef.current);
      resolve(data);
    };
    timeoutRef.current = setTimeout(() => {
      if (state.recoveryCycleCompletionWaiter === resolveCycle) {
        state.recoveryCycleCompletionWaiter = undefined;
      }
      reject(new Error(`Timed out waiting for recovery.cycle_completed for ${state.marketSymbol}`));
    }, 5000);
    state.recoveryCycleCompletionWaiter = resolveCycle;
  });
}

export function notifyLifecycleEventWaiters({ state, event }) {
  const matchingEvents = state.receivedLifecycleEvents.filter(({ name }) => name === event.name)
  const matchingWaiters = state.lifecycleEventWaiters.filter(({ eventName, occurrence }) =>
    eventName === event.name && matchingEvents.length >= occurrence)
  state.lifecycleEventWaiters = state.lifecycleEventWaiters.filter(
    (waiter) => !matchingWaiters.includes(waiter),
  )
  for (const waiter of matchingWaiters) {
    clearTimeout(waiter.timeout)
    waiter.resolve(matchingEvents[waiter.occurrence - 1])
  }
}

export function waitForLifecycleEvent({ state, eventName, occurrence = 1 }) {
  if (!Number.isInteger(occurrence) || occurrence < 1) {
    throw new RangeError("Lifecycle event occurrence must be a positive integer")
  }
  const existing = state.receivedLifecycleEvents.filter(({ name }) => name === eventName)
  if (existing.length >= occurrence) {
    return Promise.resolve(existing[occurrence - 1])
  }
  return new Promise((...settlers) => {
    const [resolve, reject] = settlers
    const waiter = {
      eventName,
      occurrence,
      resolve,
      timeout: undefined,
    }
    waiter.timeout = setTimeout(() => {
      state.lifecycleEventWaiters = state.lifecycleEventWaiters.filter((candidate) => candidate !== waiter)
      reject(new Error(
        `Timed out waiting for ${eventName} occurrence ${occurrence} for ${state.marketSymbol}; observed events: ${state.receivedLifecycleEvents.map(({ name }) => name).join(", ")}; runtime errors: ${state.harvesterRuntimeErrors.map((error) => error.message ?? String(error)).join("; ")} `,
      ))
    }, 5000)
    state.lifecycleEventWaiters.push(waiter)
  })
}

export function createDogeReplayTradingRequest(state) {
  return async (...requestArguments) => {
    const [method, params = {}] = requestArguments;
    if (method === "order.place") {
      state.brokerOrderPlacementRequests.push({ method,
params: { ...params } });
    }
    if (method === "exchangeInfo") {
      return { data: { symbols: [state.dogeExchangeInfo] } };
    }
    if (method === "myFilters") {
      return { data: { symbolFilters: [],
exchangeFilters: [],
assetFilters: [] } };
    }
    if (method === "ticker.price") {
      return { data: { symbol: state.marketSymbol,
price: state.scenarioExpectations.initialPrice } };
    }
    if (method === "order.place") {
      const timestamp = Date.now();
      return {
        data: {
          symbol: params.symbol,
          orderId: state.nextExchangeOrderId++,
          clientOrderId: params.newClientOrderId,
          price: params.price,
          origQty: params.quantity,
          executedQty: "0",
          status: "NEW",
          type: params.type,
          side: params.side,
          time: timestamp,
          updateTime: timestamp,
        },
      };
    }
    throw new Error(`Unexpected simulated Binance RPC method: ${method}`);
  };
}

export function createDogeReplayCanonicalOrderCreator({ state, broker }) {
  const createCanonicalOrder = broker.createCanonicalOrder.bind(broker);
  return async (order) => {
    const result = await createCanonicalOrder(order);
    if (result?.ok) {
      const canonicalOrder = result.data;
      state.submittedCanonicalOrders.push({
        clientOrderId: canonicalOrder.clientOrderId,
        brokerOrderId: canonicalOrder.brokerOrderId,
        market: canonicalOrder.market,
        side: canonicalOrder.side,
        type: canonicalOrder.type,
        limitPrice: canonicalOrder.limitPrice,
        originalQuantity: canonicalOrder.originalQuantity,
        executedQuantity: canonicalOrder.executedQuantity,
        status: canonicalOrder.status,
        createdAt: canonicalOrder.createdAt,
        acknowledgedAt: canonicalOrder.acknowledgedAt,
        updatedAt: canonicalOrder.updatedAt,
        completedAt: canonicalOrder.completedAt,
        price: canonicalOrder.limitPrice.amount,
        quantity: canonicalOrder.originalQuantity.amount,
      });
      state.exchangeOpenOrders.set(canonicalOrder.clientOrderId, canonicalOrder);
      state.exchangeOrderHistory.set(canonicalOrder.brokerOrderId, canonicalOrder);
      notifyOrderWaiters(state);
    }
    return result;
  };
}

export function createDogeReplayCanonicalFill({ executionFill, brokerOrderId, order }) {
  const commissionAsset = executionFill.commissionAsset === order.market.baseAsset.code
    ? order.market.baseAsset
    : order.market.quoteAsset;
  const commissions = executionFill.commissionAmount && executionFill.commissionAmount !== "0"
    ? [new Commission({
      amount: new Money({
        amount: executionFill.commissionAmount,
        asset: commissionAsset,
      }),
    })]
    : [];
  const quoteQuantity = multiplyDecimal({
    left: executionFill.price,
    right: executionFill.quantity,
  });
  return new Fill({
    tradeId: String(executionFill.tradeId ?? executionFill.id),
    brokerOrderId,
    market: order.market,
    side: executionFill.side,
    price: new Money({
      amount: executionFill.price,
      asset: order.market.quoteAsset,
    }),
    quantity: new Quantity({
      amount: executionFill.quantity,
      asset: order.market.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: order.market.quoteAsset,
    }),
    liquidityRole: executionFill.isMaker ? "MAKER" : "TAKER",
    executedAt: executionFill.time,
    commissions,
    commissionStatus: "COMPLETE",
  });
}

export function recordDogeReplayExecutionFill({ state, executionFill }) {
  const fillOrderId = executionFill?.brokerOrderId ?? executionFill?.orderId;
  if (fillOrderId === undefined || fillOrderId === null) {
    return;
  }
  const brokerOrderId = String(fillOrderId);
  const order = state.exchangeOrderHistory.get(brokerOrderId);
  if (!order) {
    return;
  }
  const canonicalFill = createDogeReplayCanonicalFill({
    executionFill,
    brokerOrderId,
    order,
  });
  const canonicalFills = state.exchangeCanonicalFills.get(brokerOrderId) ?? [];
  if (!canonicalFills.some(({ id }) => id === canonicalFill.id)) {
    canonicalFills.push(canonicalFill);
  }
  state.exchangeCanonicalFills.set(brokerOrderId, canonicalFills);
}

export function createDogeReplayUserDataSubscription(state) {
  return async ({ onEvent }) => {
    state.publishUserDataEvent = (message) => {
      state.receivedExecutionReports.push(message.event);
      recordDogeReplayExecutionFill({
        state,
        executionFill: message.event?.fill,
      });
      return onEvent(message);
    };
    return { data: { disconnect: async () => {} } };
  };
}

export function createDogeReplayCandleHistory(state) {
  return async ({ symbol: requestedSymbol, interval, limit = 101 } = {}) => {
    if (requestedSymbol !== state.marketSymbol || interval !== "1m") {
      throw new Error(`Unexpected simulated candle request: ${requestedSymbol} ${interval}`);
    }
    return {
      ok: true,
      data: Array.from({ length: Math.min(limit, 101) }, (...values) => {
        const [, index] = values;
        return {
          symbol: requestedSymbol,
          interval,
          openTime: index * 60_000,
          closeTime: index * 60_000 + 59_999,
          open: "1",
          high: "1.1",
          low: "0.9",
          close: "1",
          volume: "1",
          isClosed: index < Math.min(limit, 101) - 1,
        };
      }),
    };
  };
}

export function createDogeReplayCandleSubscription() {
  return async ({ symbol: requestedSymbol, interval, onCandle } = {}) => {
    for (const index of [100, 101, 102]) {
      await onCandle({
        symbol: requestedSymbol,
        interval,
        openTime: index * 60_000,
        closeTime: index * 60_000 + 59_999,
        open: "1",
        high: "1.1",
        low: "0.9",
        close: "1",
        volume: "1",
        isClosed: true,
      });
    }
    return {
      ok: true,
      data: {
        stream: `${requestedSymbol.toLowerCase()}@kline_${interval}`,
        unsubscribe: async () => {},
      },
    };
  };
}

export function createDogeReplayPriceSubscription(state) {
  return async ({ subscribedSymbol, symbol: requestedSymbol, onPrice }) => {
    const targetMarketSymbol = requestedSymbol ?? subscribedSymbol ?? state.marketSymbol;
    state.marketPriceEventHandlers.set(targetMarketSymbol, (event) => {
      state.receivedMarketPriceEvents.push(event);
      return onPrice(event);
    });
    return { ok: true,
data: { unsubscribe: async () => {} } };
  };
}

export function createDogeReplayCancelOrder(state) {
  return async ({ orderId } = {}) => {
    const brokerOrderId = String(orderId);
    const order = state.exchangeOrderHistory.get(brokerOrderId);
    if (!order) {
      return { ok: false,
errors: [new Error("simulated exchange order not found")] };
    }
    const timestamp = Date.now();
    const canceledCanonicalOrder = new CanonicalOrder({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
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
    });
    state.exchangeOpenOrders.delete(order.clientOrderId);
    state.exchangeOrderHistory.set(brokerOrderId, canceledCanonicalOrder);
    state.confirmedCanceledOrders.push(canceledCanonicalOrder);
    return { ok: true,
data: canceledCanonicalOrder };
  };
}

export function configureDogeReplayBrokerConnection({ broker, state }) {
  broker.connect = async () => { broker.connected = true; };
  broker.disconnect = async () => { broker.connected = false; };
  broker.tradingConnection.request = createDogeReplayTradingRequest(state);
  broker.createCanonicalOrder = createDogeReplayCanonicalOrderCreator({
    state,
    broker,
  });
  broker.cancelOrder = createDogeReplayCancelOrder(state);
}

export function configureDogeReplayBrokerQueries({ broker, state }) {
  broker.getOpenOrders = async ({ symbol: requestedSymbol } = {}) => ({
    ok: true,
    data: [...state.exchangeOpenOrders.values()]
      .filter((order) => !requestedSymbol || order.market.symbol === requestedSymbol)
      .map((order) => createOpenOrderSnapshot({ order })),
  });
  broker.getFills = async ({ orderId } = {}) => ({
    ok: true,
    data: state.exchangeCanonicalFills.get(String(orderId)) ?? [],
  });
  broker.getCanonicalOrderHistory = async ({ orderId, symbol: requestedSymbol } = {}) => ({
    ok: true,
    data: [...state.exchangeOrderHistory.values()].filter((order) =>
      (!orderId || order.brokerOrderId === String(orderId)) &&
      (!requestedSymbol || order.market.symbol === requestedSymbol)),
  });
  broker.getCanonicalOrder = async () => ({
    ok: false,
    errors: [new Error("not found")],
  });
  broker.getAccountSnapshot = async () => ({
    ok: true,
    data: {
      sourceTime: Date.now(),
      balances: [state.marketSymbol.slice(0, -4), "USDT"].map((code) => {
        const asset = new Asset({
          id: code.toLowerCase(),
          code,
        });
        return new Balance({
          free: new Quantity({
            amount: code === "USDT" ? state.quoteBalanceFree : state.baseBalanceFree,
            asset,
          }),
          locked: new Quantity({
            amount: "0",
            asset,
          }),
        });
      }),
    },
  });
}

export function configureDogeReplayBrokerSubscriptions({ broker, state }) {
  broker.userDataSession.subscribe = createDogeReplayUserDataSubscription(state);
  broker.getCandles = createDogeReplayCandleHistory(state);
  broker.subscribeForCandles = createDogeReplayCandleSubscription();
  broker.subscribeForPrices = createDogeReplayPriceSubscription(state);
  broker.subscribeForBookTicker = async () => ({
    ok: true,
    data: {
      unsubscribe: async () => {},
    },
  });
}

export function createDogeReplayBrokerFactory(state) {
  return ({ config: brokerConfig, logger }) => {
    const broker = new BinanceWebSocketBroker({
      apiKey: brokerConfig.apiKey,
      apiSecret: brokerConfig.apiSecret,
      tradingMode: brokerConfig.tradingMode,
      logger,
    });
    configureDogeReplayBrokerConnection({
      broker,
      state,
    });
    configureDogeReplayBrokerQueries({
      broker,
      state,
    });
    configureDogeReplayBrokerSubscriptions({
      broker,
      state,
    });
    return broker;
  };
}

export async function startDogeReplayRuntime({ state, appConfig, brokerFactory }) {
  const runtime = await startHarvester({
    loadConfig: async () => appConfig,
    env: {
      BINANCE_API_KEY: "key",
      BINANCE_API_SECRET_KEY: "secret",
      NODE_ENV: "development",
      TRADING_MODE: "testnet",
    },
    brokerAdapterFactory: ({ config, logger }) => createBinanceBrokerAdapter({
      config,
      logger,
      brokerFactory,
    }),
    eventPublisher: {
      publish: (event) => {
        state.receivedLifecycleEvents.push(event);
        notifyLifecycleEventWaiters({
          state,
          event,
        });
        if (event.name === "recovery.cycle_completed") {
          state.recoveryCycleCompletionResult = event.data;
          state.recoveryCycleCompletionWaiter?.(event.data);
          state.recoveryCycleCompletionWaiter = undefined;
        }
        return { ok: true };
      },
      flush: async () => ({ ok: true,
durable: true }),
      flushWrites: async () => ({ ok: true,
durable: true }),
    },
    logger: {
      info() {},
      debug() {},
      error: (entry) => state.harvesterRuntimeErrors.push(entry),
    },
  });
  assert.equal(runtime.userDataReady, true, "The replay must finish user-data reconciliation before accepting simulated market events.");
  return runtime;
}

