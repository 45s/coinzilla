import assert from "node:assert/strict";
import {
  createDogeReplayState,
  createDogeReplayBrokerFactory,
  startDogeReplayRuntime,
  waitForSubmittedOrder,
  waitForRecoveryCycleCompletion,
  waitForLifecycleEvent,
} from "./doge-zro-conservative-replay-runtime.js";
import {
  publishDogeReplayFullOrderFill,
  publishDogeReplayOrderFill,
} from "./doge-zro-conservative-replay-fills.js";

async function publishDogeReplayMarketPrice({ state, price }) {
  const marketPriceHandler = state.marketPriceEventHandlers.get(state.marketSymbol);
  assert.equal(
    typeof marketPriceHandler,
    "function",
    `${state.marketSymbol} must have an active market-price subscription before a price event is published.`,
  );
  await marketPriceHandler({
    eventType: "aggTrade",
    eventTime: Date.now(),
    timestamp: Date.now(),
    symbol: state.marketSymbol,
    price,
    quantity: "100",
    isBuyerMaker: false,
    wasBestPrice: true,
    aggId: Date.now(),
    firstId: Date.now(),
    lastId: Date.now(),
  });
}

export async function createDogeTradingReplay({ marketSymbol, appConfig, exchangeFilters, scenarioExpectations }) {
  const state = createDogeReplayState({ marketSymbol,
appConfig,
exchangeFilters,
scenarioExpectations });
  const brokerFactory = createDogeReplayBrokerFactory(state);
  const runtime = await startDogeReplayRuntime({ state,
appConfig,
brokerFactory });
  return {
    runtime,
    symbol: marketSymbol,
    marketConfiguration: state.marketConfiguration,
    scenarioExpectations: state.scenarioExpectations,
    submittedCanonicalOrders: state.submittedCanonicalOrders,
    confirmedCanceledOrders: state.confirmedCanceledOrders,
    brokerOrderPlacementRequests: state.brokerOrderPlacementRequests,
    receivedMarketPriceEvents: state.receivedMarketPriceEvents,
    receivedExecutionReports: state.receivedExecutionReports,
    receivedLifecycleEvents: state.receivedLifecycleEvents,
    harvesterRuntimeErrors: state.harvesterRuntimeErrors,
    waitForSubmittedOrder: (...orderArguments) => {
      const [side, occurrence = 1] = orderArguments;
      return waitForSubmittedOrder({ state,
side,
occurrence });
    },
    waitForRecoveryCycleCompletion: () => waitForRecoveryCycleCompletion(state),
    waitForLifecycleEvent: (options) => {
      const normalizedOptions = typeof options === "string"
        ? { eventName: options }
        : options
      return waitForLifecycleEvent({
        state,
        ...normalizedOptions,
      })
    },
    publishMarketPrice: (price) => publishDogeReplayMarketPrice({
      state,
      price,
    }),
    publishFullOrderFill: (fillOptions) => publishDogeReplayFullOrderFill({
      state,
      ...fillOptions,
    }),
    publishOrderFill: (fillOptions) => publishDogeReplayOrderFill({
      state,
      ...fillOptions,
    }),
  };
}
