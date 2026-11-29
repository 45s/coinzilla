import test from "node:test"
import assert from "node:assert/strict"
import {
  CanonicalOrder,
  Commission,
  Fill,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { StrategyId } from "../../../src/domain/strategies/strategy-ids.js"
import { createOrderOwnership } from "../../../src/domain/orders/order-ownership.js"
import { resolveBinanceProviderIdentity } from "../../../src/domain/provider-identity.js"
import {
  createHarvesterPortfolioContext,
  createHarvesterStartupContext,
} from "../../../src/bootstrap/start-harvester.js"
import {
  appConfig,
  binanceEnv,
  createFileOperationalStateStore,
  createMarketMetadata,
  mkdtemp,
  os,
  path,
  rm,
  testEventPublisher,
} from "../../bootstrap/start-harvester-test-support.js"
import { runRecoverySellerApplicationScenario } from "./runners/run-application-scenario.js"
import { recoverySellerProductionBuyFillScenarios } from "./scenarios/production-buy-fill.js"

function createRsOnlyStartupConfig() {
  const recoverySellerPair = {
    enabled: true,
    tradingEnvironment: "testnet",
    enableVolatilityProtection: false,
    legacyPosition: { invested: 400, quantity: 25000 },
    sellQuantity: 10,
    investment: 100,
    orderQuantity: 7000,
    minProfit: 0.01,
    priceStepPercent: 0.5,
    makerPercent: 0.1,
    takerPercent: 0.1,
  }
  return {
    ...appConfig,
    components: { recovery: { enabled: true } },
    strategies: {
      ...appConfig.strategies,
      CG_coinGrabber: {
        ...appConfig.strategies.CG_coinGrabber,
        settings: {
          ...appConfig.strategies.CG_coinGrabber.settings,
          recovery: { enabled: true },
        },
      },
      RS_recoverySeller: {
        enabled: true,
        pairs: { LINEAUSDT: recoverySellerPair },
      },
    },
  }
}

async function createProductionBuyFill({ persistenceFailure = false } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "rs-production-buy-scenario-"))
  const fileStore = createFileOperationalStateStore({
    directory,
    runtimeSessionId: "rs-production-buy-scenario-session",
  })
  const initialized = await fileStore.initialize()
  assert.equal(initialized.ok, true, "The production scenario requires an initialized durable Operational State Store.")

  let context
  let positionAtFillAppend
  const store = {
    runtimeSessionId: fileStore.runtimeSessionId,
    verify: fileStore.verify,
    readAll: fileStore.readAll,
    append: async (fact) => {
      if (fact.factType === "EXECUTION_FILL_APPLIED") {
        positionAtFillAppend = context?.recoverySellerWorkflow.getPortfolio().getPosition({
          positionId: "rs-position-linea-1",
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

  const startup = await createHarvesterStartupContext({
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
        strategyId: StrategyId.RECOVERY_SELLER,
        symbol: "LINEAUSDT",
      }],
      eventPublisher: testEventPublisher,
      logger: { info() {}, error() {} },
    },
  })
  context = createHarvesterPortfolioContext({ startup })
  const { market } = createMarketMetadata("LINEAUSDT")
  const providerIdentity = resolveBinanceProviderIdentity({
    tradingMode: startup.tradingMode,
    providerInstanceId: startup.env.BINANCE_PROVIDER_INSTANCE_ID,
    accountId: startup.env.BINANCE_ACCOUNT_ID,
  })
  const clientOrderId = "rs-linea-scenario-buy-743878"
  const brokerOrderId = "743878"
  const positionId = "rs-position-linea-1"
  const cycleId = "rs-cycle-linea-1"
  const ownership = createOrderOwnership({
    ownership: {
      strategyId: StrategyId.RECOVERY_SELLER,
      positionId,
      purpose: "RECOVERY_BUY",
      cycleId,
    },
    clientOrderId,
  })
  const limitPrice = new Money({ amount: "0.001642", asset: market.quoteAsset })
  const originalQuantity = new Quantity({ amount: "7000", asset: market.baseAsset })
  const pendingOrder = new CanonicalOrder({
    clientOrderId,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice,
    originalQuantity,
    executedQuantity: new Quantity({ amount: "0", asset: market.baseAsset }),
    status: "PENDING",
    createdAt: 1795866524000,
    updatedAt: 1795866524000,
  })
  const acknowledgedOrder = new CanonicalOrder({
    clientOrderId,
    brokerOrderId,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice,
    originalQuantity,
    executedQuantity: new Quantity({ amount: "0", asset: market.baseAsset }),
    status: "OPEN",
    createdAt: 1795866524000,
    acknowledgedAt: 1795866524100,
    updatedAt: 1795866524100,
  })
  const intent = await startup.onOperationalStateSubmissionIntent({
    order: pendingOrder,
    purpose: "RECOVERY_BUY",
    ownership,
  })
  assert.equal(intent.ok, true, intent.errors?.[0]?.message ?? "The RS BUY submission intent must be durably recorded.")
  const acknowledgement = await startup.onOperationalStateSubmissionOutcome({
    order: acknowledgedOrder,
    outcome: "ACKNOWLEDGED",
    purpose: "RECOVERY_BUY",
    ownership,
  })
  assert.equal(acknowledgement.ok, true, acknowledgement.errors?.[0]?.message ?? "The broker acknowledgement must be durably recorded.")

  const callbacks = context.recoverySellerWorkflow.getExecutionCallbacks()
  callbacks.onPendingOrder({ order: pendingOrder, ownership })
  callbacks.onAcknowledgedOrder({ order: acknowledgedOrder })

  const fill = new Fill({
    tradeId: "1773",
    brokerOrderId,
    clientOrderId,
    providerInstanceId: providerIdentity.providerInstanceId,
    providerType: providerIdentity.providerType,
    accountId: providerIdentity.accountId,
    market,
    side: "BUY",
    price: limitPrice,
    quantity: originalQuantity,
    quoteQuantity: new Money({ amount: "11.494", asset: market.quoteAsset }),
    liquidityRole: "TAKER",
    executedAt: Date.parse("2026-11-28T11:48:44.282Z"),
    commissions: [new Commission({
      amount: new Money({ amount: "7", asset: market.baseAsset }),
    })],
    commissionStatus: "COMPLETE",
  })

  return {
    directory,
    fileStore,
    store,
    startup,
    context,
    fill,
    market,
    ownership,
    getPositionAtFillAppend: () => positionAtFillAppend,
  }
}

async function runProductionBuyFill({ input }) {
  const fixture = await createProductionBuyFill()
  try {
    assert.equal(input.market, fixture.market.symbol, "The scenario input must select the production fixture market.")
    assert.equal(input.grossBase, fixture.fill.quantity.amount, "The scenario gross quantity must match the canonical Fill.")
    assert.equal(input.baseCommission, fixture.fill.commissions[0].amount.amount, "The scenario commission must match the canonical Fill.")
    assert.equal(input.actualQuoteCost, fixture.fill.quoteQuantity.amount, "The scenario quote cost must match actual executed quote quantity.")
    const result = await fixture.context.recoverySellerWorkflow.applyBuyFill({
      fill: fixture.fill,
    })
    assert.equal(result.ok, true, result.errors?.[0]?.message ?? "The canonical RS BUY Fill must be applied after durable recording.")
    const duplicate = await fixture.context.recoverySellerWorkflow.applyBuyFill({
      fill: fixture.fill,
    })
    assert.equal(duplicate.ok, true, duplicate.errors?.[0]?.message ?? "An identical canonical Fill delivery must be accepted idempotently.")
    const portfolioBeforeConflict = fixture.context.recoverySellerWorkflow.getPortfolio()
    const conflictingFill = new Fill({
      tradeId: fixture.fill.tradeId,
      brokerOrderId: fixture.fill.brokerOrderId,
      clientOrderId: fixture.fill.clientOrderId,
      providerInstanceId: fixture.fill.providerInstanceId,
      providerType: fixture.fill.providerType,
      accountId: fixture.fill.accountId,
      market: fixture.market,
      side: "BUY",
      price: fixture.fill.price,
      quantity: new Quantity({ amount: "6999", asset: fixture.market.baseAsset }),
      quoteQuantity: new Money({ amount: "11.492358", asset: fixture.market.quoteAsset }),
      liquidityRole: fixture.fill.liquidityRole,
      executedAt: fixture.fill.executedAt,
      commissions: fixture.fill.commissions,
      commissionStatus: "COMPLETE",
    })
    const conflict = await fixture.context.recoverySellerWorkflow.applyBuyFill({
      fill: conflictingFill,
    })
    assert.equal(conflict.ok, false, "A reused canonical Fill identity with conflicting execution facts must be rejected.")
    assert.equal(fixture.context.recoverySellerWorkflow.getPortfolio(), portfolioBeforeConflict, "A conflicting Fill must not mutate the accepted Portfolio projection.")
    const position = fixture.context.recoverySellerWorkflow.getPortfolio().getPosition({
      positionId: fixture.ownership.positionId,
    })
    const readback = await fixture.store.readAll()
    assert.equal(readback.ok, true, readback.errors?.[0]?.message ?? "Durable scenario facts must be readable.")
    const records = readback.data.records
    const intents = records.filter(({ factType }) => factType === "ORDER_SUBMISSION_INTENT")
    const acknowledgements = records.filter(({ factType }) => factType === "ORDER_SUBMISSION_OUTCOME")
    const fills = records.filter(({ factType }) => factType === "EXECUTION_FILL_APPLIED")
    const [intentFact] = intents
    const [fillFact] = fills
    assert.equal(fillFact.data.quoteQuantity, input.actualQuoteCost, "The durable Fill fact must retain actual executed quote quantity.")
    assert.equal(intentFact.data.strategyId, input.strategyId, "The durable submission intent must retain RS strategy ownership.")
    assert.equal(intentFact.data.positionId, input.positionId, "The durable submission intent must retain RS Position ownership.")
    assert.equal(intentFact.data.cycleId, input.cycleId, "The durable submission intent must retain RS cycle ownership.")
    return {
      durableIntentCount: intents.length,
      durableAcknowledgementCount: acknowledgements.length,
      durableFillCount: fills.length,
      fillAppendBeforePortfolioCommit: fixture.getPositionAtFillAppend() === undefined,
      applied: result.data.applied,
      duplicateApplied: duplicate.data.applied,
      conflictingDeliveryRejected: !conflict.ok,
      portfolioUnchangedAfterConflict: fixture.context.recoverySellerWorkflow.getPortfolio() === portfolioBeforeConflict,
      netBase: position.baseQuantity.amount,
      spentQuote: position.spent.amount,
      commissionAmount: fillFact.data.commissions[0].amount,
      commissionAsset: fillFact.data.commissions[0].assetCode,
      strategyId: intentFact.data.strategyId,
      positionId: intentFact.data.positionId,
      cycleId: intentFact.data.cycleId,
    }
  } finally {
    await rm(fixture.directory, { recursive: true, force: true })
  }
}

async function runProductionBuyFillFailure() {
  const fixture = await createProductionBuyFill({ persistenceFailure: true })
  try {
    const initialPortfolio = fixture.context.recoverySellerWorkflow.getPortfolio()
    const result = await fixture.context.recoverySellerWorkflow.applyBuyFill({
      fill: fixture.fill,
    })
    assert.equal(result.ok, false, result.errors?.[0]?.message ?? "A failed durable Fill append must fail the accounting workflow.")
    assert.match(result.errors?.[0]?.message ?? "", /scenario execution-fill durable append failed/, "The durable append failure must remain observable.")
    const readback = await fixture.store.readAll()
    assert.equal(readback.ok, true, readback.errors?.[0]?.message ?? "The failure scenario must read back durable facts.")
    const fills = readback.data.records.filter(({ factType }) => factType === "EXECUTION_FILL_APPLIED")
    return {
      durableFillCount: fills.length,
      applied: result.ok && result.data.applied,
      positionExists: Boolean(fixture.context.recoverySellerWorkflow.getPortfolio().getPosition({
        positionId: fixture.ownership.positionId,
      })),
      portfolioUnchanged: fixture.context.recoverySellerWorkflow.getPortfolio() === initialPortfolio,
    }
  } finally {
    await rm(fixture.directory, { recursive: true, force: true })
  }
}

async function executeScenario(scenario, handler) {
  const execution = await runRecoverySellerApplicationScenario({
    scenario,
    handlers: { "apply-production-rs-buy-fill": handler },
  })
  return execution.results[0]
}

test("RS-002-021: production composition durably records an owned BUY Fill before committing exact net inventory", async () => {
  const scenario = recoverySellerProductionBuyFillScenarios.find(({ id }) => id === "RS-002-021")
  const actual = await executeScenario(scenario, runProductionBuyFill)
  assert.deepEqual(actual, scenario.then, "The production RS BUY scenario must preserve ownership, commission evidence, exact accounting, and durable-before-projection ordering.")
})

test("RS-002-022: a failed durable BUY Fill append leaves the RS Portfolio unchanged", async () => {
  const scenario = recoverySellerProductionBuyFillScenarios.find(({ id }) => id === "RS-002-022")
  const actual = await executeScenario(scenario, async () => runProductionBuyFillFailure())
  assert.deepEqual(actual, scenario.then, "A failed durable RS BUY Fill append must leave the Portfolio unchanged and create no durable Fill fact.")
})
