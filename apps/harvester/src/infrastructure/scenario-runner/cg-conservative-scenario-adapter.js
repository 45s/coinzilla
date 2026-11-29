import { isDeepStrictEqual } from "node:util"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { StrategyId } from "../../domain/strategies/strategy-ids.js"
import { Portfolio } from "../../domain/portfolio/portfolio.js"
import { RecoveryLedger } from "../../domain/strategies/conservative/recovery-ledger.js"
import { evaluateConservativeStrategy } from "../../domain/strategies/conservative/strategy.js"
import { createMarketMetadataCache } from "../../use-cases/create-market-metadata-cache.js"
import { classifySubmissionFailure, refreshFiltersAfterDefiniteBrokerRejection } from "../../use-cases/submission-failure-handling.js"
import { getCgConservativeScenarioRegistration } from "./cg-conservative-scenario-catalog.js"

const SCENARIO_ID = "CON-FILTER-002"
const SCENARIO_NAME = "Startup exchange filters refresh only after a definite broker filter rejection"
const SYMBOL = "DOGEUSDT"
const baseAsset = new Asset({ id: "asset:DOGE", code: "DOGE" })
const quoteAsset = new Asset({ id: "asset:USDT", code: "USDT" })
const market = new Market({ venue: "binance", symbol: SYMBOL, baseAsset, quoteAsset })

function createMarketMetadata({ metadataVersion, capturedAt }) {
  return Object.freeze({
    market,
    orderType: "LIMIT_MAKER",
    metadataVersion,
    metadataCapturedAt: capturedAt,
    tradingRules: Object.freeze({
      constraints: Object.freeze([
        Object.freeze({ type: "PRICE_INCREMENT", status: "SUPPORTED", value: Object.freeze({ amount: "0.001" }) }),
        Object.freeze({ type: "QUANTITY_INCREMENT", status: "SUPPORTED", value: Object.freeze({ amount: "1" }) }),
        Object.freeze({ type: "MIN_QUANTITY", status: "SUPPORTED", value: Object.freeze({ amount: "1" }) }),
        Object.freeze({ type: "MIN_NOTIONAL", status: "SUPPORTED", value: Object.freeze({ amount: "5" }) }),
      ]),
    }),
  })
}

function createRecoveryState() {
  const fill = new Fill({
    tradeId: "cg-filter-startup-buy",
    brokerOrderId: "cg-filter-startup-buy-order",
    market,
    side: "BUY",
    price: new Money({ amount: "0.1", asset: quoteAsset }),
    quantity: new Quantity({ amount: "100", asset: baseAsset }),
    quoteQuantity: new Money({ amount: "10", asset: quoteAsset }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const portfolio = new Portfolio().applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  }).portfolio
  const recoveryLedger = RecoveryLedger.empty({ market }).applyFill({ fill }).ledger
  return Object.freeze({ portfolio, recoveryLedger })
}

function createExistingRecoverySell() {
  return Object.freeze({
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    status: "OPEN",
    clientOrderId: "cg-filter-existing-sell",
    brokerOrderId: "broker-sell-42",
    remainingQuantity: new Quantity({ amount: "10", asset: baseAsset }),
  })
}

function evaluateProductionStrategy({ metadata, recoveryState, activeSell }) {
  return evaluateConservativeStrategy({
    marketPrice: { symbol: SYMBOL, price: "0.1", timestamp: 1_800_000_000_000 },
    pairConfig: {
      priceStepPercent: 0.05,
      orderQuantity: 100,
      keepQuantity: 1,
      minProfit: 0.01,
      makerPercent: 0,
      takerPercent: 0.075,
    },
    settings: {},
    portfolio: recoveryState.portfolio,
    recoveryLedger: recoveryState.recoveryLedger,
    marketMetadata: metadata,
    activeOrders: [activeSell],
  })
}

function createAssertion({ name, actual, expected }) {
  return Object.freeze({ name, passed: isDeepStrictEqual(actual, expected), actual, expected })
}

function validateInput({ input }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Conservative scenario input must be a JSON object")
  }
  for (const key of Object.keys(input)) {
    throw new TypeError(`Unknown scenario input field: ${key}`)
  }
  return Object.freeze({})
}

function assertNotAborted({ signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
}

export async function executeConservativeRunnerScenario({ runId, scenarioId, input, signal } = {}) {
  assertNotAborted({ signal })
  if (scenarioId !== SCENARIO_ID) {
    throw new Error(`Conservative scenario "${scenarioId}" is not supported by the current isolated adapter.`)
  }
  const effectiveInput = validateInput({ input: input ?? {} })
  const recoveryState = createRecoveryState()
  const activeSell = createExistingRecoverySell()
  const requestedSymbols = []
  let refreshRequests = 0
  let now = 1_800_000_000_000
  const startupMetadata = createMarketMetadata({ metadataVersion: 0, capturedAt: now })
  const cache = createMarketMetadataCache({
    getMarketMetadata: ({ symbol: requestedSymbol }) => {
      if (requestedSymbol !== SYMBOL) {
        throw new Error(`Unexpected startup metadata lookup for ${requestedSymbol}`)
      }
      return startupMetadata
    },
    getSymbolFilters: async ({ symbol: requestedSymbol }) => {
      refreshRequests += 1
      requestedSymbols.push(requestedSymbol)
      return { ok: true, data: createMarketMetadata({ metadataVersion: 1, capturedAt: now }) }
    },
    validateMarketMetadata: ({ marketMetadata }) => marketMetadata,
    now: () => now,
  })
  const trace = []
  const assertions = []
  const normalResult = await cache.refreshMarketMetadata({
    symbol: SYMBOL,
    pairConfig: {},
    metadata: cache.getCurrentMarketMetadata({ symbol: SYMBOL }),
  })
  now += 24 * 60 * 60 * 1000
  const delayedResult = await cache.refreshMarketMetadata({
    symbol: SYMBOL,
    pairConfig: {},
    metadata: normalResult.data,
  })
  assertNotAborted({ signal })
  const delayedDecision = evaluateProductionStrategy({
    metadata: delayedResult.data,
    recoveryState,
    activeSell,
  })
  trace.push(Object.freeze({
    id: "normal-evaluation",
    kind: "production-domain-function",
    source: "evaluateConservativeStrategy",
    label: "Evaluate the production Conservative strategy with the existing acknowledged recovery SELL",
    inputs: Object.freeze({
      symbol: SYMBOL,
      metadataVersion: delayedResult.data.metadataVersion,
      elapsedSinceStartupMs: now - startupMetadata.metadataCapturedAt,
      activeSellClientOrderId: activeSell.clientOrderId,
      activeSellBrokerOrderId: activeSell.brokerOrderId,
    }),
    outputs: delayedDecision,
  }))
  trace.push(Object.freeze({
    id: "startup-cache-reuse",
    kind: "production-use-case",
    source: "createMarketMetadataCache",
    label: "Reuse startup metadata after 24 hours without an exchange request",
    inputs: Object.freeze({ symbol: SYMBOL, force: false }),
    outputs: Object.freeze({ metadataVersion: delayedResult.data.metadataVersion, refreshRequests }),
  }))
  assertions.push(createAssertion({
    name: "24-hour normal evaluation reuses startup filters without a broker request",
    actual: Object.freeze({ metadataVersion: delayedResult.data.metadataVersion, refreshRequests }),
    expected: Object.freeze({ metadataVersion: 0, refreshRequests: 0 }),
  }))
  assertions.push(createAssertion({
    name: "the production Conservative strategy preserves the exact active recovery SELL and emits no replacement",
    actual: Object.freeze({
      action: delayedDecision.action,
      clientOrderId: activeSell.clientOrderId,
      brokerOrderId: activeSell.brokerOrderId,
    }),
    expected: Object.freeze({
      action: "NO_ACTION",
      clientOrderId: "cg-filter-existing-sell",
      brokerOrderId: "broker-sell-42",
    }),
  }))
  const brokerRejection = Object.freeze({
    code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
    outcomeUnknown: false,
  })
  const rejectionClassification = classifySubmissionFailure({
    order: activeSell,
    error: brokerRejection,
  })
  const ambiguousClassification = classifySubmissionFailure({
    order: activeSell,
    error: Object.freeze({
      code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
      outcomeUnknown: true,
    }),
  })
  const pauses = []
  trace.push(Object.freeze({
    id: "broker-rejection-classification",
    kind: "production-use-case",
    source: "classifySubmissionFailure",
    label: "Classify the broker response using the production submission-failure policy",
    inputs: Object.freeze({ symbol: SYMBOL, error: brokerRejection }),
    outputs: rejectionClassification,
  }))
  assertions.push(createAssertion({
    name: "only a definite filter rejection with a known outcome authorizes metadata refresh",
    actual: Object.freeze({
      definiteFilterRejection: rejectionClassification.definiteFilterRejection,
      ambiguousOutcomeRejected: ambiguousClassification.definiteFilterRejection,
      refreshRequestsBeforeDefiniteRejection: refreshRequests,
    }),
    expected: Object.freeze({
      definiteFilterRejection: true,
      ambiguousOutcomeRejected: false,
      refreshRequestsBeforeDefiniteRejection: 0,
    }),
  }))
  if (!rejectionClassification.definiteFilterRejection) {
    throw new Error("Production submission-failure policy did not classify the scenario rejection as definite.")
  }
  const rejectionRefresh = await refreshFiltersAfterDefiniteBrokerRejection({
    order: activeSell,
    pairs: { [SYMBOL]: {} },
    getCurrentMarketMetadata: cache.getCurrentMarketMetadata,
    refreshMarketMetadata: cache.refreshMarketMetadata,
    pause: async (input) => pauses.push(input),
  })
  assertNotAborted({ signal })
  if (!rejectionRefresh?.ok || pauses.length > 0) {
    throw new Error("The production rejection handler did not refresh the rejected market successfully.")
  }
  const rejectionMetadata = rejectionRefresh.data
  const refreshedDecision = evaluateProductionStrategy({
    metadata: rejectionMetadata,
    recoveryState,
    activeSell,
  })
  trace.push(Object.freeze({
    id: "broker-rejection",
    kind: "simulated-broker",
    label: "Inject a definite exchange-filter rejection for the active market",
    inputs: Object.freeze({ symbol: SYMBOL, rejection: brokerRejection.code }),
    outputs: Object.freeze({ refreshRequests, requestedSymbols: [...requestedSymbols] }),
  }))
  trace.push(Object.freeze({
    id: "rejection-refresh",
    kind: "production-use-case",
    source: "refreshFiltersAfterDefiniteBrokerRejection",
    label: "Use the production rejection handler to refresh only the rejected symbol",
    inputs: Object.freeze({ symbol: SYMBOL }),
    outputs: Object.freeze({ metadata: rejectionMetadata, pauses }),
  }))
  trace.push(Object.freeze({
    id: "rejection-cache",
    kind: "production-use-case",
    source: "createMarketMetadataCache",
    label: "Store the validated refreshed metadata in the production cache",
    inputs: Object.freeze({ symbol: SYMBOL }),
    outputs: rejectionMetadata,
  }))
  assertions.push(createAssertion({
    name: "definite broker filter rejection refreshes only the rejected symbol once",
    actual: Object.freeze({
      refreshRequests,
      requestedSymbols: [...requestedSymbols],
      metadataVersion: rejectionMetadata.metadataVersion,
      pauses: pauses.length,
    }),
    expected: Object.freeze({ refreshRequests: 1, requestedSymbols: [SYMBOL], metadataVersion: 1, pauses: 0 }),
  }))
  const subsequentResult = await cache.refreshMarketMetadata({
    symbol: SYMBOL,
    pairConfig: {},
    metadata: rejectionMetadata,
  })
  trace.push(Object.freeze({
    id: "subsequent-evaluation",
    kind: "production-domain-function",
    source: "evaluateConservativeStrategy",
    label: "Evaluate the production Conservative strategy again using refreshed cached metadata",
    inputs: Object.freeze({ symbol: SYMBOL, metadataVersion: subsequentResult.data.metadataVersion }),
    outputs: refreshedDecision,
  }))
  assertions.push(createAssertion({
    name: "the next evaluation reuses refreshed metadata without another broker request",
    actual: Object.freeze({
      metadataVersion: subsequentResult.data.metadataVersion,
      refreshRequests,
      action: refreshedDecision.action,
    }),
    expected: Object.freeze({ metadataVersion: 1, refreshRequests: 1, action: "NO_ACTION" }),
  }))
  trace.push(...assertions.map((assertion, index) => Object.freeze({
    id: `assertion-${index + 1}`,
    kind: "assertion",
    label: assertion.name,
    outputs: assertion,
  })))
  return Object.freeze({
    runId,
    strategyId: "CG-conservative",
    scenarioId: SCENARIO_ID,
    scenarioName: SCENARIO_NAME,
    input: effectiveInput,
    output: Object.freeze({
      normalEvaluation: Object.freeze({
        refreshRequests: 0,
        metadataVersion: delayedResult.data.metadataVersion,
        decision: delayedDecision,
      }),
      activeSell: Object.freeze({
        clientOrderId: activeSell.clientOrderId,
        brokerOrderId: activeSell.brokerOrderId,
      }),
      rejectionRefresh: Object.freeze({
        refreshRequests,
        requestedSymbols: Object.freeze([...requestedSymbols]),
        metadataVersion: rejectionRefresh.data.metadataVersion,
      }),
      subsequentEvaluation: Object.freeze({
        refreshRequests,
        metadataVersion: subsequentResult.data.metadataVersion,
        decision: refreshedDecision,
      }),
    }),
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze(trace),
    diagnostics: Object.freeze([]),
    source: "production-domain-functions",
  })
}

export function getConservativeRunnerCatalog() {
  return getCgConservativeScenarioRegistration().scenarios
}
