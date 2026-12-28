import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { allocateOrderCommitments } from "../../../../../src/domain/orders/allocate-order-commitments.js"
import {
  resolveRuntimeConfig,
  validateAppConfig,
} from "../../../../../src/infrastructure/config/app-config.js"
import { createHarvesterStrategyConfigValidators } from "../../../../../src/bootstrap/create-harvester-strategy-config-validators.js"
import { Portfolio } from "../../../../../src/domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../../src/shared/domain/strategy-ids.js"
import { createMarketPriceTransitionHandler } from "../../../../../src/use-cases/create-market-price-transition-handler.js"
import { classifySubmissionFailure } from "../../../../../src/use-cases/submission-failure-handling.js"
import { createHarvesterReadinessReport } from "../../../../../src/application/operator/create-harvester-readiness-report.js"
import { projectHarvesterOperationalState } from "../../../../../src/operational-state/infrastructure/project-harvester.js"
import { createHarvesterOperationalStateProjectors } from "../../../../../src/bootstrap/create-harvester-operational-state-projectors.js"
import { restoreHarvesterOperationalState } from "../../../../../src/operational-state/application/restore-state.js"
import { makeReconcileTerminalOrderFills } from "../../../../../src/use-cases/reconcile-terminal-order-fills.js"
import { executeAdaFullRecoveryCycleScenario } from "../ada-full-cycle.js"
import { recordOrderSubmissionIntent } from "../../../../../src/use-cases/record-order-submission-intent.js"
import { recordOrderSubmissionOutcome } from "../../../../../src/use-cases/record-order-submission-outcome.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../../../../src/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createSubmissionGate } from "../../../../../src/shared/application/create-submission-gate.js"
import { OrderRegistry } from "../../../../../src/domain/orders/order-registry.js"
import {
  calculateRecoveryFillAccounting,
  createConservativeSubmissionPolicy,
  evaluateConservativeStrategy,
  RecoveryLedger,
  selectConservativePairsForTradingMode as selectPairsForTradingMode,
} from "../../../../../src/strategies/coin-grabber/conservative/index.js"
import { createHarvesterJournalReplayAdapters } from "../../../../../src/bootstrap/create-harvester-journal-replay-adapters.js"


export const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()

export const strategyConfigValidators = createHarvesterStrategyConfigValidators()

export const strategyProjectors = createHarvesterOperationalStateProjectors()

export const strategyReplayAdapters = createHarvesterJournalReplayAdapters()

export const projectOperationalState = ({ records } = {}) => projectHarvesterOperationalState({
  records,
  validateStrategySubmissionOwnership,
  strategyProjectors,
  strategyReplayAdapters,
})

export const recordIntent = (options = {}) => recordOrderSubmissionIntent({
  ...options,
  ownership: options.ownership ?? {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:conservative-scenario",
    purpose: options.purpose ?? null,
  },
  validateStrategySubmissionOwnership,
})

export const recordOutcome = (options = {}) => recordOrderSubmissionOutcome({
  ...options,
  ownership: options.ownership ?? {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:conservative-scenario",
    purpose: options.purpose ?? null,
  },
  validateStrategySubmissionOwnership,
})

export const BASE = new Asset({ id: "scenario:BASE",
  code: "BASE" })

export const QUOTE = new Asset({ id: "scenario:QUOTE",
  code: "QUOTE" })

export const FEE = new Asset({ id: "scenario:FEE",
  code: "FEE" })

export const MARKET = new Market({ venue: "binance",
  symbol: "BASEQUOTE",
  baseAsset: BASE,
  quoteAsset: QUOTE })

export function createFill({ tradeId,
  side,
  quantity,
  price,
  quoteQuantity,
  commissions = [] }) {
  return new Fill({
    tradeId,
  brokerOrderId: `scenario-order-${tradeId}`,
  market: MARKET,
    side,
  price: new Money({ amount: price,
  asset: QUOTE }),
  quantity: new Quantity({ amount: quantity,
  asset: BASE }),
  quoteQuantity: new Money({ amount: quoteQuantity,
  asset: QUOTE }),
    commissions,
  commissionStatus: "COMPLETE",
  executedAt: 1_800_000_000_000,
  })
}

export function createCommission({ amount,
  asset,
  quoteValue }) {
  return new Commission({
    amount: new Money({ amount,
      asset }),
    ...(quoteValue === undefined ? {} : { quoteValue }),
  })
}

export function assertion({ name,
  actual,
  expected } = {}) {
  return Object.freeze({
    name,
    actual,
    expected,
  passed: isDeepStrictEqual(actual,
    expected),
  })
}

export function result({ runId,
  output,
  assertions,
  trace }) {
  return Object.freeze({
    runId,
  source: "production-domain-and-application-functions",
  passed: assertions.every((item) => item.passed),
  output: Object.freeze(output),
  assertions: Object.freeze(assertions),
  trace: Object.freeze(trace),
  })
}

export function checkSignal(signal) {
  if (signal?.aborted) {
    throw new Error("Conservative production scenario was cancelled")
  }
}

export function createPairInvestmentAllocation() {
  return allocateOrderCommitments({
    actions: [
      { side: "BUY",
        price: "2",
        quantity: "4" },
      { side: "BUY",
        price: "2",
        quantity: "4" },
    ],
    quoteFreeBalance: "20",
    baseFreeBalance: "0",
    quoteCashFlow: "0",
    activeBaseQuantity: "0",
    portfolioBaseBalance: "0",
    outstandingRecoveryAmount: "0",
    committedQuote: "0",
    committedQuoteBalance: "0",
    committedBase: "0",
    committedBaseBalance: "0",
    investmentLimit: "12",
  })
}

export function createAccountReservationAllocation() {
  return allocateOrderCommitments({
    actions: [{ side: "BUY",
      price: "2",
      quantity: "8" }],
    quoteFreeBalance: "20",
    baseFreeBalance: "0",
    quoteCashFlow: "0",
    activeBaseQuantity: "0",
    portfolioBaseBalance: "0",
    outstandingRecoveryAmount: "0",
    committedQuote: "0",
    committedQuoteBalance: "5",
    committedBase: "0",
    committedBaseBalance: "0",
    investmentLimit: "30",
  })
}

export function createCanonicalOrder({ clientOrderId,
  status,
  executedQuantity,
  updatedAt,
  brokerOrderId } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    ...(status === "PENDING" ? {} : {
      brokerOrderId: brokerOrderId ?? "scenario-broker-order",
    }),
    providerInstanceId: "scenario-provider",
    providerType: "binance",
    accountId: "scenario-account",
    market: MARKET,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "1",
      asset: QUOTE }),
    originalQuantity: new Quantity({ amount: "10",
      asset: BASE }),
    executedQuantity: new Quantity({ amount: executedQuantity,
      asset: BASE }),
    status,
    createdAt: 100,
    ...(status === "PENDING" ? {} : { acknowledgedAt: 101 }),
    updatedAt,
    ...(["FILLED",
      "CANCELED",
      "REJECTED",
      "EXPIRED"].includes(status)
      ? { completedAt: updatedAt }
      : {}),
  })
}

export function createExternalOrderEvidence() {
  return OrderRegistry.empty().applyUpdate({
    order: createCanonicalOrder({
      clientOrderId: "manual-external-order",
      brokerOrderId: "manual-external-broker-order",
      status: "OPEN",
      executedQuantity: "0",
      updatedAt: 104,
    }),
  })
}

export { isDeepStrictEqual, Asset, CanonicalOrder, Commission, Fill, Market, Money, Quantity, allocateOrderCommitments, resolveRuntimeConfig, validateAppConfig, createHarvesterStrategyConfigValidators, Portfolio, StrategyId, createMarketPriceTransitionHandler, classifySubmissionFailure, createHarvesterReadinessReport, projectHarvesterOperationalState, createHarvesterOperationalStateProjectors, restoreHarvesterOperationalState, makeReconcileTerminalOrderFills, executeAdaFullRecoveryCycleScenario, recordOrderSubmissionIntent, recordOrderSubmissionOutcome, createHarvesterStrategySubmissionOwnershipValidator, createSubmissionGate, OrderRegistry, calculateRecoveryFillAccounting, createConservativeSubmissionPolicy, evaluateConservativeStrategy, RecoveryLedger, selectPairsForTradingMode, createHarvesterJournalReplayAdapters }
