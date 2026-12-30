import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { RecoveryLedger } from "../../../../src/strategies/coin-grabber/conservative/domain/recovery-ledger.js"
import { evaluateConservativeStrategy } from "../../../../src/strategies/coin-grabber/conservative/domain/strategy.js"
import { createMarketMetadataCache } from "../../../../src/use-cases/create-market-metadata-cache.js"
import {
  classifySubmissionFailure,
  refreshFiltersAfterDefiniteBrokerRejection,
} from "../../../../src/use-cases/submission-failure-handling.js"

const SCENARIO_ID = "CON-FILTER-002"
const SCENARIO_NAME = "Startup exchange filters refresh only after a definite broker filter rejection"
const SYMBOL = "DOGEUSDT"
const baseAsset = new Asset({
  id: "asset:DOGE",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: SYMBOL,
  baseAsset,
  quoteAsset,
})
const pairConfig = Object.freeze({
  priceStepPercent: 0.05,
  investmentLimit: "100",
  orderQuantity: "100",
  keepQuantity: 1,
  minProfit: 0.01,
  fees: {
    makerRate: "0",
    takerRate: "0.00075"
  },
})

function createMarketMetadata({
  metadataVersion,
  capturedAt
}) {
  return Object.freeze({
    market,
    orderType: "LIMIT_MAKER",
    metadataVersion,
    metadataCapturedAt: capturedAt,
    tradingRules: Object.freeze({
      constraints: Object.freeze([
        Object.freeze({
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "0.001" }),
        }),
        Object.freeze({
          type: "QUANTITY_INCREMENT",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "1" }),
        }),
        Object.freeze({
          type: "MIN_QUANTITY",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "1" }),
        }),
        Object.freeze({
          type: "MIN_NOTIONAL",
          status: "SUPPORTED",
          value: Object.freeze({ amount: "5" }),
        }),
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
    price: new Money({
      amount: "0.1",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "100",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  const { portfolio } = new Portfolio().applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const recoveryLedger = RecoveryLedger.empty({ market }).applyFill({ fill }).ledger
  return Object.freeze({
    portfolio,
    recoveryLedger,
  })
}

function createExistingRecoverySell() {
  return Object.freeze({
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    status: "OPEN",
    clientOrderId: "cg-filter-existing-sell",
    brokerOrderId: "broker-sell-42",
    remainingQuantity: new Quantity({
      amount: "10",
      asset: baseAsset,
    }),
  })
}

function evaluateProductionStrategy({
  metadata,
  recoveryState,
  activeSell
}) {
  return evaluateConservativeStrategy({
    marketPrice: {
      symbol: SYMBOL,
      price: "0.1",
      timestamp: 1_800_000_000_000,
    },
    pairConfig,
    settings: {},
    portfolio: recoveryState.portfolio,
    recoveryLedger: recoveryState.recoveryLedger,
    marketMetadata: metadata,
    activeOrders: [activeSell],
  })
}

function createScenarioContext() {
  let now = 1_800_000_000_000
  let refreshRequests = 0
  const requestedSymbols = []
  const startupMetadata = createMarketMetadata({
    metadataVersion: 0,
    capturedAt: now,
  })
  const cache = createMarketMetadataCache({
    getMarketMetadata: ({ symbol }) => {
      if (symbol !== SYMBOL) {
        throw new Error(`Unexpected startup metadata lookup for ${symbol}`)
      }
      return startupMetadata
    },
    getSymbolFilters: async ({ symbol }) => {
      refreshRequests += 1
      requestedSymbols.push(symbol)
      return {
        ok: true,
        data: createMarketMetadata({
          metadataVersion: 1,
          capturedAt: now,
        }),
      }
    },
    validateMarketMetadata: ({ marketMetadata }) => marketMetadata,
    now: () => now,
  })
  return Object.freeze({
    cache,
    startupMetadata,
    recoveryState: createRecoveryState(),
    activeSell: createExistingRecoverySell(),
    requestedSymbols,
    advanceClock: () => {
      now += 24 * 60 * 60 * 1000
    },
    getRefreshRequests: () => refreshRequests,
  })
}

function createTraceStep({
  id,
  kind,
  source,
  label,
  inputs,
  outputs
}) {
  return Object.freeze({
    id,
    kind,
    ...(source === undefined ? {} : { source }),
    label,
    inputs,
    outputs,
  })
}

function createAssertion({
  name,
  actual,
  expected
}) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function validateInput({ input }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Conservative scenario input must be a JSON object")
  }
  const [unknownKey] = Object.keys(input)
  if (unknownKey !== undefined) {
    throw new TypeError(`Unknown scenario input field: ${unknownKey}`)
  }
  return Object.freeze({})
}

function assertNotAborted({ signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
}

async function evaluateStartupMetadata({
  context,
  signal
}) {
  const normalResult = await context.cache.refreshMarketMetadata({
    symbol: SYMBOL,
    pairConfig,
    metadata: context.cache.getCurrentMarketMetadata({ symbol: SYMBOL }),
  })
  context.advanceClock()
  const delayedResult = await context.cache.refreshMarketMetadata({
    symbol: SYMBOL,
    pairConfig,
    metadata: normalResult.data,
  })
  assertNotAborted({ signal })
  const decision = evaluateProductionStrategy({
    metadata: delayedResult.data,
    recoveryState: context.recoveryState,
    activeSell: context.activeSell,
  })
  return Object.freeze({
    delayedResult,
    decision,
  })
}

function recordStartupEvaluation({
  context,
  startup,
  trace,
  assertions
}) {
  const refreshRequests = context.getRefreshRequests()
  trace.push(createTraceStep({
    id: "normal-evaluation",
    kind: "production-domain-function",
    source: "evaluateConservativeStrategy",
    label: "Evaluate the production Conservative strategy with the existing acknowledged recovery SELL",
    inputs: {
      symbol: SYMBOL,
      metadataVersion: startup.delayedResult.data.metadataVersion,
      elapsedSinceStartupMs: 24 * 60 * 60 * 1000,
      activeSellClientOrderId: context.activeSell.clientOrderId,
      activeSellBrokerOrderId: context.activeSell.brokerOrderId,
    },
    outputs: startup.decision,
  }))
  trace.push(createTraceStep({
    id: "startup-cache-reuse",
    kind: "production-use-case",
    source: "createMarketMetadataCache",
    label: "Reuse startup metadata after 24 hours without an exchange request",
    inputs: {
      symbol: SYMBOL,
      force: false,
    },
    outputs: {
      metadataVersion: startup.delayedResult.data.metadataVersion,
      refreshRequests,
    },
  }))
  assertions.push(createAssertion({
    name: "24-hour normal evaluation reuses startup filters without a broker request",
    actual: {
      metadataVersion: startup.delayedResult.data.metadataVersion,
      refreshRequests,
    },
    expected: {
      metadataVersion: 0,
      refreshRequests: 0,
    },
  }))
  assertions.push(createAssertion({
    name: "the production Conservative strategy preserves the exact active recovery SELL and emits no replacement",
    actual: {
      action: startup.decision.action,
      clientOrderId: context.activeSell.clientOrderId,
      brokerOrderId: context.activeSell.brokerOrderId,
    },
    expected: {
      action: "NO_ACTION",
      clientOrderId: "cg-filter-existing-sell",
      brokerOrderId: "broker-sell-42",
    },
  }))
}

async function runStartupEvaluation({
  context,
  trace,
  assertions,
  signal
}) {
  const startup = await evaluateStartupMetadata({
    context,
    signal,
  })
  recordStartupEvaluation({
    context,
    startup,
    trace,
    assertions,
  })
  return startup
}

function classifyBrokerRejection({
  context,
  trace,
  assertions
}) {
  const brokerRejection = Object.freeze({
    code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
    outcomeUnknown: false,
  })
  const classification = classifySubmissionFailure({
    order: context.activeSell,
    error: brokerRejection,
  })
  const ambiguous = classifySubmissionFailure({
    order: context.activeSell,
    error: {
      code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
      outcomeUnknown: true,
    },
  })
  trace.push(createTraceStep({
    id: "broker-rejection-classification",
    kind: "production-use-case",
    source: "classifySubmissionFailure",
    label: "Classify the broker response using the production submission-failure policy",
    inputs: {
      symbol: SYMBOL,
      error: brokerRejection,
    },
    outputs: classification,
  }))
  assertions.push(createAssertion({
    name: "only a definite filter rejection with a known outcome authorizes metadata refresh",
    actual: {
      definiteFilterRejection: classification.definiteFilterRejection,
      ambiguousOutcomeRejected: ambiguous.definiteFilterRejection,
      refreshRequestsBeforeDefiniteRejection: context.getRefreshRequests(),
    },
    expected: {
      definiteFilterRejection: true,
      ambiguousOutcomeRejected: false,
      refreshRequestsBeforeDefiniteRejection: 0,
    },
  }))
  if (!classification.definiteFilterRejection) {
    throw new Error("Production submission-failure policy did not classify the scenario rejection as definite.")
  }
  return brokerRejection
}

async function refreshRejectedMarket({
  context,
  brokerRejection,
  trace,
  signal
}) {
  const pauses = []
  const refresh = await refreshFiltersAfterDefiniteBrokerRejection({
    order: context.activeSell,
    pairs: {
      [SYMBOL]: pairConfig,
    },
    getCurrentMarketMetadata: context.cache.getCurrentMarketMetadata,
    refreshMarketMetadata: context.cache.refreshMarketMetadata,
    pause: async (input) => pauses.push(input),
  })
  assertNotAborted({ signal })
  if (!refresh?.ok || pauses.length > 0) {
    throw new Error("The production rejection handler did not refresh the rejected market successfully.")
  }
  trace.push(createTraceStep({
    id: "broker-rejection",
    kind: "simulated-broker",
    label: "Inject a definite exchange-filter rejection for the active market",
    inputs: {
      symbol: SYMBOL,
      rejection: brokerRejection.code,
    },
    outputs: {
      refreshRequests: context.getRefreshRequests(),
      requestedSymbols: [...context.requestedSymbols],
    },
  }))
  trace.push(createTraceStep({
    id: "rejection-refresh",
    kind: "production-use-case",
    source: "refreshFiltersAfterDefiniteBrokerRejection",
    label: "Use the production rejection handler to refresh only the rejected symbol",
    inputs: {
      symbol: SYMBOL,
    },
    outputs: {
      metadata: refresh.data,
      pauses,
    },
  }))
  trace.push(createTraceStep({
    id: "rejection-cache",
    kind: "production-use-case",
    source: "createMarketMetadataCache",
    label: "Store the validated refreshed metadata in the production cache",
    inputs: {
      symbol: SYMBOL,
    },
    outputs: refresh.data,
  }))
  return Object.freeze({
    refresh,
    pauses,
  })
}

function recordRejectionRefreshAssertion({
  context,
  assertions,
  refresh,
  pauses
}) {
  assertions.push(createAssertion({
    name: "definite broker filter rejection refreshes only the rejected symbol once",
    actual: {
      refreshRequests: context.getRefreshRequests(),
      requestedSymbols: [...context.requestedSymbols],
      metadataVersion: refresh.data.metadataVersion,
      pauses: pauses.length,
    },
    expected: {
      refreshRequests: 1,
      requestedSymbols: [SYMBOL],
      metadataVersion: 1,
      pauses: 0,
    },
  }))
}

async function runDefiniteRejectionRefresh({
  context,
  trace,
  assertions,
  signal
}) {
  const brokerRejection = classifyBrokerRejection({
    context,
    trace,
    assertions,
  })
  const refreshed = await refreshRejectedMarket({
    context,
    brokerRejection,
    trace,
    signal,
  })
  const decision = evaluateProductionStrategy({
    metadata: refreshed.refresh.data,
    recoveryState: context.recoveryState,
    activeSell: context.activeSell,
  })
  recordRejectionRefreshAssertion({
    context,
    assertions,
    refresh: refreshed.refresh,
    pauses: refreshed.pauses,
  })
  return Object.freeze({
    refresh: refreshed.refresh,
    decision,
  })
}

async function runSubsequentEvaluation({
  context,
  rejectionRefresh,
  trace,
  assertions,
  signal
}) {
  const result = await context.cache.refreshMarketMetadata({
    symbol: SYMBOL,
    pairConfig,
    metadata: rejectionRefresh.refresh.data,
  })
  assertNotAborted({ signal })
  trace.push(createTraceStep({
    id: "subsequent-evaluation",
    kind: "production-domain-function",
    source: "evaluateConservativeStrategy",
    label: "Evaluate the production Conservative strategy again using refreshed cached metadata",
    inputs: {
      symbol: SYMBOL,
      metadataVersion: result.data.metadataVersion,
    },
    outputs: rejectionRefresh.decision,
  }))
  assertions.push(createAssertion({
    name: "the next evaluation reuses refreshed metadata without another broker request",
    actual: {
      metadataVersion: result.data.metadataVersion,
      refreshRequests: context.getRefreshRequests(),
      action: rejectionRefresh.decision.action,
    },
    expected: {
      metadataVersion: 1,
      refreshRequests: 1,
      action: "NO_ACTION",
    },
  }))
  return result
}

function appendAssertionTrace({
  trace,
  assertions
}) {
  for (const assertion of assertions) {
    trace.push(createTraceStep({
      id: `assertion-${trace.length + 1}`,
      kind: "assertion",
      label: assertion.name,
      inputs: {},
      outputs: assertion,
    }))
  }
}

function createScenarioResult({
  runId,
  input,
  context,
  startup,
  rejection,
  subsequent,
  trace,
  assertions
}) {
  return Object.freeze({
    runId,
    strategyId: "CG-conservative",
    scenarioId: SCENARIO_ID,
    scenarioName: SCENARIO_NAME,
    input,
    output: Object.freeze({
      normalEvaluation: Object.freeze({
        refreshRequests: 0,
        metadataVersion: startup.delayedResult.data.metadataVersion,
        decision: startup.decision,
      }),
      activeSell: Object.freeze({
        clientOrderId: context.activeSell.clientOrderId,
        brokerOrderId: context.activeSell.brokerOrderId,
      }),
      rejectionRefresh: Object.freeze({
        refreshRequests: context.getRefreshRequests(),
        requestedSymbols: Object.freeze([...context.requestedSymbols]),
        metadataVersion: rejection.refresh.data.metadataVersion,
      }),
      subsequentEvaluation: Object.freeze({
        refreshRequests: context.getRefreshRequests(),
        metadataVersion: subsequent.data.metadataVersion,
        decision: rejection.decision,
      }),
    }),
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze(trace),
    diagnostics: Object.freeze([]),
    source: "production-domain-functions",
  })
}

export async function executeConservativeRunnerScenario({
  runId,
  scenarioId,
  input,
  signal
} = {}) {
  assertNotAborted({ signal })
  if (scenarioId !== SCENARIO_ID) {
    throw new Error(`Conservative scenario "${scenarioId}" is not supported by the current isolated adapter.`)
  }
  const effectiveInput = validateInput({
    input: input ?? {},
  })
  const context = createScenarioContext()
  const trace = []
  const assertions = []
  const startup = await runStartupEvaluation({
    context,
    trace,
    assertions,
    signal,
  })
  const rejection = await runDefiniteRejectionRefresh({
    context,
    trace,
    assertions,
    signal,
  })
  const subsequent = await runSubsequentEvaluation({
    context,
    rejectionRefresh: rejection,
    trace,
    assertions,
    signal,
  })
  appendAssertionTrace({
    trace,
    assertions,
  })
  return createScenarioResult({
    runId,
    input: effectiveInput,
    context,
    startup,
    rejection,
    subsequent,
    trace,
    assertions,
  })
}

