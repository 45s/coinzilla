function validateStrategyPolicy({ strategyPolicy } = {}) {
  if (!strategyPolicy || typeof strategyPolicy.evaluate !== "function" ||
      typeof strategyPolicy.evaluateTrailingBuyRepricing !== "function") {
    throw new TypeError("strategyPolicy must provide evaluate and evaluateTrailingBuyRepricing functions")
  }
}

function validateRequiredCallbacks({ callbacks } = {}) {
  for (const [name, callback] of Object.entries(callbacks)) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}

function validateOperationalStateSubmissionCallbacks({
  onOperationalStateSubmissionIntent,
  onOperationalStateSubmissionOutcome,
  requireOperationalStateSubmissionDurability = false,
} = {}) {
  if (onOperationalStateSubmissionIntent !== undefined &&
      typeof onOperationalStateSubmissionIntent !== "function") {
    throw new TypeError("onOperationalStateSubmissionIntent must be a function")
  }
  if (onOperationalStateSubmissionOutcome !== undefined &&
      typeof onOperationalStateSubmissionOutcome !== "function") {
    throw new TypeError("onOperationalStateSubmissionOutcome must be a function")
  }
  if ((onOperationalStateSubmissionIntent === undefined) !==
      (onOperationalStateSubmissionOutcome === undefined)) {
    throw new TypeError("onOperationalStateSubmissionIntent and onOperationalStateSubmissionOutcome must be provided together")
  }
  if (typeof requireOperationalStateSubmissionDurability !== "boolean") {
    throw new TypeError("requireOperationalStateSubmissionDurability must be a boolean")
  }
  if (requireOperationalStateSubmissionDurability &&
      (onOperationalStateSubmissionIntent === undefined ||
       onOperationalStateSubmissionOutcome === undefined)) {
    throw new TypeError("onOperationalStateSubmissionIntent and onOperationalStateSubmissionOutcome are required when the Operational State Store is configured")
  }
}

function validateOperationalStateCancellationCallbacks({
  onOperationalStateCancellationIntent,
  onOperationalStateCancellationOutcome,
  requireOperationalStateCancellationDurability = false,
} = {}) {
  if (onOperationalStateCancellationIntent !== undefined &&
      typeof onOperationalStateCancellationIntent !== "function") {
    throw new TypeError("onOperationalStateCancellationIntent must be a function")
  }
  if (onOperationalStateCancellationOutcome !== undefined &&
      typeof onOperationalStateCancellationOutcome !== "function") {
    throw new TypeError("onOperationalStateCancellationOutcome must be a function")
  }
  if ((onOperationalStateCancellationIntent === undefined) !==
      (onOperationalStateCancellationOutcome === undefined)) {
    throw new TypeError("onOperationalStateCancellationIntent and onOperationalStateCancellationOutcome must be provided together")
  }
  if (typeof requireOperationalStateCancellationDurability !== "boolean") {
    throw new TypeError("requireOperationalStateCancellationDurability must be a boolean")
  }
  if (requireOperationalStateCancellationDurability &&
      (onOperationalStateCancellationIntent === undefined ||
       onOperationalStateCancellationOutcome === undefined)) {
    throw new TypeError("onOperationalStateCancellationIntent and onOperationalStateCancellationOutcome are required when cancellation durability is enabled")
  }
}

function validateMarketFreshnessCallbacks({
  isMarketPriceFresh,
  isMarketBookFresh,
  now,
  hasUnownedOpenOrdersForSymbol,
} = {}) {
  if (typeof isMarketPriceFresh !== "function") {
    throw new TypeError("isMarketPriceFresh must be a function")
  }
  if (typeof hasUnownedOpenOrdersForSymbol !== "function") {
    throw new TypeError("hasUnownedOpenOrdersForSymbol must be a function")
  }
  if (typeof isMarketBookFresh !== "function") {
    throw new TypeError("isMarketBookFresh must be a function")
  }
  if (typeof now !== "function") {
    throw new TypeError("now must be a function")
  }
}

function validateOptionalCallbacks({
  getVolatilityData,
  isMarketPriceFresh,
  isMarketBookFresh,
  now,
  onOperationalStateSubmissionIntent,
  onOperationalStateSubmissionOutcome,
  requireOperationalStateSubmissionDurability,
  onOperationalStateCancellationIntent,
  onOperationalStateCancellationOutcome,
  requireOperationalStateCancellationDurability = false,
  onOperationalStateStrategyMarketPaused,
  hasUnownedOpenOrdersForSymbol,
} = {}) {
  if (getVolatilityData !== undefined && typeof getVolatilityData !== "function") {
    throw new TypeError("getVolatilityData must be a function when provided")
  }
  validateOperationalStateSubmissionCallbacks({
    onOperationalStateSubmissionIntent,
    onOperationalStateSubmissionOutcome,
    requireOperationalStateSubmissionDurability,
  })
  validateOperationalStateCancellationCallbacks({
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    requireOperationalStateCancellationDurability,
  })
  if (onOperationalStateStrategyMarketPaused !== undefined &&
      typeof onOperationalStateStrategyMarketPaused !== "function") {
    throw new TypeError("onOperationalStateStrategyMarketPaused must be a function")
  }
  validateMarketFreshnessCallbacks({
    isMarketPriceFresh,
    isMarketBookFresh,
    now,
    hasUnownedOpenOrdersForSymbol,
  })
}

function validateLegacyPositionReducerEvaluator({ evaluateLegacyPositionReducerTransition } = {}) {
  if (evaluateLegacyPositionReducerTransition !== undefined &&
      typeof evaluateLegacyPositionReducerTransition !== "function") {
    throw new TypeError("evaluateLegacyPositionReducerTransition must be a function when provided")
  }
}

function validateInitialState({ initialState } = {}) {
  if (!initialState || typeof initialState !== "object" || Array.isArray(initialState)) {
    throw new TypeError("initialState must be an object")
  }
}

/**
 * Validate the injected ports and optional callbacks before composing the engine.
 * @param {object} options Engine dependencies and initial state.
 * @returns {void}
 */
export function validateConservativeTradingEngineOptions({
  strategyPolicy,
  getPortfolio,
  getRecoveryLedger,
  getMarketMetadata,
  getAccountSnapshot,
  updateTradingAccounting,
  completeRecoveryCycle,
  canTrade,
  onPause,
  isStopping,
  getVolatilityData,
  isMarketPriceFresh,
  isMarketBookFresh,
  now,
  onOperationalStateSubmissionIntent,
  onOperationalStateSubmissionOutcome,
  requireOperationalStateSubmissionDurability,
  onOperationalStateCancellationIntent,
  onOperationalStateCancellationOutcome,
  requireOperationalStateCancellationDurability,
  onOperationalStateStrategyMarketPaused,
  hasUnownedOpenOrdersForSymbol,
  evaluateLegacyPositionReducerTransition,
  initialState,
} = {}) {
  validateStrategyPolicy({ strategyPolicy })
  validateRequiredCallbacks({
    callbacks: {
      getPortfolio,
      getRecoveryLedger,
      getMarketMetadata,
      getAccountSnapshot,
      updateTradingAccounting,
      completeRecoveryCycle,
      canTrade,
      onPause,
      isStopping,
    },
  })
  validateOptionalCallbacks({
    getVolatilityData,
    isMarketPriceFresh,
    isMarketBookFresh,
    now,
    onOperationalStateSubmissionIntent,
    onOperationalStateSubmissionOutcome,
    requireOperationalStateSubmissionDurability,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    requireOperationalStateCancellationDurability,
    onOperationalStateStrategyMarketPaused,
    hasUnownedOpenOrdersForSymbol,
  })
  validateLegacyPositionReducerEvaluator({ evaluateLegacyPositionReducerTransition })
  validateInitialState({ initialState })
}
