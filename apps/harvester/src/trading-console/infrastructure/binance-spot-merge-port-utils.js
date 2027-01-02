import { TradingConsoleMergeError } from "../domain/calculate-merged-limit-order.js"

export function resultFailure({ code, message, cause }) {
  return {
    ok: false,
    errors: [
      new TradingConsoleMergeError({
        code,
        message,
        cause,
      }),
    ],
  }
}

export function resultData({ result, operation }) {
  if (result?.ok === true) {
    return result
  }
  return resultFailure({
    code: result?.errors?.[0]?.code ?? "BINANCE_SPOT_MERGE_PROVIDER_READ_FAILED",
    message: result?.errors?.[0]?.message ?? ["Binance ", operation, " failed."].join(""),
    cause: result?.errors?.[0],
  })
}

export function withAccountScope({ order, identity }) {
  return {
    ...order,
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
  }
}

export function isZeroDecimal(value) {
  if (value === undefined || value === null || value === "") {
    return true
  }
  if (typeof value !== "string" || !/^[0-9]+(?:[.][0-9]+)?$/.test(value)) {
    return false
  }
  return BigInt(value.replace(".", "")) === 0n
}

function marketRulesFailure({ code, message }) {
  return resultFailure({
    code,
    message,
  })
}

function validateMarketRules({ result, symbol }) {
  if (result?.ok !== true || !result.data || result.data.symbol !== symbol) {
    return marketRulesFailure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE",
      message: ["Binance market rules for ", symbol, " could not be verified."].join(""),
    })
  }
  const rules = result.data
  const knownConstraintTypes = new Set([
    "DYNAMIC_PRICE_BAND",
    "BASE_ASSET_POSITION_LIMIT",
    "OPEN_ORDER_COUNT_PER_MARKET",
    "OPEN_ORDER_COUNT_EXCHANGE_WIDE",
    "ASSET_ORDER_LIMIT",
  ])
  const unknownConstraints = (rules.unvalidatedConstraints ?? []).filter(constraint =>
    constraint?.type === "UNMODELED_EXCHANGE_CONSTRAINT"
      || !knownConstraintTypes.has(constraint?.type))
  if (unknownConstraints.length > 0) {
    return marketRulesFailure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE",
      message: ["Binance reports unmodeled trading constraints for ", symbol, "; merging is disabled."].join(""),
    })
  }
  if (!Array.isArray(rules.supportedOrderTypes) || !rules.supportedOrderTypes.includes("LIMIT")) {
    return marketRulesFailure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE",
      message: ["Binance does not confirm LIMIT support for ", symbol, "; merging is disabled."].join(""),
    })
  }
  return {
    ok: true,
    data: rules,
  }
}

function validatePriceBounds({ boundsResult, symbol, side }) {
  if (boundsResult?.ok !== true || !boundsResult.data
    || !["SUPPORTED", "NOT_APPLICABLE"].includes(boundsResult.data.status)) {
    return marketRulesFailure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE",
      message: ["Current Binance dynamic price bounds for ", symbol, " could not be verified."].join(""),
    })
  }
  if (boundsResult.data.symbol !== symbol || boundsResult.data.side !== side) {
    return marketRulesFailure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE",
      message: ["Binance dynamic price bounds do not match the requested ", symbol, " ", side, " side."].join(""),
    })
  }
  if (boundsResult.data.status === "SUPPORTED"
    && (typeof boundsResult.data.minPrice !== "string" || typeof boundsResult.data.maxPrice !== "string")) {
    return marketRulesFailure({
      code: "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE",
      message: ["Binance dynamic price bounds for ", symbol, " are incomplete."].join(""),
    })
  }
  return {
    ok: true,
    data: boundsResult.data,
  }
}

function buildMarketRules({ rules, bounds, symbol }) {
  const staticMinPrice = isZeroDecimal(rules.minPrice) ? undefined : rules.minPrice
  const staticMaxPrice = isZeroDecimal(rules.maxPrice) ? undefined : rules.maxPrice
  let priceBounds = {}
  if (bounds.status === "SUPPORTED") {
    priceBounds = {
      minPrice: bounds.minPrice,
      maxPrice: bounds.maxPrice,
    }
  } else {
    priceBounds = {
      ...(staticMinPrice === undefined ? {} : { minPrice: staticMinPrice }),
      ...(staticMaxPrice === undefined ? {} : { maxPrice: staticMaxPrice }),
    }
  }
  return {
    ok: true,
    data: {
      symbol,
      tickSize: rules.tickSize,
      stepSize: rules.stepSize,
      ...priceBounds,
      ...(isZeroDecimal(rules.minQuantity) ? {} : { minQuantity: rules.minQuantity }),
      ...(isZeroDecimal(rules.maxQuantity) ? {} : { maxQuantity: rules.maxQuantity }),
      ...(isZeroDecimal(rules.minNotional) ? {} : { minNotional: rules.minNotional }),
      ...(isZeroDecimal(rules.maxNotional) ? {} : { maxNotional: rules.maxNotional }),
    },
  }
}

export function mapMarketRules({ result, boundsResult, symbol, side }) {
  const validatedRules = validateMarketRules({
    result,
    symbol,
  })
  if (validatedRules.ok !== true) {
    return validatedRules
  }
  const validatedBounds = validatePriceBounds({
    boundsResult,
    symbol,
  })
  if (validatedBounds.ok !== true) {
    return validatedBounds
  }
  return buildMarketRules({
    rules: validatedRules.data,
    bounds: validatedBounds.data,
    symbol,
  })
}

export function logPortStage({ logger, identity, stage, status, details = {} }) {
  try {
    const record = {
      component: "trading-console-merge",
      operation: "binance-spot-merge-port",
      stage,
      status,
      providerType: identity.providerType,
      providerInstanceId: identity.providerInstanceId,
      accountId: identity.accountId,
      environment: identity.environment,
      ...details,
    }
    if (status === "failed" || status === "unknown" || status === "blocked") {
      logger?.warn?.(record)
    } else {
      logger?.debug?.(record)
    }
  } catch {
    // Diagnostics must never interrupt the provider workflow.
  }
}
