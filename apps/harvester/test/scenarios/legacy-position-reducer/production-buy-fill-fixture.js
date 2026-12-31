import assert from "node:assert/strict"
import {
  CanonicalOrder,
  Commission,
  Fill,
  Money,
  Quantity,
} from "@coinzilla/entities"
import {
  createHarvesterPortfolioContext,
  createHarvesterStartupContext,
} from "../../../src/bootstrap/start-harvester.js"
import { StrategyId } from "../../../src/shared/domain/strategy-ids.js"
import { createOrderOwnership } from "../../../src/domain/orders/order-ownership.js"
import { resolveBinanceProviderIdentity } from "../../../src/bootstrap/providers/resolve-binance-provider-identity.js"
import {
  appConfig,
  binanceEnv,
  createFileOperationalStateStore,
  createMarketMetadata,
  mkdtemp,
  os,
  path,
} from "../../bootstrap/start-harvester-test-support.js"

const POSITION_ID = "rs-position-linea-1"
const CYCLE_ID = "rs-cycle-linea-1"
const CLIENT_ORDER_ID = "rs-linea-scenario-buy-743878"
const BROKER_ORDER_ID = "743878"

function createRsOnlyStartupConfig() {
  const legacyPositionReducerPair = {
    enabled: true,
    tradingEnvironment: "testnet",
    enableVolatilityProtection: false,
    legacyPosition: {
      invested: 400,
      quantity: 25000,
    },
    sellQuantity: 10,
    investmentLimit: "100",
    orderQuantity: 7000,
    minProfit: 0.01,
    priceStepPercent: 0.5,
    fees: Object.freeze({
      makerRate: "0.001",
      takerRate: "0.001",
    }),
  }
  return {
    ...appConfig,
    components: {
      recovery: { enabled: true },
    },
    strategies: {
      ...appConfig.strategies,
      CG_coinGrabber: {
        ...appConfig.strategies.CG_coinGrabber,
        settings: {
          ...appConfig.strategies.CG_coinGrabber.settings,
          recovery: { enabled: true },
        },
      },
      "legacy-position-reducer": {
        enabled: true,
        pairs: {
          LINEAUSDT: legacyPositionReducerPair,
        },
      },
    },
  }
}

function createRunLocalOperationalStateStore({ runtimeSessionId }) {
  const records = []
  return {
    runtimeSessionId,
    async initialize() {
      return {
        ok: true,
        data: {
          ready: true,
        },
      }
    },
    async verify() {
      return {
        ok: true,
        data: {
          valid: true,
          durableWriteSupported: true,
        },
      }
    },
    async readAll() {
      return {
        ok: true,
        data: {
          records: [...records],
          durableWriteSupported: true,
        },
      }
    },
    async append(fact) {
      const record = Object.freeze({
        ...fact,
        sequence: records.length + 1,
      })
      records.push(record)
      return {
        ok: true,
        data: {
          durable: true,
          record,
        },
      }
    },
  }
}

function createDurableStore({ persistenceFailure, fileStore, portfolioRef }) {
  return {
    runtimeSessionId: fileStore.runtimeSessionId,
    verify: fileStore.verify,
    readAll: fileStore.readAll,
    append: async (fact) => {
      if (fact.factType === "EXECUTION_FILL_APPLIED") {
        portfolioRef.positionAtFillAppend = portfolioRef.context
          ?.legacyPositionReducerWorkflow.getPortfolio().getPosition({
            positionId: POSITION_ID,
          })
        if (persistenceFailure) {
          return {
            ok: false,
            errors: [new Error("scenario execution-fill durable append failed")],
          }
        }
      }
      return fileStore.append(fact)
    },
  }
}

async function createStartup({ store, persistenceFailure }) {
  return createHarvesterStartupContext({
    options: {
      loadConfig: async () => createRsOnlyStartupConfig(),
      env: {
        ...binanceEnv,
        BINANCE_PROVIDER_INSTANCE_ID: persistenceFailure
          ? "rs-scenario-append-failure"
          : "rs-scenario-success",
      },
      operationalStateStore: store,
      executionSymbols: ["LINEAUSDT"],
      executionRoutes: [{
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        symbol: "LINEAUSDT",
      }],
      eventPublisher: {
        publish: () => ({ ok: true }),
        flush: async () => ({
          ok: true,
          durable: true,
        }),
        flushWrites: async () => ({
          ok: true,
          durable: true,
        }),
      },
      logger: {
        info() {},
        error() {},
      },
    },
  })
}

function createPendingOrder({ market, providerIdentity, limitPrice, originalQuantity }) {
  return new CanonicalOrder({
    clientOrderId: CLIENT_ORDER_ID,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice,
    originalQuantity,
    executedQuantity: new Quantity({
      amount: "0",
      asset: market.baseAsset,
    }),
    status: "PENDING",
    createdAt: 1795866524000,
    updatedAt: 1795866524000,
  })
}

function createAcknowledgedOrder({ market, providerIdentity, limitPrice, originalQuantity }) {
  return new CanonicalOrder({
    clientOrderId: CLIENT_ORDER_ID,
    brokerOrderId: BROKER_ORDER_ID,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice,
    originalQuantity,
    executedQuantity: new Quantity({
      amount: "0",
      asset: market.baseAsset,
    }),
    status: "OPEN",
    createdAt: 1795866524000,
    acknowledgedAt: 1795866524100,
    updatedAt: 1795866524100,
  })
}

function createOwnedOrders({ market, providerIdentity }) {
  const ownership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: POSITION_ID,
      purpose: "RECOVERY_BUY",
      cycleId: CYCLE_ID,
    },
    clientOrderId: CLIENT_ORDER_ID,
  })
  const limitPrice = new Money({
    amount: "0.001642",
    asset: market.quoteAsset,
  })
  const originalQuantity = new Quantity({
    amount: "7000",
    asset: market.baseAsset,
  })
  return {
    ownership,
    limitPrice,
    originalQuantity,
    pendingOrder: createPendingOrder({
      market,
      providerIdentity,
      limitPrice,
      originalQuantity,
    }),
    acknowledgedOrder: createAcknowledgedOrder({
      market,
      providerIdentity,
      limitPrice,
      originalQuantity,
    }),
  }
}

async function recordOrderLifecycle({ startup, context, orders }) {
  const intent = await startup.onOperationalStateSubmissionIntent({
    order: orders.pendingOrder,
    purpose: "RECOVERY_BUY",
    ownership: orders.ownership,
  })
  assert.equal(intent.ok, true, intent.errors?.[0]?.message ?? "The RS BUY submission intent must be durably recorded.")
  const acknowledgement = await startup.onOperationalStateSubmissionOutcome({
    order: orders.acknowledgedOrder,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_BUY",
    ownership: orders.ownership,
  })
  assert.equal(acknowledgement.ok, true, acknowledgement.errors?.[0]?.message ?? "The broker acknowledgement must be durably recorded.")
  const callbacks = context.legacyPositionReducerWorkflow.getExecutionCallbacks()
  callbacks.onPendingOrder({
    order: orders.pendingOrder,
    ownership: orders.ownership,
  })
  callbacks.onAcknowledgedOrder({
    order: orders.acknowledgedOrder,
  })
}

function createCanonicalBuyFill({ market, providerIdentity, orders }) {
  return new Fill({
    tradeId: "1773",
    brokerOrderId: BROKER_ORDER_ID,
    clientOrderId: CLIENT_ORDER_ID,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: "BUY",
    price: orders.limitPrice,
    quantity: orders.originalQuantity,
    quoteQuantity: new Money({
      amount: "11.494",
      asset: market.quoteAsset,
    }),
    liquidityRole: "TAKER",
    executedAt: Date.parse("2026-11-28T11:48:44.282Z"),
    commissions: [new Commission({
      amount: new Money({
        amount: "7",
        asset: market.baseAsset,
      }),
    })],
    commissionStatus: "COMPLETE",
  })
}

function createProductionBuyFillProviderIdentity({ startup }) {
  return resolveBinanceProviderIdentity({
    tradingMode: startup.tradingMode,
    providerInstanceId: startup.env.BINANCE_PROVIDER_INSTANCE_ID,
    accountId: startup.env.BINANCE_ACCOUNT_ID,
  })
}

async function createProductionBuyFillStore({ runLocalSimulation, runtimeSessionId }) {
  if (runLocalSimulation) {
    return {
      directory: undefined,
      fileStore: createRunLocalOperationalStateStore({ runtimeSessionId }),
    }
  }
  const directory = await mkdtemp(path.join(os.tmpdir(), "rs-production-buy-scenario-"))
  return {
    directory,
    fileStore: createFileOperationalStateStore({
      directory,
      runtimeSessionId,
    }),
  }
}

export async function createProductionBuyFillFixture({
  persistenceFailure = false,
  runLocalSimulation = false,
} = {}) {
  const runtimeSessionId = persistenceFailure
    ? "rs-production-buy-failure-session"
    : "rs-production-buy-success-session"
  const {
    directory,
    fileStore,
  } = await createProductionBuyFillStore({
    runLocalSimulation,
    runtimeSessionId,
  })
  const initialized = await fileStore.initialize()
  assert.equal(initialized.ok, true, "The production scenario requires an initialized durable Operational State Store.")
  const portfolioRef = {
    context: null,
    positionAtFillAppend: null,
  }
  const store = createDurableStore({
    persistenceFailure,
    fileStore,
    portfolioRef,
  })
  const startup = await createStartup({
    store,
    persistenceFailure,
  })
  const context = createHarvesterPortfolioContext({ startup })
  portfolioRef.context = context
  const { market } = createMarketMetadata("LINEAUSDT")
  const providerIdentity = createProductionBuyFillProviderIdentity({ startup })
  const orders = createOwnedOrders({
    market,
    providerIdentity,
  })
  await recordOrderLifecycle({
    startup,
    context,
    orders,
  })
  const fill = createCanonicalBuyFill({
    market,
    providerIdentity,
    orders,
  })
  return {
    directory,
    store,
    context,
    fill,
    market,
    ownership: orders.ownership,
    positionAtFillAppend: () => portfolioRef.positionAtFillAppend,
  }
}
