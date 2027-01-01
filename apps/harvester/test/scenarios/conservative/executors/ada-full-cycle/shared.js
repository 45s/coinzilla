import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { compareDecimal, multiplyDecimal, subtractDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../../../src/shared/domain/strategy-ids.js"
import {
  conservativeStrategyPolicy,
  evaluateConservativeStrategy,
  recordRecoveryCycleCompleted,
  recordRecoveryCycleNotCompleted,
} from "../../../../../src/strategies/coin-grabber/conservative/index.js"
import { createHarvesterTradingEngine as createHarvesterTradingEngineFactory } from "../../../../../src/bootstrap/create-harvester-trading-engine.js"
import { resolveBinanceProviderIdentity } from "../../../../../src/bootstrap/providers/resolve-binance-provider-identity.js"
import { createAccountRuntimeRegistry } from "../../../../../src/application/providers/account-runtime-registry.js"
import { createConservativePortfolioWorkflow } from "../../../../../test-support/conservative-portfolio-workflow.js"
import { createHarnessBroker } from "../../../../../test-support/conservative-trading-engine-harness.js"
import {
  createOperationalStateCallbacks,
  createHarvesterTradingEngine as composeHarvesterTradingEngine,
} from "../../../../../src/bootstrap/harvester-runtime-setup.js"
import { createLatestTransitionEvaluator } from "../../../../../src/bootstrap/create-latest-transition-evaluator.js"
import { createUserDataEventHandler } from "../../../../../src/bootstrap/user-data/create-user-data-event-handler.js"
import { recordExecutionFill } from "../../../../../src/use-cases/record-execution-fill.js"
import { recordOrderSubmissionIntent } from "../../../../../src/use-cases/record-order-submission-intent.js"
import { recordOrderSubmissionOutcome } from "../../../../../src/use-cases/record-order-submission-outcome.js"
import { recordOrderCancellationIntent } from "../../../../../src/use-cases/record-order-cancellation-intent.js"
import { recordOrderCancellationOutcome } from "../../../../../src/use-cases/record-order-cancellation-outcome.js"
import { recordSafetyBlockerRaised, recordStrategyMarketControl } from "../../../../../src/use-cases/record-safety-control-facts.js"
import { recordProcessStarted } from "../../../../../src/use-cases/record-process-started.js"
import { recordConfigurationBaseline } from "../../../../../src/use-cases/record-configuration-baseline.js"
import { projectHarvesterOperationalState } from "../../../../../src/operational-state/infrastructure/project-harvester.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../../../../src/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterOperationalStateProjectors } from "../../../../../src/bootstrap/operational-state/create-projectors.js"
import { createHarvesterJournalReplayAdapters } from "../../../../../src/bootstrap/create-harvester-journal-replay-adapters.js"
import {
  canonicalStringifyOperationalStateValue,
  digestOperationalStateRecord,
  normalizeOperationalStateRecordedAt,
} from "../../../../../src/operational-state/infrastructure/canonical.js"


export const BASE_ASSET = new Asset({
  id: "scenario:ADA",
  code: "ADA",
})

export const QUOTE_ASSET = new Asset({
  id: "scenario:USDT",
  code: "USDT",
})

export const MARKET = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset: BASE_ASSET,
  quoteAsset: QUOTE_ASSET,
})

export const NOW = 1_800_000_000_000

export const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()

export const strategyProjectors = createHarvesterOperationalStateProjectors()

export const strategyReplayAdapters = createHarvesterJournalReplayAdapters()

export const MIN_PROFIT = "0.05"

export const PAIR_CONFIG = Object.freeze({
  enabled: true,
  investmentLimit: "15.3",
  orderQuantity: "100",
  sellQuantity: 100,
  keepQuantity: 0,
  minProfit: 0.05,
  priceStepPercent: 0.05,
  fees: Object.freeze({
    makerRate: "0.001",
    takerRate: "0.001",
  }),
  thirdAssetFeeQuoteValue: "0",
  pricePrecision: 4,
  quantityPrecision: 1,
})

export const MARKET_METADATA = Object.freeze({
  market: MARKET,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: Object.freeze(["LIMIT_MAKER", "LIMIT"]),
  unvalidatedConstraints: Object.freeze([]),
  metadataCapturedAt: NOW,
  tradingRules: new TradingRules({
    market: MARKET,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.0001",
          asset: QUOTE_ASSET,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.1",
          asset: BASE_ASSET,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.1",
          asset: BASE_ASSET,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: QUOTE_ASSET,
        }),
      },
    ],
  }),
})

export const APP_CONFIG = Object.freeze({
  strategies: {
    [StrategyId.COIN_GRABBER]: {
      enabled: true,
      settings: {
        conservative: { enabled: true },
        aggressive: { enabled: false },
      },
      pairs: {
        [MARKET.symbol]: PAIR_CONFIG,
      },
    },
  },
})

export const QUIET_LOGGER = Object.freeze({
  debug: () => undefined,
  info: () => undefined,
  warning: () => undefined,
  error: () => undefined,
})

export { Asset, CanonicalOrder, Commission, Fill, Market, Money, Quantity, TradingRules, compareDecimal, multiplyDecimal, subtractDecimal, StrategyId, conservativeStrategyPolicy, evaluateConservativeStrategy, recordRecoveryCycleCompleted, recordRecoveryCycleNotCompleted, createHarvesterTradingEngineFactory, resolveBinanceProviderIdentity, createAccountRuntimeRegistry, createConservativePortfolioWorkflow, createHarnessBroker, createOperationalStateCallbacks, composeHarvesterTradingEngine, createLatestTransitionEvaluator, createUserDataEventHandler, recordExecutionFill, recordOrderSubmissionIntent, recordOrderSubmissionOutcome, recordOrderCancellationIntent, recordOrderCancellationOutcome, recordSafetyBlockerRaised, recordStrategyMarketControl, recordProcessStarted, recordConfigurationBaseline, projectHarvesterOperationalState, createHarvesterStrategySubmissionOwnershipValidator, createHarvesterOperationalStateProjectors, canonicalStringifyOperationalStateValue, digestOperationalStateRecord, normalizeOperationalStateRecordedAt }
