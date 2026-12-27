import assert from "node:assert/strict"
import test from "node:test"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createHarvesterPortfolioContext, createRecoveryCycleCompletedPublisher } from "../shared/bootstrap/create-harvester-portfolio-context.js"
import { assertStrategyPortfolioCapabilities } from "../shared/bootstrap/create-strategy-portfolio-capabilities-factory.js"
import { createHarvesterPortfolioWorkflow } from "../shared/bootstrap/start-harvester-runtime-contexts.js"

function createPortfolioContextFixture({ env = {}, logger = {}, startupOverrides = {} } = {}) {
  const accountSnapshot = { balances: [] }
  const providerIdentity = {
    providerInstanceId: "binance:testnet:primary",
    providerType: "binance",
    accountId: "account-primary",
  }
  const startup = {
    providerIdentity,
    tradingMode: "testnet",
    env,
    logger,
    evaluateStrategy: () => ({ action: "HOLD" }),
    legacyPositionReducerPairs: {},
    accountSnapshotManagerRef: {
      current: {
        getAccountSnapshot: () => accountSnapshot,
      },
    },
    ...startupOverrides,
  }
  return {
    context: createHarvesterPortfolioContext({ startup }),
    accountSnapshot,
    providerIdentity,
    startup,
  }
}

test("composes CG and LPR workflows over one provider-account state", () => {
  const { context, providerIdentity } = createPortfolioContextFixture()

  assert.equal(
    context.accountRuntime.identity.providerInstanceId,
    providerIdentity.providerInstanceId,
    "Portfolio composition must retain the configured provider-instance identity",
  )
  assert.equal(
    context.accountRuntime.identity.accountId,
    providerIdentity.accountId,
    "Portfolio composition must preserve the account identity for accounting isolation",
  )
  assert.equal(
    context.recoveredState,
    context.accountRuntime.state,
    "CG and LPR accounting must share the provider-account runtime state",
  )
})

test("uses the canonical provider identity fallback when startup has no explicit identity", () => {
  const { context } = createPortfolioContextFixture({
    startupOverrides: {
      providerIdentity: undefined,
    },
  })

  assert.equal(context.accountRuntime.identity.providerInstanceId, "binanceTestnet")
  assert.equal(context.accountRuntime.identity.accountId, "binance-primary")
})

test("keeps portfolio composition safe when optional startup diagnostics and account snapshots are absent", () => {
  const { context, startup } = createPortfolioContextFixture({
    env: null,
    logger: {},
    startupOverrides: {
      accountSnapshotManagerRef: {
        current: null,
      },
    },
  })

  assert.equal(startup.promoteLprSellOrderTraceToWarn, false)
  assert.equal(typeof startup.legacyPositionReducerLogger.debug, "function")
  assert.equal(context.getAccountSnapshot(), undefined)
})

test("preserves an explicitly supplied LPR evaluator for configured markets", () => {
  const evaluator = () => ({ ok: true })
  const { startup } = createPortfolioContextFixture({
    startupOverrides: {
      legacyPositionReducerPairs: {
        ADAUSDT: { enabled: true },
      },
      evaluateLegacyPositionReducerTransition: evaluator,
    },
  })

  assert.equal(startup.evaluateLegacyPositionReducerTransition, evaluator)
})

test("exposes Portfolio and account snapshot APIs from the composed account context", () => {
  const { context, accountSnapshot } = createPortfolioContextFixture()

  assert.equal(
    context.getPortfolio(),
    context.portfolioWorkflow.getPortfolio(),
    "The runtime Portfolio API must delegate to the account-owned Portfolio workflow",
  )
  assert.equal(typeof context.portfolioWorkflow.getRecoveryLedger, "function")
  assert.equal(typeof context.portfolioWorkflow.updateTradingAccounting, "function")
  assert.equal(typeof context.portfolioWorkflow.completeRecoveryCycle, "function")
  assert.equal(typeof context.portfolioWorkflow.updateAggressiveTradingAccounting, "function")
  assert.equal(
    context.getAccountSnapshot(),
    accountSnapshot,
    "The account snapshot accessor must read the current account snapshot manager",
  )
  const marketMetadata = { symbol: "BTCUSDT" }
  context.marketMetadata.set("BTCUSDT", marketMetadata)
  assert.equal(
    context.getMarketMetadata({ symbol: "BTCUSDT" }),
    marketMetadata,
    "Market metadata access must resolve from the same account runtime registry",
  )
  assert.deepEqual(
    context.processMarketBook().data,
    {
      skipped: true,
      reason: "TRADING_ENGINE_NOT_READY",
    },
    "The pre-engine market-book API must preserve its explicit not-ready result",
  )
})

test("exposes strategy-owned Portfolio capabilities through the production account context", () => {
  const { context } = createPortfolioContextFixture()

  for (const capability of [
    "getRecoveryLedger",
    "updateTradingAccounting",
    "completeRecoveryCycle",
    "updateAggressiveTradingAccounting",
    "getAggressiveInventoryBasisLedger",
    "getAggressiveGridState",
    "transitionAggressiveGridState",
    "reconcileAggressiveGridBuyOrderTerminal",
    "reconcileAggressiveGridSellOrderTerminal",
  ]) {
    assert.equal(
      typeof context.portfolioWorkflow[capability],
      "function",
      `The production Portfolio context must compose ${capability} from its owning strategy.`,
    )
  }
})

test("reports missing Portfolio capabilities with the composed operation inventory", () => {
  const { context } = createPortfolioContextFixture()

  context.portfolioWorkflow = {
    getPortfolio: () => ({}),
  }
  assert.throws(
    () => context.getRecoveryLedger(),
    /Harvester Portfolio capability "getRecoveryLedger" is unavailable; composed operations: getPortfolio/,
  )

  context.portfolioWorkflow = {}
  assert.throws(
    () => context.getRecoveryLedger(),
    /Harvester Portfolio capability "getRecoveryLedger" is unavailable; composed operations: none/,
  )
})

test("composes strategy-owned capabilities for the trading-engine Portfolio workflow", () => {
  const { context, startup } = createPortfolioContextFixture()
  const workflow = createHarvesterPortfolioWorkflow({
    startup,
    portfolio: context,
  })

  for (const capability of [
    "getRecoveryLedger",
    "updateTradingAccounting",
    "completeRecoveryCycle",
    "updateAggressiveTradingAccounting",
  ]) {
    assert.equal(
      typeof workflow[capability],
      "function",
      `The trading-engine Portfolio workflow must compose ${capability}.`,
    )
  }
})

test("wires DEBUG_LPR_SELL_ORDER to the production LPR diagnostic logger", () => {
  const debugRecords = []
  const warningRecords = []
  const { startup } = createPortfolioContextFixture({
    env: {
      DEBUG_LPR_SELL_ORDER: "enabled",
    },
    logger: {
      debug: (record) => debugRecords.push(record),
      warn: (record) => warningRecords.push(record),
    },
  })

  assert.equal(startup.promoteLprSellOrderTraceToWarn, true)
  startup.legacyPositionReducerLogger.debug({
    message: "LPR_ORDER_TRACE buy_decision.output",
    symbol: "ADAUSDT",
    buyDecision: {
      outcome: "WAIT",
      reasonCode: "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
    },
  })

  assert.equal(debugRecords.length, 0)
  assert.equal(warningRecords.length, 2)
  assert.equal(warningRecords[0].message, "LPR_ORDER_TRACE diagnostics.configuration")
  assert.equal(warningRecords[0].outcome, "ENABLED")
  assert.equal(warningRecords[1].strategyId, "legacy-position-reducer")
  assert.equal(warningRecords[1].symbol, "ADAUSDT")
})

test("keeps LPR diagnostic traces at DEBUG when DEBUG_LPR_SELL_ORDER is not enabled", () => {
  const debugRecords = []
  const warningRecords = []
  const { startup } = createPortfolioContextFixture({
    env: {
      DEBUG_LPR_SELL_ORDER: "true",
    },
    logger: {
      debug: (record) => debugRecords.push(record),
      warn: (record) => warningRecords.push(record),
    },
  })

  assert.equal(startup.promoteLprSellOrderTraceToWarn, false)
  startup.legacyPositionReducerLogger.debug({
    message: "LPR_ORDER_TRACE buy_decision.output",
    symbol: "ADAUSDT",
  })

  assert.equal(debugRecords.length, 2)
  assert.equal(debugRecords[0].message, "LPR_ORDER_TRACE diagnostics.configuration")
  assert.equal(debugRecords[0].outcome, "DISABLED")
  assert.equal(warningRecords.length, 0)
})

test("publishes a canonical strategy-owned recovery completion lifecycle fact", () => {
  const published = []
  const publish = createRecoveryCycleCompletedPublisher({
    eventPublisher: {
      publish(event) {
        published.push(event)
        return {
          ok: true,
          data: { accepted: true },
        }
      },
    },
  })

  const result = publish({
    marketId: "binance:ARBUSDT",
    sellOrder: { market: { symbol: "ARBUSDT" } },
    completion: {
      freeQuantity: "1",
      keepQuantity: "1",
      realizedNetProfit: "0.02",
    },
    minProfit: "0.01",
  })

  assert.equal(result.ok, true)
  assert.equal(published.length, 1)
  assert.equal(published[0].name, HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED)
  assert.equal(published[0].data.strategyId, StrategyId.COIN_GRABBER)
  assert.equal(published[0].data.symbol, "ARBUSDT")
  assert.equal(published[0].data.marketId, "binance:ARBUSDT")
  assert.equal(published[0].data.freeQuantity, "1")
  assert.equal(published[0].data.keepQuantity, "1")
  assert.equal(published[0].data.minProfit, "0.01")
  assert.equal(published[0].data.realizedNetProfit, "0.02")
})

test("validates the complete strategy-owned Portfolio capability inventory", () => {
  const requiredCapabilities = [
    "getRecoveryLedger",
    "updateTradingAccounting",
    "completeRecoveryCycle",
    "updateAggressiveTradingAccounting",
    "getAggressiveInventoryBasisLedger",
    "getAggressiveGridState",
    "transitionAggressiveGridState",
    "reconcileAggressiveGridBuyOrderTerminal",
    "reconcileAggressiveGridSellOrderTerminal",
  ]
  const portfolioWorkflow = Object.fromEntries(
    requiredCapabilities.map((capability) => [capability, () => undefined]),
  )

  assert.doesNotThrow(() => assertStrategyPortfolioCapabilities({ portfolioWorkflow }))
  assert.throws(
    () => assertStrategyPortfolioCapabilities({ portfolioWorkflow: {} }),
    /Harvester Portfolio composition is missing strategy capabilities: getRecoveryLedger/,
  )
})
