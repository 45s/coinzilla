import { createCheck, safeIdentity, isTimestamp, ageMs } from "./readiness-report-primitives.js"

export function createMarketCheck(options = {}) {
  return createCheck({
    ...options,
    scope: "MARKET",
  })
}

function identitiesMatch({ expected, actual } = {}) {
  if (!expected || !actual) {
    return false
  }
  const requiredFields = ["providerInstanceId", "providerType", "environment"]
  for (const field of [...requiredFields, "accountId"]) {
    if (expected[field] !== undefined && expected[field] !== null &&
        expected[field] !== actual[field]) {
      return false
    }
  }
  return requiredFields.every((field) =>
    typeof actual[field] === "string" && actual[field].length > 0)
}


export function createDisabledMarketReport({ market, observedAt } = {}) {
  const check = createMarketCheck({
    id: "market.configuration",
    status: "NOT_APPLICABLE",
    code: "MARKET_DISABLED",
    message: "The market is disabled by effective runtime configuration.",
    expected: "Only explicitly enabled markets participate in trading.",
    remediation: "Enable the market explicitly if it should participate in this runtime.",
    observedAt,
    details: {
      enabled: false,
    },
  })
  return {
    symbol: market.symbol,
    enabled: false,
    readiness: "DISABLED",
    blockers: ["MARKET_DISABLED"],
    warnings: [],
    checks: [check],
  }
}


export function createMarketRouteCheck({ market, input, routeRequired, bookRequired, runtime, observedAt } = {}) {
  const route = input.route ?? {}
  if (!input.route && runtime.startupBoundary !== true) {
    return createMarketCheck({
      id: "market.route",
      status: "NOT_APPLICABLE",
      code: "MARKET_ROUTE_NOT_IN_OPERATOR_SNAPSHOT",
      message: "Provider/account/environment route evidence is not included in this operator snapshot.",
      expected: "The startup boundary verifies the configured provider route for every enabled market.",
      remediation: "Inspect startup diagnostics for the authoritative per-market route result.",
      observedAt,
      blocksTrading: false,
      sourceOfTruth: "Startup subscription identity snapshot; not included in this live operator read",
    })
  }
  const {expected} = route
  const priceIdentity = route.priceSourceIdentity ?? route.actual
  const bookIdentity = route.bookSourceIdentity ?? route.actual
  let matches = true
  if (routeRequired) {
    matches = identitiesMatch({ expected,
actual: priceIdentity }) &&
      route.priceSubscriptionReady === true
    if (matches && bookRequired) {
      matches = identitiesMatch({ expected,
actual: bookIdentity }) &&
        route.bookSubscriptionReady === true
    }
  }
  let status = "PASS"
  let code = "MARKET_DATA_ROUTE_VERIFIED"
  let message = "Market-data price and required book streams use the configured provider route."
  if (!routeRequired) {
    status = "NOT_APPLICABLE"
    code = "MARKET_DATA_ROUTE_NOT_REQUIRED"
    message = "Market-data subscription is intentionally suppressed by external-order policy."
  } else if (!matches) {
    status = "BLOCKED"
    code = "MARKET_DATA_ROUTE_NOT_VERIFIED"
    message = "Market-data subscription or provider/account/environment identity is missing or mismatched."
  }
  return createMarketCheck({
    id: "market.route",
    status,
    code,
    message,
    expected: "The expected provider instance, provider type, environment and account identity match the active subscriptions.",
    remediation: "Verify the per-symbol market-data provider route; do not silently fall back to another provider.",
    observedAt,
    details: {
      symbol: market.symbol,
      expected: safeIdentity(expected),
      actualPriceSource: safeIdentity(priceIdentity),
      actualBookSource: bookRequired ? safeIdentity(bookIdentity) : null,
      priceSubscriptionReady: route.priceSubscriptionReady === true,
      bookSubscriptionReady: route.bookSubscriptionReady === true,
      required: routeRequired,
    },
  })
}


export function createMissingMarketPriceSnapshotCheck({ market, observedAt } = {}) {
  return createMarketCheck({
    id: "market.price",
    status: "NOT_APPLICABLE",
    code: "MARKET_PRICE_EVENT_NOT_IN_OPERATOR_SNAPSHOT",
    message: "First-event provenance is not included in this operator snapshot; the engine's live freshness gate remains authoritative.",
    expected: "Startup verifies an accepted first price event or initial seed before trading activation.",
    remediation: "Inspect startup diagnostics for the authoritative first-price event result.",
    observedAt,
    blocksTrading: false,
    sourceOfTruth: "Existing engine market-price freshness snapshot; first-event provenance is not included in this operator read",
    details: {
      fresh: market.priceFresh === true,
      timestamp: isTimestamp(market.priceTimestamp) ? market.priceTimestamp : null,
      ageMs: ageMs({ observedAt,
timestamp: market.priceTimestamp }),
    },
  })
}


function getMarketPriceReadinessOutcome({ routeRequired, ready } = {}) {
  if (!routeRequired) {
    return {
      status: "NOT_APPLICABLE",
      code: "MARKET_PRICE_NOT_REQUIRED",
      message: "Market-data intake is intentionally suppressed by external-order policy.",
    }
  }
  if (ready) {
    return {
      status: "PASS",
      code: "MARKET_PRICE_READY",
      message: "A valid fresh price is available from an accepted WebSocket event or initial seed.",
    }
  }
  return {
    status: "BLOCKED",
    code: "MARKET_PRICE_NOT_READY",
    message: "No valid fresh market price is confirmed; subscription acknowledgement alone is insufficient.",
  }
}


export function createMarketPriceCheck({ market, input, routeRequired, runtime, observedAt } = {}) {
  if (!input.price && runtime.startupBoundary !== true) {
    return createMissingMarketPriceSnapshotCheck({ market,
observedAt })
  }
  const route = input.route ?? {}
  const price = input.price ?? {}
  const source = price.source ?? "UNKNOWN"
  const eventReceived = price.websocketEventReceived === true
  const validSource = source === "INITIAL_SEED" || (source === "WEBSOCKET" && eventReceived)
  const ready = market.priceFresh === true &&
    isTimestamp(market.priceTimestamp) &&
    route.priceSubscriptionReady === true &&
    validSource
  const outcome = getMarketPriceReadinessOutcome({ routeRequired,
ready })
  return createMarketCheck({
    id: "market.price",
    ...outcome,
    expected: "A valid initial seed or accepted WebSocket price event within the existing market-data freshness window.",
    remediation: "Verify the configured market-data route and wait for a valid fresh WebSocket event or the existing initial-price seed.",
    observedAt,
    possibleCauses: ready ? [] : [
      "The exchange stream has not delivered a valid first price event.",
      "The configured symbol subscription may be invalid or interrupted.",
    ],
    details: {
      source,
      subscriptionAcknowledged: route.priceSubscriptionReady === true,
      websocketEventReceived: eventReceived,
      timestamp: isTimestamp(market.priceTimestamp) ? market.priceTimestamp : null,
      ageMs: ageMs({ observedAt,
timestamp: market.priceTimestamp }),
      freshnessThresholdMs: price.freshnessThresholdMs ?? null,
      fresh: market.priceFresh === true,
    },
  })
}


export function createMarketBookCheck({ market, input, routeRequired, bookRequired, runtime, observedAt } = {}) {
  if (!input.book && runtime.startupBoundary !== true) {
    return createMarketCheck({
      id: "market.book",
      status: "NOT_APPLICABLE",
      code: "MARKET_BOOK_EVENT_NOT_IN_OPERATOR_SNAPSHOT",
      message: "First-book-event provenance is not included in this operator snapshot; the engine's live book gate remains authoritative.",
      expected: "Startup verifies the first required order-book event before trading activation.",
      remediation: "Inspect startup diagnostics for the authoritative first-book event result.",
      observedAt,
      blocksTrading: false,
      sourceOfTruth: "Existing engine order-book freshness snapshot; first-event provenance is not included in this operator read",
    })
  }
  const route = input.route ?? {}
  const book = input.book ?? {}
  const ready = route.bookSubscriptionReady === true &&
    book.eventReceived === true &&
    market.bookFresh === true &&
    isTimestamp(market.bookTimestamp)
  let status = "BLOCKED"
  let code = "MARKET_BOOK_NOT_READY"
  let message = "The required order-book stream has no accepted fresh first event."
  if (!routeRequired || !bookRequired) {
    status = "NOT_APPLICABLE"
    code = "MARKET_BOOK_NOT_REQUIRED"
    message = "The configured market/order path does not require order-book data."
  } else if (ready) {
    status = "PASS"
    code = "MARKET_BOOK_READY"
    message = "A fresh accepted order-book event is available for this market."
  }
  return createMarketCheck({
    id: "market.book",
    status,
    code,
    message,
    expected: "A required order-book subscription and accepted first event within the existing 5-second market-data freshness window.",
    remediation: "Verify the book subscription and wait for a valid first book event; acknowledgement alone is not sufficient.",
    observedAt,
    possibleCauses: ready ? [] : [
      "The exchange stream has not delivered a valid first book event.",
      "The configured book subscription may be invalid or interrupted.",
    ],
    details: {
      required: bookRequired,
      subscriptionAcknowledged: route.bookSubscriptionReady === true,
      firstEventReceived: book.eventReceived === true,
      timestamp: isTimestamp(market.bookTimestamp) ? market.bookTimestamp : null,
      ageMs: ageMs({ observedAt,
timestamp: market.bookTimestamp }),
      freshnessThresholdMs: book.freshnessThresholdMs ?? null,
      fresh: market.bookFresh === true,
    },
  })
}


export function createMarketMetadataCheck({ market, observedAt } = {}) {
  const ready = market.marketMetadataReady === true
  let status = "BLOCKED"
  let code = "MARKET_METADATA_NOT_READY"
  let message = "Required exchange market metadata is unavailable."
  if (ready) {
    status = "PASS"
    code = "MARKET_METADATA_READY"
    message = "Authoritative exchange market metadata is available."
  }
  return createMarketCheck({
    id: "market.metadata",
    status,
    code,
    message,
    expected: "Authoritative exchange market metadata and the configured order-type filters are available.",
    remediation: "Refresh authoritative market metadata and validate required order types and trading filters.",
    observedAt,
    details: {
      ready,
      orderType: market.orderType ?? null,
    },
  })
}


export function createMarketEngineSafetyCheck({ market, engineBlockers, observedAt } = {}) {
  let status = "PASS"
  let code = "MARKET_ENGINE_SAFETY_CLEAR"
  let message = "No additional engine market blockers are active."
  if (engineBlockers.length > 0) {
    status = "BLOCKED"
    code = "MARKET_ENGINE_BLOCKERS_ACTIVE"
    message = "The existing engine reports market-local or global submission blockers."
  }
  return createMarketCheck({
    id: "market.engine-safety",
    status,
    code,
    message,
    expected: "No active engine strategy, ownership, pause, account or submission blockers for this market.",
    remediation: "Resolve the reported market's existing strategy, ownership, pause or submission blockers using the approved operator workflow.",
    observedAt,
    details: {
      symbol: market.symbol,
      blockers: engineBlockers,
    },
  })
}


function resolveMarketDataHealthState({ notApplicable, blocked, warning } = {}) {
  if (notApplicable) {
    return {
      status: "NOT_APPLICABLE",
      code: "MARKET_DATA_HEALTH_NOT_REQUIRED",
      message: "Market-data health is not required while trading is disabled or this route is suppressed.",
    }
  }
  if (blocked) {
    return {
      status: "BLOCKED",
      code: "MARKET_DATA_STREAMS_UNHEALTHY",
      message: "One or more required market-data streams failed their existing Harvester readiness checks.",
    }
  }
  if (warning) {
    return {
      status: "WARNING",
      code: "MARKET_DATA_STREAMS_DEGRADED",
      message: "Market-data streams are available with a non-blocking readiness warning.",
    }
  }
  return {
    status: "PASS",
    code: "MARKET_DATA_STREAMS_HEALTHY",
    message: "The configured market-data route and all required price, book and volatility inputs are healthy.",
  }
}


export function createMarketDataHealthCheck({ checks, routeRequired, runtime, observedAt } = {}) {
  const streamChecks = checks.filter((check) =>
    ["market.route", "market.price", "market.book", "market.volatility"].includes(check.id))
  const streams = Object.fromEntries(streamChecks.map((check) => [check.id, {
    status: check.status,
    code: check.code,
  }]))
  const healthState = resolveMarketDataHealthState({
    notApplicable: runtime.tradingEnabled !== true || !routeRequired,
    blocked: streamChecks.some((check) => check.status === "BLOCKED"),
    warning: streamChecks.some((check) => check.status === "WARNING"),
  })
  return createMarketCheck({
    id: "market.data-health",
    ...healthState,
    expected: "The existing Harvester route, accepted price, required book and enabled volatility checks all pass.",
    remediation: "Inspect the individual route, price, book and volatility checks; this summary does not create a separate broker contract or trading gate.",
    observedAt,
    blocksTrading: false,
    details: {
      streams: {
        route: streams["market.route"] ?? {
          status: "UNKNOWN",
          code: "MARKET_ROUTE_EVIDENCE_MISSING",
        },
        price: streams["market.price"] ?? {
          status: "UNKNOWN",
          code: "MARKET_PRICE_EVIDENCE_MISSING",
        },
        book: streams["market.book"] ?? {
          status: "NOT_APPLICABLE",
          code: "MARKET_BOOK_EVIDENCE_NOT_REQUIRED",
        },
        volatility: streams["market.volatility"] ?? {
          status: "NOT_APPLICABLE",
          code: "MARKET_VOLATILITY_EVIDENCE_NOT_REQUIRED",
        },
      },
      tradingEnabled: runtime.tradingEnabled === true,
      routeRequired,
      requiredStreamCount: streamChecks.filter((check) => check.status !== "NOT_APPLICABLE").length,
      blockedStreamCount: streamChecks.filter((check) => check.status === "BLOCKED").length,
      warningStreamCount: streamChecks.filter((check) => check.status === "WARNING").length,
    },
  })
}
