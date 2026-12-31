import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import {
  createScenarioLogger,
  createScenarioEventPublisher,
  createScenarioOperationalStateStore,
  createScenarioRuntimeInput,
  createScenarioMarket,
  createScenarioOperationalConfig,
} from "./production-harvester-runtime-support.js"
export { createScenarioOperationalStateStore } from "./production-harvester-runtime-support.js"
import { createScenarioBroker } from "./production-harvester-runtime-broker-runtime.js"

function createScenarioProviderIdentity({ definition }) {
  return Object.freeze({
    providerInstanceId: "scenario-runner-simulation",
    providerType: "binance",
    accountId: `scenario-${definition.id}`,
  })
}

function createScenarioRuntimeContext({
  brokerContext,
  store,
  marketContext,
  input,
  now,
  advanceClock,
  loggerRecords,
  orderOwnershipReader,
}) {
  let marketDataStarted = false
  function setOrderOwnershipReader({ readOwnership }) {
    if (typeof readOwnership !== "function") {
      throw new TypeError("Scenario order ownership reader must be a function.")
    }
    orderOwnershipReader.current = readOwnership
  }
  async function startMarketDataOnce({ startMarketData }) {
    if (marketDataStarted) {
      return
    }
    await startMarketData()
    marketDataStarted = true
  }
  return Object.freeze({
    brokerState: brokerContext.state,
    submissions: brokerContext.submissions,
    emitPrice: brokerContext.emitPrice,
    emitBookTicker: brokerContext.emitBookTicker,
    emitUserDataEvent: brokerContext.emitUserDataEvent,
    brokerBoundaryTrace: brokerContext.brokerBoundaryTrace,
    getPriceBoundsCallCount: brokerContext.getPriceBoundsCallCount,
    getBlockedBrokerOperations: brokerContext.getBlockedBrokerOperations,
    store,
    market: marketContext.market,
    baseAsset: marketContext.baseAsset,
    quoteAsset: marketContext.quoteAsset,
    input,
    now,
    advanceClock,
    setCurrentPrice: brokerContext.setCurrentPrice,
    startMarketDataOnce,
    applyFillToBalances: brokerContext.applyFillToBalances,
    setOrderOwnershipReader,
    loggerRecords,
  })
}

function createHarvesterStartupOptions({
  definition,
  input,
  providerIdentity,
  broker,
  store,
  now,
  logger,
  scenarioContext,
}) {
  const eventPublisher = createScenarioEventPublisher()
  return {
    appConfig: createScenarioOperationalConfig({
      definition,
      input,
    }),
    env: {
      NODE_ENV: "test",
      TRADING_MODE: "testnet",
      DEBUG_LPR_SELL_ORDER: "enabled",
    },
    providerIdentity,
    brokerAdapterFactory: async () => broker,
    operationalStateStore: store,
    eventPublisher,
    logger,
    now,
    deferMarketDataStart: true,
    executionRoutes: [
      ...(input.conservativeBuyEnabled === true ? [{
        strategyId: StrategyId.COIN_GRABBER,
        symbol: input.symbol,
      }] : []),
      {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: input.symbol,
      },
    ],
    scenarioContext,
  }
}

export async function createLegacyPositionReducerHarvesterRuntimeOptions({
  definition,
  runId,
  input,
}) {
  let currentTime = 1_800_000_000_000
  const now = () => currentTime
  const advanceClock = (milliseconds) => {
    currentTime += milliseconds
  }
  const runtimeSessionId = `hsr-${runId}`
  const providerIdentity = createScenarioProviderIdentity({ definition })
  const scenarioInput = createScenarioRuntimeInput({
    definition,
    input,
  })
  const marketContext = createScenarioMarket({ input: scenarioInput })
  const store = createScenarioOperationalStateStore({
    runtimeSessionId,
    now,
  })
  await store.initializeIfEmpty()
  const loggerContext = createScenarioLogger()
  const brokerContext = createScenarioBroker({
    input: scenarioInput,
    market: marketContext.market,
    marketMetadata: marketContext.marketMetadata,
    baseAsset: marketContext.baseAsset,
    quoteAsset: marketContext.quoteAsset,
    providerIdentity,
    now,
  })
  const scenarioContext = createScenarioRuntimeContext({
    brokerContext,
    store,
    marketContext,
    input: scenarioInput,
    now,
    advanceClock,
    loggerRecords: loggerContext.records,
    orderOwnershipReader: brokerContext.orderOwnershipReader,
  })
  return createHarvesterStartupOptions({
    definition,
    input: scenarioInput,
    providerIdentity,
    broker: brokerContext.broker,
    store,
    now,
    logger: loggerContext.logger,
    scenarioContext,
  })
}
