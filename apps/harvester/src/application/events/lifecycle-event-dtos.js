import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { addDecimal, assertDecimalString, assertObjectInput, compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"

const STRATEGY_MODES = Object.freeze(["read-only", "conservative", "aggressive"])
const TRADING_MODES = Object.freeze(["testnet", "live"])
const OUTCOMES = Object.freeze(["success", "failed"])
const SECRET_ASSIGNMENT = /\b(api[\s_-]?key|api[\s_-]?secret|client[\s_-]?secret|access[\s_-]?token|secret|token|password|authorization|signature)\b(\s*[:=]\s*|\s+is\s+|\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi
const URL_CREDENTIALS = /(https?:\/\/)[^/@\s:]+:[^/@\s]+@/gi
const DECISION_SECRET_ASSIGNMENT = /\b(api[\s_-]?key|api[\s_-]?secret|client[\s_-]?secret|access[\s_-]?token|secret|token|password|signature|cookie|credential|bearer)\b(\s*[:=]\s*|\s+is\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi
const DECISION_AUTHORIZATION_ASSIGNMENT = /\bauthorization\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi

const isSafeInteger = (value) => Number.isSafeInteger(value) && !Object.is(value, -0)
const isNonNegativeSafeInteger = (value) => isSafeInteger(value) && value >= 0

const requireSafeInteger = ({ value, field }) => {
  if (!isSafeInteger(value)) {throw new TypeError(`${field} must be a safe integer other than negative zero`)}
  return value
}

const requireNonNegativeSafeInteger = ({ value, field }) => {
  if (!isNonNegativeSafeInteger(value)) {
    throw new TypeError(`${field} must be a non-negative safe integer other than negative zero`)
  }
  return value
}

const requireString = ({ value, field }) => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${field} must be a non-empty string`)
  }
  return value.trim()
}

const requireDecisionExplanation = ({ value, field }) => {
  const explanation = requireString({
    value,
    field,
  })
  return explanation
    .replace(/[\r\n]+/g, " ")
    .replace(DECISION_SECRET_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(DECISION_AUTHORIZATION_ASSIGNMENT, "$1[REDACTED]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@")
    .slice(0, 512)
}

const requireReasonCode = ({ value, field }) => {
  const code = requireString({
    value,
    field,
  })
  if (!/^[A-Z0-9_]{1,80}$/.test(code)) {
    throw new TypeError(`${field} must be a stable uppercase reason code`)
  }
  return code
}

const requireBoolean = ({ value, field }) => {
  if (typeof value !== "boolean") {
    throw new TypeError(`${field} must be a boolean`)
  }
  return value
}

const requireStrategyMode = ({ value }) => {
  if (!STRATEGY_MODES.includes(value)) {
    throw new TypeError("strategyMode must be read-only, conservative, or aggressive")
  }
  return value
}

const requireTradingMode = ({ value }) => {
  if (!TRADING_MODES.includes(value)) {
    throw new TypeError("tradingMode must be testnet or live")
  }
  return value
}

const requireConfigurationFingerprint = ({ value }) => {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new TypeError("configurationFingerprint must be a lowercase SHA-256 hex digest")
  }
  return value
}

const requireProviderIdentifier = ({ value, field }) => {
  const identifier = requireString({
    value,
    field,
  })
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(identifier)) {
    throw new TypeError(`${field} must be a stable provider identifier token`)
  }
  return identifier
}

const mapProviderProvenance = ({ value, field = "provider" } = {}) => {
  const fields = ["providerInstanceId", "providerType", "accountId"]
  if (fields.every((name) => value?.[name] === undefined)) {
    return {}
  }
  return {
    providerInstanceId: requireProviderIdentifier({
      value: value.providerInstanceId,
      field: `${field}.providerInstanceId`,
    }),
    providerType: requireProviderIdentifier({
      value: value.providerType,
      field: `${field}.providerType`,
    }),
    accountId: requireProviderIdentifier({
      value: value.accountId,
      field: `${field}.accountId`,
    }),
  }
}

const mapArrayWithIndex = ({ values, mapper }) =>
  values.map((...args) => mapper({
    value: args[0],
    index: args[1],
  }))

const requireMarkets = ({ value }) => {
  if (!Array.isArray(value)) {
    throw new TypeError("enabledMarkets must be an array")
  }
  const markets = mapArrayWithIndex({
    values: value,
    mapper: ({ value: symbol, index }) => requireString({
      value: symbol,
      field: `enabledMarkets[${index}]`,
    }),
  })
  if (new Set(markets).size !== markets.length) {
    throw new TypeError("enabledMarkets must not contain duplicates")
  }
  return markets
}

const safeError = ({ error }) => {
  if (!(error instanceof Error)) {
    throw new TypeError("error must be an Error")
  }
  const name = typeof error.name === "string" && error.name.trim()
    ? error.name.trim().slice(0, 80)
    : "Error"
  const rawMessage = typeof error.message === "string" ? error.message : "Unknown error"
  const message = rawMessage
    .replace(SECRET_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@")
    .slice(0, 240)
  const code = typeof error.code === "string" || isSafeInteger(error.code)
    ? { code: typeof error.code === "string" ? error.code.slice(0, 80) : error.code }
    : {}
  return { name,
    message,
    ...code }
}

const mapData = ({ input, operation, mapper }) => {
  try {
    assertObjectInput({
      input,
      operation,
    })
    return toResult({ data: mapper(input) })
  } catch (error) {
    return toResult({ error })
  }
}

const BUILD_METADATA_SOURCES = Object.freeze(["git", "environment", "unavailable"])
const WORKING_TREE_STATES = Object.freeze(["clean", "dirty", "unknown"])

const requireNullableBuildText = ({ value, field, maxLength }) => {
  if (value === null) {return null}
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${field} must be a non-empty string or null`)
  }
  return value.trim()
    .replace(/[\r\n]+/g, " ")
    .replace(SECRET_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@")
    .slice(0, maxLength)
}

const requireBuildSource = ({ value }) => {
  assertObjectInput({ input: value,
    operation: "Harvester process-start source mapping" })
  const branch = requireNullableBuildText({ value: value.branch,
    field: "source.branch",
    maxLength: 160 })
  const commit = requireNullableBuildText({ value: value.commit,
    field: "source.commit",
    maxLength: 64 })
  if (commit !== null && !/^[a-f0-9]{40,64}$/i.test(commit)) {
    throw new TypeError("source.commit must be a 40–64 character hexadecimal SHA or null")
  }
  const commitMessage = requireNullableBuildText({ value: value.commitMessage,
    field: "source.commitMessage",
    maxLength: 240 })
  const commitDate = requireNullableBuildText({ value: value.commitDate,
    field: "source.commitDate",
    maxLength: 64 })
  if (commitDate !== null && Number.isNaN(Date.parse(commitDate))) {
    throw new TypeError("source.commitDate must be a valid timestamp or null")
  }
  if (!WORKING_TREE_STATES.includes(value.workingTree)) {
    throw new TypeError("source.workingTree must be clean, dirty, or unknown")
  }
  if (!BUILD_METADATA_SOURCES.includes(value.metadataSource)) {
    throw new TypeError("source.metadataSource must be git, environment, or unavailable")
  }
  return {
    branch,
    commit: commit?.toLowerCase() ?? null,
    shortCommit: commit?.slice(0, 8).toLowerCase() ?? null,
    commitMessage,
    commitDate: commitDate === null ? null : new Date(commitDate).toISOString(),
    workingTree: value.workingTree,
    metadataSource: value.metadataSource,
  }
}

/**
 * Map process-start facts to a small sanitized allowlisted DTO.
 * Extra input properties (including credentials and account data) are ignored.
 */
export const mapHarvesterProcessStartedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester process-start event mapping",
    mapper: ({
      application,
      version,
      runtimeSessionId,
      processId,
      startedAt,
      source,
    }) => {
      const normalizedStartedAt = requireString({ value: startedAt,
        field: "startedAt" })
      const startedAtDate = new Date(normalizedStartedAt)
      if (Number.isNaN(startedAtDate.getTime()) || startedAtDate.toISOString() !== normalizedStartedAt) {
        throw new TypeError("startedAt must be a canonical UTC ISO timestamp")
      }
      if (!Number.isSafeInteger(processId) || processId <= 0) {
        throw new TypeError("processId must be a positive safe integer")
      }
      return {
        application: requireString({ value: application,
          field: "application" }).slice(0, 80),
        version: requireString({ value: version,
          field: "version" }).slice(0, 80),
        runtimeSessionId: requireString({ value: runtimeSessionId,
          field: "runtimeSessionId" }).slice(0, 128),
        processId,
        startedAt: new Date(normalizedStartedAt).toISOString(),
        source: requireBuildSource({ value: source }),
      }
    },
  })

/** Map successful runtime startup facts to a small allowlisted DTO. */
export const mapHarvesterStartedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester started event mapping",
    mapper: ({
      broker,
      strategyMode,
      enabledMarkets,
      tradingEnabled,
    }) => ({
      broker: requireString({ value: broker,
        field: "broker" }),
      strategyMode: requireStrategyMode({ value: strategyMode }),
      enabledMarkets: requireMarkets({ value: enabledMarkets }),
      tradingEnabled: requireBoolean({ value: tradingEnabled,
        field: "tradingEnabled" }),
    }),
  })

/** Map a startup failure without exposing stack traces, causes, or raw Error objects. */
export const mapHarvesterStartupFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester startup-failed event mapping",
    mapper: ({ stage, error }) => ({
      stage: requireString({ value: stage,
        field: "stage" }),
      error: safeError({ error }),
    }),
  })

/** Map a completed shutdown attempt. */
export const mapHarvesterStoppedData = (input = {}) =>
  mapData({
    input,
    operation: "Harvester stopped event mapping",
    mapper: ({ reason, outcome, error }) => {
      if (!OUTCOMES.includes(outcome)) {
        throw new TypeError("outcome must be success or failed")
      }
      return {
        reason: requireString({ value: reason,
          field: "reason" }),
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })

/** Map only non-secret effective configuration facts, never the full config. */
export const mapConfigValidatedData = (input = {}) =>
  mapData({
    input,
    operation: "Configuration-validated event mapping",
    mapper: ({
      enabledMarkets,
      strategyMode,
      tradingMode,
      configurationFingerprint,
      tradingEnabled,
    }) => ({
      enabledMarkets: requireMarkets({ value: enabledMarkets }),
      strategyMode: requireStrategyMode({ value: strategyMode }),
      tradingMode: requireTradingMode({ value: tradingMode }),
      configurationFingerprint: requireConfigurationFingerprint({ value: configurationFingerprint }),
      tradingEnabled: requireBoolean({ value: tradingEnabled,
        field: "tradingEnabled" }),
    }),
  })

export const mapBrokerConnectedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-connected event mapping",
    mapper: ({ broker }) => ({
      broker: requireString({ value: broker,
        field: "broker" }),
    }),
  })

export const mapBrokerConnectionFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-connection-failed event mapping",
    mapper: ({ broker, error }) => ({
      broker: requireString({ value: broker,
        field: "broker" }),
      error: safeError({ error }),
    }),
  })

export const mapBrokerDisconnectedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-disconnected event mapping",
    mapper: ({ broker, outcome, error }) => {
      if (!OUTCOMES.includes(outcome)) {
        throw new TypeError("outcome must be success or failed")
      }
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })

const STREAM_KINDS = Object.freeze(["user-data", "market-price"])

const requireStream = ({ value }) => {
  if (!STREAM_KINDS.includes(value)) {
    throw new TypeError("stream must be user-data or market-price")
  }
  return value
}

const optionalMarket = ({ value, stream }) => {
  if (stream === "market-price") {
    return requireString({ value,
      field: "market" })
  }
  if (value !== undefined) {
    throw new TypeError("market is only valid for market-price streams")
  }
  return undefined
}

export const mapBrokerSubscriptionEstablishedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-subscription-established event mapping",
    mapper: ({ broker, stream, market }) => {
      const normalizedStream = requireStream({ value: stream })
      const normalizedMarket = optionalMarket({ value: market,
        stream: normalizedStream })
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        stream: normalizedStream,
        ...(normalizedMarket === undefined ? {} : { market: normalizedMarket }),
      }
    },
  })

export const mapBrokerSubscriptionFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-subscription-failed event mapping",
    mapper: ({ broker, stream, market, error }) => {
      const normalizedStream = requireStream({ value: stream })
      const normalizedMarket = optionalMarket({ value: market,
        stream: normalizedStream })
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        stream: normalizedStream,
        ...(normalizedMarket === undefined ? {} : { market: normalizedMarket }),
        error: safeError({ error }),
      }
    },
  })

export const mapBrokerStatusChangedData = (input = {}) =>
  mapData({
    input,
    operation: "Broker-status-changed event mapping",
    mapper: ({
      broker,
      stream,
      status,
      recoveryRequired,
      attempt,
      code,
      error,
    }) => {
      const normalizedStream = requireStream({ value: stream })
      if (typeof recoveryRequired !== "boolean") {
        throw new TypeError("recoveryRequired must be a boolean")
      }
      if (attempt !== undefined) {requireNonNegativeSafeInteger({ value: attempt,
        field: "attempt" })}
      if (code !== undefined && code !== null) {requireSafeInteger({ value: code,
        field: "code" })}
      return {
        broker: requireString({ value: broker,
          field: "broker" }),
        stream: normalizedStream,
        status: requireString({ value: status,
          field: "status" }),
        recoveryRequired,
        ...(attempt === undefined ? {} : { attempt }),
        ...(code === undefined || code === null ? {} : { code }),
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })


const requireDecimalString = ({ value, field }) => {
  if (typeof value !== "string") {throw new TypeError(`${field} must be a decimal string`)}
  assertDecimalString({ value,
    field })
  return value
}

const requireOrderFacts = ({ order }) => {
  if (!order || typeof order !== "object" || !order.market?.symbol) {
    throw new TypeError("order must contain canonical market facts")
  }
  return {
    clientOrderId: requireString({ value: order.clientOrderId,
      field: "clientOrderId" }),
    ...mapProviderProvenance({
          value: order,
          field: "order",
        }),
    symbol: requireString({ value: order.market.symbol,
      field: "symbol" }),
    side: order.side === "BUY" || order.side === "SELL"
      ? order.side
      : (() => { throw new TypeError("order.side must be BUY or SELL") })(),
    type: requireString({ value: order.type,
      field: "type" }),
    price: requireDecimalString({ value: order.limitPrice?.amount,
      field: "price" }),
    quantity: requireDecimalString({ value: order.originalQuantity?.amount,
      field: "quantity" }),
  }
}

const STRATEGY_DECIMAL_INPUT_FIELDS = Object.freeze([
  "lastBuyPrice",
  "activeBaseQuantity",
  "activeBaseBalance",
  "freeQuoteBalance",
  "freeBaseBalance",
  "quoteCashFlow",
  "committedQuote",
  "committedQuoteBalance",
  "committedBase",
  "committedBaseBalance",
  "outstandingRecoveryAmount",
  "investmentLimit",
  "orderQuantity",
  "keepQuantity",
  "priceStepPercent",
  "makerPercent",
  "takerPercent",
  "minProfit",
])

function mapStrategyDecimalInputs({ inputs }) {
  const mapped = {}
  for (const field of STRATEGY_DECIMAL_INPUT_FIELDS) {
    const value = inputs[field]
    if (value === undefined) {
      continue
    }
    if (field === "lastBuyPrice" && value === null) {
      mapped[field] = null
      continue
    }
    if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) {
      continue
    }
    const decimal = typeof value === "number" ? String(value) : value
    if (typeof decimal !== "string") {
      continue
    }
    try {
      assertDecimalString({
        value: decimal,
        field: `inputs.${field}`,
      })
      mapped[field] = decimal
    } catch {
      // Preserve valid decision inputs without letting malformed optional diagnostics hide the decision.
    }
  }
  return mapped
}

function mapStrategyCountInputs({ inputs }) {
  const mapped = {}
  for (const field of ["activeOrderCount", "activeBuyCount", "activeSellCount"]) {
    const value = inputs[field]
    if (isNonNegativeSafeInteger(value)) {
      mapped[field] = value
    }
  }
  return mapped
}

const mapStrategyDecisionInputs = (inputs) => {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) {
    throw new TypeError("inputs must be an object")
  }
  return {
    ...mapStrategyDecimalInputs({ inputs }),
    ...mapStrategyCountInputs({ inputs }),
  }
}

/** Map a strategy decision; no-action recovery decisions require explicit evidence. */
function mapOptionalRecoveryDecimal({ value, field } = {}) {
  if (value === undefined) {
    return undefined
  }
  return requireDecimalString({
    value,
    field,
  })
}

function mapRecoveryInventoryDispositionDecimals({ value } = {}) {
  const decimalFields = [
    ["quantity", "recoveryEvidence.inventoryDisposition.quantity"],
    ["minimumQuantity", "recoveryEvidence.inventoryDisposition.minimumQuantity"],
    ["minimumNotional", "recoveryEvidence.inventoryDisposition.minimumNotional"],
    ["quantityStepSize", "recoveryEvidence.inventoryDisposition.quantityStepSize"],
    ["maximumQuantity", "recoveryEvidence.inventoryDisposition.maximumQuantity"],
    ["maximumNotional", "recoveryEvidence.inventoryDisposition.maximumNotional"],
    ["evaluatedQuantity", "recoveryEvidence.inventoryDisposition.evaluatedQuantity"],
    ["evaluatedNotional", "recoveryEvidence.inventoryDisposition.evaluatedNotional"],
    ["evaluatedPrice", "recoveryEvidence.inventoryDisposition.evaluatedPrice"],
    ["requiredPrice", "recoveryEvidence.inventoryDisposition.requiredPrice"],
    ["maximumPrice", "recoveryEvidence.inventoryDisposition.maximumPrice"],
  ]
  const mapped = {}
  for (const [key, field] of decimalFields) {
    const decimal = mapOptionalRecoveryDecimal({
      value: value[key],
      field,
    })
    if (decimal !== undefined) {
      mapped[key] = decimal
    }
  }
  return mapped
}

function mapRecoveryInventoryDisposition({ value } = {}) {
  if (value === undefined || value === null) {
    return null
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.inventoryDisposition must be an object or null")
  }
  const allowedFields = new Set([
    "status",
    "reason",
    "quantity",
    "minimumQuantity",
    "minimumNotional",
    "quantityStepSize",
    "maximumQuantity",
    "maximumNotional",
    "evaluatedQuantity",
    "evaluatedNotional",
    "evaluatedPrice",
    "requiredPrice",
    "maximumPrice",
  ])
  if (Object.keys(value).some((key) => !allowedFields.has(key))) {
    throw new TypeError("recoveryEvidence.inventoryDisposition contains unsupported fields")
  }
  const mapped = {
    status: requireString({
      value: value.status,
      field: "recoveryEvidence.inventoryDisposition.status",
    }),
  }
  if (value.reason !== undefined) {
    mapped.reason = requireString({
      value: value.reason,
      field: "recoveryEvidence.inventoryDisposition.reason",
    })
  }
  return {
    ...mapped,
    ...mapRecoveryInventoryDispositionDecimals({ value }),
  }
}

function mapRecoveryFilterConstraint({ value } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.filterSnapshot.constraints entries must be objects")
  }
  return {
    type: requireString({
      value: value.type,
      field: "recoveryEvidence.filterSnapshot.constraints.type",
    }),
    status: requireString({
      value: value.status,
      field: "recoveryEvidence.filterSnapshot.constraints.status",
    }),
    value: value.value === null
      ? null
      : requireDecimalString({
        value: value.value,
        field: "recoveryEvidence.filterSnapshot.constraints.value",
      }),
    assetCode: value.assetCode === null
      ? null
      : requireString({
        value: value.assetCode,
        field: "recoveryEvidence.filterSnapshot.constraints.assetCode",
      }),
  }
}

function mapRecoveryFilterSnapshot({ value } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.filterSnapshot must be an object")
  }
  if (!Array.isArray(value.constraints) || typeof value.available !== "boolean") {
    throw new TypeError("recoveryEvidence.filterSnapshot must include constraints and availability")
  }
  return {
    capturedAt: mapOptionalEvidenceTimestamp({
      value: value.capturedAt,
      field: "recoveryEvidence.filterSnapshot.capturedAt",
    }),
    version: mapOptionalEvidenceVersion({
      value: value.version,
      field: "recoveryEvidence.filterSnapshot.version",
    }),
    evaluationTimestamp: mapOptionalEvidenceTimestamp({
      value: value.evaluationTimestamp,
      field: "recoveryEvidence.filterSnapshot.evaluationTimestamp",
    }),
    captureSource: requireString({
      value: value.captureSource,
      field: "recoveryEvidence.filterSnapshot.captureSource",
    }),
    available: value.available,
    constraints: mapArrayWithIndex({
      values: value.constraints,
      mapper: ({ value: constraint }) => mapRecoveryFilterConstraint({
        value: constraint,
      }),
    }),
  }
}

function mapRecoveryPlannedSell({ value } = {}) {
  if (value === undefined || value === null) {
    return null
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.plannedSell must be an object or null")
  }
  if (value.side !== "SELL") {
    throw new TypeError("recoveryEvidence.plannedSell.side must be SELL")
  }
  return {
    side: "SELL",
    type: requireString({
      value: value.type,
      field: "recoveryEvidence.plannedSell.type",
    }),
    price: requireDecimalString({
      value: value.price,
      field: "recoveryEvidence.plannedSell.price",
    }),
    quantity: requireDecimalString({
      value: value.quantity,
      field: "recoveryEvidence.plannedSell.quantity",
    }),
    notional: requireDecimalString({
      value: value.notional,
      field: "recoveryEvidence.plannedSell.notional",
    }),
    reasonCode: requireReasonCode({
      value: value.reasonCode,
      field: "recoveryEvidence.plannedSell.reasonCode",
    }),
    reason: requireDecisionExplanation({
      value: value.reason,
      field: "recoveryEvidence.plannedSell.reason",
    }),
  }
}

function mapStrategyRecoveryEvidenceQuantities({ value } = {}) {
  return {
    activeQuantity: requireDecimalString({
      value: value.activeQuantity,
      field: "recoveryEvidence.activeQuantity",
    }),
    keepQuantity: requireDecimalString({
      value: value.keepQuantity,
      field: "recoveryEvidence.keepQuantity",
    }),
    residualQuantity: requireDecimalString({
      value: value.residualQuantity,
      field: "recoveryEvidence.residualQuantity",
    }),
    candidateQuantity: requireDecimalString({
      value: value.candidateQuantity,
      field: "recoveryEvidence.candidateQuantity",
    }),
    sellableQuantity: requireDecimalString({
      value: value.sellableQuantity,
      field: "recoveryEvidence.sellableQuantity",
    }),
    evaluatedPrice: requireDecimalString({
      value: value.evaluatedPrice,
      field: "recoveryEvidence.evaluatedPrice",
    }),
    residualNotional: requireDecimalString({
      value: value.residualNotional,
      field: "recoveryEvidence.residualNotional",
    }),
    candidateNotional: requireDecimalString({
      value: value.candidateNotional,
      field: "recoveryEvidence.candidateNotional",
    }),
    sellableNotional: requireDecimalString({
      value: value.sellableNotional,
      field: "recoveryEvidence.sellableNotional",
    }),
  }
}

function mapStrategyRecoveryEvidence({ value } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence must be an object")
  }
  const inventoryDisposition = mapRecoveryInventoryDisposition({
    value: value.inventoryDisposition,
  })
  const plannedSell = mapRecoveryPlannedSell({
    value: value.plannedSell,
  })
  return {
    status: requireString({
      value: value.status,
      field: "recoveryEvidence.status",
    }),
    reasonCode: requireReasonCode({
      value: value.reasonCode,
      field: "recoveryEvidence.reasonCode",
    }),
    reason: requireDecisionExplanation({
      value: value.reason,
      field: "recoveryEvidence.reason",
    }),
    ...(value.explanation === undefined ? {} : {
      explanation: requireDecisionExplanation({
        value: value.explanation,
        field: "recoveryEvidence.explanation",
      }),
    }),
    ...mapStrategyRecoveryEvidenceQuantities({ value }),
    filterSnapshot: mapRecoveryFilterSnapshot({
      value: value.filterSnapshot,
    }),
    ...(inventoryDisposition === null ? {} : { inventoryDisposition }),
    ...(plannedSell === null ? {} : { plannedSell }),
  }
}

function resolveStrategyDecisionActionSide({ action, index } = {}) {
  if (action?.side === "BUY" || action?.side === "SELL") {
    return action.side
  }
  throw new TypeError(`actions[${index}].side must be BUY or SELL`)
}

function mapStrategyDecisionActionReason({ action, index } = {}) {
  const reasonFields = {}
  if (action?.reason !== undefined) {
    reasonFields.reason = requireReasonCode({
      value: action.reason,
      field: `actions[${index}].reason`,
    })
  }
  if (action?.reasonCode !== undefined) {
    reasonFields.reasonCode = requireReasonCode({
      value: action.reasonCode,
      field: `actions[${index}].reasonCode`,
    })
  }
  if (action?.explanation !== undefined) {
    reasonFields.explanation = requireDecisionExplanation({
      value: action.explanation,
      field: `actions[${index}].explanation`,
    })
  }
  return reasonFields
}

function mapStrategyDecisionAction({ value: action, index } = {}) {
  return {
    side: resolveStrategyDecisionActionSide({
      action,
      index,
    }),
    type: requireString({
      value: action?.type,
      field: `actions[${index}].type`,
    }),
    price: requireDecimalString({
      value: action?.price,
      field: `actions[${index}].price`,
    }),
    quantity: requireDecimalString({
      value: action?.quantity,
      field: `actions[${index}].quantity`,
    }),
    ...mapStrategyDecisionActionReason({
      action,
      index,
    }),
  }
}

function mapStrategyDecisionReasonFields({ reason, reasonCode, explanation } = {}) {
  const fields = {}
  if (typeof reason === "string" && reason.trim()) {
    fields.reason = requireDecisionExplanation({
      value: reason,
      field: "reason",
    }).slice(0, 160)
  }
  if (typeof reasonCode === "string" && reasonCode.trim()) {
    fields.reasonCode = requireReasonCode({
      value: reasonCode,
      field: "reasonCode",
    })
  }
  if (explanation !== undefined) {
    fields.explanation = requireDecisionExplanation({
      value: explanation,
      field: "explanation",
    })
  }
  return fields
}

function assertStrategyDecisionShape({ strategy, actions, recoveryEvidence } = {}) {
  if (strategy !== "CONSERVATIVE") {
    throw new TypeError("strategy must be CONSERVATIVE")
  }
  if (!Array.isArray(actions) || (actions.length === 0 && recoveryEvidence === undefined)) {
    throw new TypeError("strategy decision must contain actions or recovery evidence")
  }
}

function mapStrategyDecisionPayload({
  strategy,
  symbol,
  referencePrice,
  reason,
  reasonCode,
  explanation,
  inputs,
  actions,
  recoveryEvidence,
} = {}) {
  assertStrategyDecisionShape({
    strategy,
    actions,
    recoveryEvidence,
  })
  return {
    strategy,
    symbol: requireString({
      value: symbol,
      field: "symbol",
    }),
    referencePrice: requireDecimalString({
      value: referencePrice,
      field: "referencePrice",
    }),
    ...mapStrategyDecisionReasonFields({
      reason,
      reasonCode,
      explanation,
    }),
    ...(inputs === undefined ? {} : { inputs: mapStrategyDecisionInputs(inputs) }),
    ...(recoveryEvidence === undefined ? {} : {
      recoveryEvidence: mapStrategyRecoveryEvidence({ value: recoveryEvidence }),
    }),
    actions: mapArrayWithIndex({
      values: actions,
      mapper: mapStrategyDecisionAction,
    }),
  }
}

export const mapStrategyDecisionData = (input = {}) =>
  mapData({
    input,
    operation: "Strategy-decision event mapping",
    mapper: mapStrategyDecisionPayload,
  })

/** Map the local pending order immediately before broker submission. */
export const mapOrderSubmissionRequestedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submission-requested event mapping",
    mapper: ({ order, ownership }) => ({
      ...requireOrderFacts({ order }),
      status: requireString({
        value: order.status,
        field: "order.status",
      }),
      ...(ownership === undefined
        ? {}
        : { ownership: mapOrderHistoryOwnership({ ownership }) }),
    }),
  })

/** Map only a broker-acknowledged canonical order. */
export const mapOrderSubmittedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submitted event mapping",
    mapper: ({ order, ownership }) => order instanceof CanonicalOrder
      ? requireOrderHistoryFacts({
          order,
          ownership,
        })
      : ({
        ...requireOrderFacts({ order }),
        brokerOrderId: requireString({
          value: order.brokerOrderId,
          field: "brokerOrderId",
        }),
        status: requireString({
          value: order.status,
          field: "order.status",
        }),
      }),
  })

/** Map a rejected or unknown submission without retaining raw errors or SDK data. */
export const mapOrderSubmissionFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submission-failed event mapping",
    mapper: ({ order, ownership, outcome, error, reasonCode, explanation }) => {
      if (!["REJECTED", "REJECTED_OR_UNKNOWN", "UNKNOWN"].includes(outcome)) {
        throw new TypeError("outcome must be REJECTED, REJECTED_OR_UNKNOWN, or UNKNOWN")
      }
      const mapped = {
        clientOrderId: requireString({ value: order?.clientOrderId,
          field: "clientOrderId" }),
        ...mapProviderProvenance({
          value: order,
          field: "order",
        }),
        ...(ownership === undefined
          ? {}
          : { ownership: mapOrderHistoryOwnership({ ownership }) }),
        symbol: requireString({ value: order?.market?.symbol,
          field: "symbol" }),
        side: order?.side === "BUY" || order?.side === "SELL"
          ? order.side
          : (() => { throw new TypeError("order.side must be BUY or SELL") })(),
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
      if (reasonCode !== undefined) {
        const boundedReasonCode = requireString({
          value: reasonCode,
          field: "reasonCode",
        })
        if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(boundedReasonCode)) {
          throw new TypeError("reasonCode must be a bounded uppercase failure code")
        }
        mapped.reasonCode = boundedReasonCode
      }
      if (explanation !== undefined) {
        const humanReason = requireString({
          value: explanation,
          field: "explanation",
        })
        if (!humanReason.startsWith("REASON: ")) {
          throw new TypeError("explanation must start with REASON:")
        }
        mapped.explanation = humanReason
      }
      return mapped
    },
  })


/** Map the first transition of a strategy pair into its paused state. */
export const mapStrategyPausedData = (input = {}) =>
  mapData({
    input,
    operation: "Strategy-paused event mapping",
    mapper: ({ symbol, reason, error }) => ({
      symbol: requireString({ value: symbol,
        field: "symbol" }),
      reason: requireString({ value: reason,
        field: "reason" }),
      ...(error === undefined ? {} : { error: safeError({ error }) }),
    }),
  })

/** Map a cancellation intent before any broker cancellation request is sent. */
export const mapOrderCancellationRequestedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-cancellation-requested event mapping",
    mapper: ({ order, ownership, reason }) => {
      const facts = requireOrderFacts({ order })
      if (!["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
        throw new TypeError("order.status must be OPEN or PARTIALLY_FILLED before cancellation")
      }
      return {
        ...facts,
        ...(ownership === undefined
          ? {}
          : { ownership: mapOrderHistoryOwnership({ ownership }) }),
        brokerOrderId: requireString({ value: order.brokerOrderId,
          field: "brokerOrderId" }),
        executedQuantity: requireDecimalString({
          value: order.executedQuantity?.amount,
          field: "executedQuantity",
        }),
        status: order.status,
        reason: requireString({ value: reason,
          field: "reason" }),
      }
    },
  })

/** Map a broker-confirmed cancellation after the local order registry is updated. */
export const mapOrderCancelledData = (input = {}) =>
  mapData({
    input,
    operation: "Order-cancelled event mapping",
    mapper: ({ order, ownership }) => {
      if (order.status !== "CANCELED") {
        throw new TypeError("order.status must be CANCELED")
      }
      if (order instanceof CanonicalOrder) {
        return requireOrderHistoryFacts({
          order,
          ownership,
        })
      }
      const facts = requireOrderFacts({ order })
      return {
        ...facts,
        brokerOrderId: requireString({
          value: order.brokerOrderId,
          field: "brokerOrderId",
        }),
        executedQuantity: requireDecimalString({
          value: order.executedQuantity?.amount,
          field: "executedQuantity",
        }),
        status: "CANCELED",
      }
    },
  })

/** Map a cancellation that was not confirmed without retaining raw broker data. */
export const mapOrderCancelFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-cancel-failed event mapping",
    mapper: ({ order, ownership, outcome, error }) => {
      if (!["ORDER_STATE_UNKNOWN", "UNCONFIRMED", "NOT_SENT", "NOT_REGISTERED", "NOT_CANCELED"].includes(outcome)) {
        throw new TypeError("outcome must describe an unconfirmed or unsuccessful cancellation")
      }
      const facts = order instanceof CanonicalOrder
        ? requireOrderHistoryFacts({
          order,
          ownership,
        })
        : {
          clientOrderId: requireString({
            value: order?.clientOrderId,
            field: "clientOrderId",
          }),
          ...mapProviderProvenance({
            value: order,
            field: "order",
          }),
          symbol: requireString({
            value: order?.market?.symbol,
            field: "symbol",
          }),
          side: order?.side === "BUY" || order?.side === "SELL"
            ? order.side
            : (() => { throw new TypeError("order.side must be BUY or SELL") })(),
          ...(typeof order?.brokerOrderId === "string" && order.brokerOrderId.trim()
            ? { brokerOrderId: order.brokerOrderId.trim() }
            : {}),
          status: requireString({
            value: order?.status,
            field: "order.status",
          }),
        }
      return {
        ...facts,
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })


/** Map a canonical Fill only after both accounting projections were committed. */
const mapCommissionAmountData = ({ commission, index }) => ({
  amount: requireDecimalString({
    value: commission.amount?.amount,
    field: `commissions[${index}].amount`,
  }),
  assetId: requireString({
    value: commission.amount?.asset?.id,
    field: `commissions[${index}].assetId`,
  }),
  asset: requireString({
    value: commission.amount?.asset?.code,
    field: `commissions[${index}].asset`,
  }),
})

const hasValidMarketCommissionAssetIdentity = ({ fill, assetId, asset }) => {
  const { baseAsset, quoteAsset } = fill.market
  const isBaseAsset = assetId === baseAsset?.id
  const isQuoteAsset = assetId === quoteAsset?.id
  return !(
    (isBaseAsset && asset !== baseAsset?.code) ||
    (isQuoteAsset && asset !== quoteAsset?.code) ||
    (!isBaseAsset && !isQuoteAsset &&
      (asset === baseAsset?.code || asset === quoteAsset?.code))
  )
}

const mapCommissionAssetData = ({ fill, commission, index }) => {
  const { amount, assetId, asset } = mapCommissionAmountData({
    commission,
    index,
  })
  const isBaseAsset = assetId === fill.market.baseAsset?.id
  const isQuoteAsset = assetId === fill.market.quoteAsset?.id
  if (!hasValidMarketCommissionAssetIdentity({
    fill,
    assetId,
    asset,
  })) {
    throw new TypeError("Commission asset ID and code do not match the market asset identity")
  }
  return {
    amount,
    assetId,
    asset,
    isThirdAsset: !isBaseAsset && !isQuoteAsset,
  }
}



const mapCommissionQuoteValueData = ({
  fill,
  commission,
  index,
  isThirdAsset,
  hasPositiveCommission,
}) => {
  if (commission.quoteValue === undefined) {
    return undefined
  }
  const amount = requireDecimalString({
    value: commission.quoteValue?.amount,
    field: `commissions[${index}].quoteValue.amount`,
  })
  const assetId = requireString({
    value: commission.quoteValue?.asset?.id,
    field: `commissions[${index}].quoteValue.assetId`,
  })
  const asset = requireString({
    value: commission.quoteValue?.asset?.code,
    field: `commissions[${index}].quoteValue.asset`,
  })
  if (assetId !== fill.market.quoteAsset?.id || asset !== fill.market.quoteAsset?.code) {
    throw new TypeError("Commission quote valuation must use the market quote asset")
  }
  const comparison = compareDecimal({
    left: amount,
    right: "0",
  })
  if (comparison < 0 || (isThirdAsset && hasPositiveCommission && comparison === 0)) {
    throw new RangeError("Commission quote valuation must be positive for a non-zero third-asset fee")
  }
  return {
    amount,
    assetId,
    asset,
  }
}

const mapFillCommissionData = ({ fill, commission, index }) => {
  const {
    amount,
    assetId,
    asset,
    isThirdAsset,
  } = mapCommissionAssetData({
    fill,
    commission,
    index,
  })
  const hasPositiveCommission = compareDecimal({
    left: amount,
    right: "0",
  }) > 0
  if (isThirdAsset && hasPositiveCommission && commission.quoteValue === undefined) {
    throw new TypeError("Third-asset commission requires historical quote valuation")
  }
  const quoteValue = mapCommissionQuoteValueData({
    fill,
    commission,
    index,
    isThirdAsset,
    hasPositiveCommission,
  })
  return {
    amount,
    assetId,
    asset,
    ...(quoteValue === undefined ? {} : { quoteValue }),
  }
}

function requireFillSide({ fill }) {
  if (fill.side !== "BUY" && fill.side !== "SELL") {
    throw new TypeError("fill.side must be BUY or SELL")
  }
  return fill.side
}

function mapFillIdentityData({ fill }) {
  return {
    fillId: requireString({
      value: fill.id,
      field: "fillId",
    }),
    tradeId: requireString({
      value: fill.tradeId,
      field: "tradeId",
    }),
    brokerOrderId: requireString({
      value: fill.brokerOrderId,
      field: "brokerOrderId",
    }),
    ...(fill.clientOrderId === undefined ? {} : {
      clientOrderId: requireString({
        value: fill.clientOrderId,
        field: "clientOrderId",
      }),
    }),
    ...mapProviderProvenance({
      value: fill,
      field: "fill",
    }),
  }
}

function mapFillExecutionData({ fill }) {
  return {
    symbol: requireString({
      value: fill.market.symbol,
      field: "symbol",
    }),
    side: requireFillSide({ fill }),
    price: requireDecimalString({
      value: fill.price?.amount,
      field: "price",
    }),
    quantity: requireDecimalString({
      value: fill.quantity?.amount,
      field: "quantity",
    }),
    quoteQuantity: requireDecimalString({
      value: fill.quoteQuantity?.amount,
      field: "quoteQuantity",
    }),
    liquidityRole: requireString({
      value: fill.liquidityRole,
      field: "liquidityRole",
    }),
    ...(fill.executedAt === undefined ? {} : {
      executedAt: requireNonNegativeSafeInteger({
        value: fill.executedAt,
        field: "fill.executedAt",
      }),
    }),
    commissions: mapArrayWithIndex({
      values: fill.commissions,
      mapper: ({ value: commission, index }) => mapFillCommissionData({
        fill,
        commission,
        index,
      }),
    }),
    commissionStatus: requireString({
      value: fill.commissionStatus,
      field: "commissionStatus",
    }),
  }
}

function mapFillAppliedFields({ fill, ownership }) {
  if (!(fill instanceof Fill)) {
    throw new TypeError("fill must be a canonical Fill")
  }
  return {
    ...mapFillIdentityData({ fill }),
    ...mapFillExecutionData({ fill }),
    ...(ownership === undefined ? {} : mapOrderHistoryOwnership({ ownership })),
  }
}

export const mapFillAppliedData = (input = {}) =>
  mapData({
    input,
    operation: "Fill-applied event mapping",
    mapper: ({ fill, ownership }) => mapFillAppliedFields({
      fill,
      ownership,
    }),
  })

const requireExecutionOrderFacts = ({ order }) => {
  if (!(order instanceof CanonicalOrder)) {throw new TypeError("order must be a canonical Harvester order")}
  if (order.side !== "BUY" && order.side !== "SELL") {throw new TypeError("order.side must be BUY or SELL")}
  return {
    clientOrderId: requireString({ value: order.clientOrderId,
      field: "clientOrderId" }),
    ...mapProviderProvenance({
          value: order,
          field: "order",
        }),
    ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
      ? { brokerOrderId: order.brokerOrderId.trim() }
      : {}),
    symbol: requireString({ value: order.market?.symbol,
      field: "symbol" }),
    side: order.side,
    status: requireString({ value: order.status,
      field: "status" }),
  }
}


function mapOrderHistoryOwnership({ ownership } = {}) {
  if (ownership === undefined) {
    return undefined
  }
  const mapped = {
    strategyId: requireString({
      value: ownership.strategyId,
      field: "ownership.strategyId",
    }),
    positionId: requireString({
      value: ownership.positionId,
      field: "ownership.positionId",
    }),
    purpose: requireString({
      value: ownership.purpose,
      field: "ownership.purpose",
    }),
  }
  if (ownership.cycleId !== undefined) {
    mapped.cycleId = requireString({
      value: ownership.cycleId,
      field: "ownership.cycleId",
    })
  }
  return mapped
}

function requireOrderHistoryFacts({ order, ownership }) {
  if (!(order instanceof CanonicalOrder)) {
    throw new TypeError("order must be a canonical Harvester order")
  }
  const facts = {
    ...requireExecutionOrderFacts({ order }),
    type: requireString({
      value: order.type,
      field: "order.type",
    }),
    ...(order.limitPrice === undefined ? {} : {
      price: requireDecimalString({
        value: order.limitPrice.amount,
        field: "order.limitPrice",
      }),
    }),
    quantity: requireDecimalString({
      value: order.originalQuantity.amount,
      field: "order.originalQuantity",
    }),
    market: order.market.value,
    originalQuantity: requireDecimalString({
      value: order.originalQuantity.amount,
      field: "order.originalQuantity",
    }),
    executedQuantity: requireDecimalString({
      value: order.executedQuantity.amount,
      field: "order.executedQuantity",
    }),
    remainingQuantity: requireDecimalString({
      value: order.remainingQuantity?.amount ?? subtractDecimal({
        left: order.originalQuantity.amount,
        right: order.executedQuantity.amount,
      }),
      field: "order.remainingQuantity",
    }),
  }
  if (order.limitPrice !== undefined) {
    facts.price = requireDecimalString({
      value: order.limitPrice.amount,
      field: "order.limitPrice",
    })
  }
  const timestampFields = ["createdAt", "acknowledgedAt", "updatedAt", "completedAt"]
  for (const field of timestampFields) {
    if (order[field] !== undefined) {
      facts[field] = requireNonNegativeSafeInteger({
        value: order[field],
        field,
      })
    }
  }
  const mappedOwnership = mapOrderHistoryOwnership({ ownership })
  if (mappedOwnership !== undefined) {
    facts.ownership = mappedOwnership
  }
  return facts
}


const requireExecutionFillFacts = ({ fill }) => {
  if (!(fill instanceof Fill)) {throw new TypeError("fill must be a canonical Fill")}
  return {
    fillId: requireString({ value: fill.id,
      field: "fillId" }),
    ...mapProviderProvenance({
          value: fill,
          field: "fill",
        }),
    fillBrokerOrderId: requireString({ value: fill.brokerOrderId,
      field: "fillBrokerOrderId" }),
    fillSymbol: requireString({ value: fill.market?.symbol,
      field: "fillSymbol" }),
    fillSide: fill.side === "BUY" || fill.side === "SELL"
      ? fill.side
      : (() => { throw new TypeError("fill.side must be BUY or SELL") })(),
  }
}

/** Map an order update that cannot be associated with a Harvester-owned order. */
export const mapExecutionUnownedOrderData = (input = {}) =>
  mapData({
    input,
    operation: "Execution-unowned-order event mapping",
    mapper: ({ order }) => ({
      ...requireExecutionOrderFacts({ order }),
      reason: "UNKNOWN_OR_EXTERNAL_ORDER_EVENT",
    }),
  })

/** Map a missing or identity-mismatched Fill without exposing the raw event. */
export const mapExecutionInvalidFillData = (input = {}) =>
  mapData({
    input,
    operation: "Execution-invalid-Fill event mapping",
    mapper: ({ order, fill, reason, error }) => {
      if (!["MISSING_FILL", "IDENTITY_MISMATCH"].includes(reason)) {
        throw new TypeError("reason must be MISSING_FILL or IDENTITY_MISMATCH")
      }
      return {
        ...requireExecutionOrderFacts({ order }),
        reason,
        ...(fill === undefined ? {} : requireExecutionFillFacts({ fill })),
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })

/** Map accounting failure after the canonical Fill has been validated. */
export const mapExecutionAccountingFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Execution-accounting-failed event mapping",
    mapper: ({ order, fill, ownership, error }) => ({
      ...requireExecutionOrderFacts({ order }),
      ...requireExecutionFillFacts({ fill }),
      ...(ownership === undefined ? {} : mapOrderHistoryOwnership({ ownership })),
      error: safeError({ error }),
    }),
  })


/** Map an idempotent duplicate Fill without implying a second accounting application. */
export const mapDuplicateFillData = (input = {}) => {
  const fillResult = mapFillAppliedData(input)
  if (!fillResult.ok) {return fillResult}
  return toResult({ data: { ...fillResult.data,
    duplicate: true } })
}

/** Preserve decision-time evaluated values; never reconstruct them from newer market data. */
const mapOptionalRecoveryDustEvidence = ({ dust, mapped }) => {
  for (const field of ["evaluatedPrice", "evaluatedNotional"]) {
    if (dust[field] === undefined) {
      continue
    }
    const value = requireDecimalString({
      value: dust[field],
      field: `dust.${field}`,
    })
    if (field === "evaluatedPrice" && compareDecimal({
      left: value,
      right: "0",
    }) <= 0) {
      throw new RangeError("dust.evaluatedPrice must be positive")
    }
    if (field === "evaluatedNotional" && compareDecimal({
      left: value,
      right: "0",
    }) < 0) {
      throw new RangeError("dust.evaluatedNotional must be non-negative")
    }
    mapped[field] = value
  }
  return mapped
}

const recoveryDustFieldsByReason = {
  MIN_QUANTITY: ["minimumQuantity", "evaluatedQuantity"],
  MIN_NOTIONAL: ["minimumQuantity", "minimumNotional", "evaluatedQuantity", "evaluatedNotional"],
  QUANTITY_INCREMENT: ["quantityStepSize", "evaluatedQuantity"],
}

const validateRecoveryDustPositiveValues = ({ mapped }) => {
  if (compareDecimal({
    left: mapped.quantity,
    right: "0",
  }) <= 0) {
    throw new RangeError("dust.quantity must be positive")
  }
  for (const field of ["minimumQuantity", "minimumNotional", "quantityStepSize"]) {
    if (mapped[field] !== undefined && compareDecimal({
      left: mapped[field],
      right: "0",
    }) <= 0) {
      throw new RangeError(`dust.${field} must be positive`)
    }
  }
}

const validateRecoveryDustEvaluatedQuantity = ({ mapped }) => {
  if (mapped.evaluatedQuantity !== undefined && compareDecimal({
    left: mapped.evaluatedQuantity,
    right: "0",
  }) < 0) {
    throw new RangeError("dust.evaluatedQuantity must be non-negative")
  }
}

const validateMinimumQuantityDustEvidence = ({ mapped }) => {
  if (compareDecimal({
    left: mapped.evaluatedQuantity,
    right: mapped.minimumQuantity,
  }) >= 0) {
    throw new RangeError("dust MIN_QUANTITY evidence does not prove the quantity is below the minimum")
  }
}

const validateMinimumNotionalDustEvidence = ({ mapped }) => {
  const quantityBelowMinimum = compareDecimal({
    left: mapped.evaluatedQuantity,
    right: mapped.minimumQuantity,
  }) < 0
  const notionalMeetsMinimum = compareDecimal({
    left: mapped.evaluatedNotional,
    right: mapped.minimumNotional,
  }) >= 0
  const notionalIsNonPositive = compareDecimal({
    left: mapped.evaluatedNotional,
    right: "0",
  }) <= 0
  if (quantityBelowMinimum || notionalIsNonPositive || notionalMeetsMinimum) {
    throw new RangeError("dust MIN_NOTIONAL evidence does not prove the notional is below the minimum")
  }
}

const validateQuantityIncrementDustEvidence = ({ mapped }) => {
  if (compareDecimal({
    left: mapped.evaluatedQuantity,
    right: mapped.quantityStepSize,
  }) >= 0) {
    throw new RangeError("dust QUANTITY_INCREMENT evidence must record a fee-adjusted candidate below the quantity step")
  }
}

const validateRecoveryDustReasonEvidence = ({ dust, mapped }) => {
  if (dust.reason === "MIN_QUANTITY") {
    validateMinimumQuantityDustEvidence({ mapped })
    return
  }
  if (dust.reason === "MIN_NOTIONAL") {
    validateMinimumNotionalDustEvidence({ mapped })
    return
  }
  validateQuantityIncrementDustEvidence({ mapped })
}

const mapRequiredRecoveryDustEvidence = ({ dust, fields }) => {
  const mapped = {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: requireDecimalString({
      value: dust.quantity,
      field: "dust.quantity",
    }),
    reason: dust.reason,
  }
  for (const field of fields) {
    mapped[field] = requireDecimalString({
      value: dust[field],
      field: `dust.${field}`,
    })
  }
  return mapped
}

const mapRecoveryDustData = ({ dust }) => {
  if (dust === undefined) {
    return undefined
  }
  if (!dust || typeof dust !== "object" || Array.isArray(dust) ||
      dust.status !== "EXCHANGE_CONSTRAINED_DUST") {
    throw new TypeError("dust.status must be EXCHANGE_CONSTRAINED_DUST")
  }
  if (!Object.hasOwn(recoveryDustFieldsByReason, dust.reason)) {
    throw new TypeError("dust.reason must identify the limiting exchange filter")
  }
  const fields = recoveryDustFieldsByReason[dust.reason]
  const mapped = mapRequiredRecoveryDustEvidence({
    dust,
    fields,
  })
  validateRecoveryDustPositiveValues({ mapped })
  validateRecoveryDustEvaluatedQuantity({ mapped })
  validateRecoveryDustReasonEvidence({
    dust,
    mapped,
  })
  return mapOptionalRecoveryDustEvidence({
    dust,
    mapped,
  })
}

/** Map a completed recovery cycle with its profit threshold and exact retained-inventory evidence. */
export const mapRecoveryCycleCompletedData = (input = {}) =>
  mapData({
    input,
    operation: "Recovery-cycle-completed event mapping",
    mapper: ({ strategyId, symbol, marketId, freeQuantity, keepQuantity, minProfit, realizedNetProfit, dust }) => {
      const mappedKeepQuantity = requireDecimalString({ value: keepQuantity,
        field: "keepQuantity" })
      const mappedMinProfit = requireDecimalString({ value: minProfit,
        field: "minProfit" })
      const mappedFreeQuantity = requireDecimalString({ value: freeQuantity,
        field: "freeQuantity" })
      const mappedRealizedNetProfit = requireDecimalString({ value: realizedNetProfit,
        field: "realizedNetProfit" })
      if (compareDecimal({ left: mappedKeepQuantity,
        right: "0" }) < 0) {throw new RangeError("keepQuantity must be non-negative")}
      if (compareDecimal({ left: mappedMinProfit,
        right: "0.01" }) < 0) {throw new RangeError("minProfit must be at least 0.01")}
      if (compareDecimal({ left: mappedRealizedNetProfit,
        right: mappedMinProfit }) < 0) {throw new RangeError("realizedNetProfit must meet minProfit")}
      const mappedDust = dust === undefined ? undefined : mapRecoveryDustData({ dust })
      const expectedFreeQuantity = addDecimal({ left: mappedKeepQuantity,
        right: mappedDust?.quantity ?? "0" })
      if (compareDecimal({ left: mappedFreeQuantity,
        right: expectedFreeQuantity }) !== 0) {
        throw new RangeError("freeQuantity must equal keepQuantity plus validated exchange-constrained dust")
      }
      return {
        symbol: requireString({ value: symbol,
          field: "symbol" }),
        marketId: requireString({ value: marketId,
          field: "marketId" }),
        ...(strategyId === undefined ? {} : {
          strategyId: requireString({
            value: strategyId,
            field: "strategyId",
          }),
        }),
        freeQuantity: mappedFreeQuantity,
        keepQuantity: mappedKeepQuantity,
        minProfit: mappedMinProfit,
        realizedNetProfit: mappedRealizedNetProfit,
        ...(mappedDust === undefined ? {} : { dust: mappedDust }),
      }
    },
  })



function validateRecoveryCycleNonCompletionReason({
    outcome,
    reason,
  }) {
  const continueReasons = [
    "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  ]
  if (!["CONTINUE_SELL_THROUGH", "BLOCKED"].includes(outcome)) {
    throw new TypeError("outcome must be CONTINUE_SELL_THROUGH or BLOCKED")
  }
  if (outcome === "CONTINUE_SELL_THROUGH" && !continueReasons.includes(reason)) {
    throw new TypeError("CONTINUE_SELL_THROUGH requires a recognized residual sell-through reason")
  }
  if (outcome === "BLOCKED" && continueReasons.includes(reason)) {
    throw new TypeError("BLOCKED cannot use a residual sell-through reason")
  }
}

function validateRecoveryCycleNonCompletionQuantities({
  outcome,
  reason,
  realizedNetProfit,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  const activeIsNegative = compareDecimal({
    left: activeQuantity,
    right: "0",
  }) < 0
  const keepIsNegative = compareDecimal({
    left: keepQuantity,
    right: "0",
  }) < 0
  if (activeIsNegative || keepIsNegative) {
    throw new RangeError("activeQuantity and keepQuantity must be non-negative")
  }
  if (compareDecimal({
    left: minProfit,
    right: "0.01",
  }) < 0) {
    throw new RangeError("minProfit must be at least 0.01")
  }
  if (outcome === "CONTINUE_SELL_THROUGH" &&
      compareDecimal({
        left: activeQuantity,
        right: keepQuantity,
      }) <= 0) {
    throw new RangeError("CONTINUE_SELL_THROUGH requires active inventory above keepQuantity")
  }
  if (reason === "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY" &&
      compareDecimal({
        left: realizedNetProfit,
        right: minProfit,
      }) >= 0) {
    throw new RangeError("RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY requires realized profit below minProfit")
  }
  if (reason === "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH" &&
      compareDecimal({
        left: realizedNetProfit,
        right: minProfit,
      }) < 0) {
    throw new RangeError("RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH requires realized profit to meet minProfit")
  }
  if (outcome === "BLOCKED" && reason === "RECOVERY_SELL_FAILED_MIN_PROFIT" &&
      compareDecimal({
        left: realizedNetProfit,
        right: minProfit,
      }) >= 0) {
    throw new RangeError("RECOVERY_SELL_FAILED_MIN_PROFIT requires realized profit below minProfit")
  }
}

function validateRecoveryCycleNonCompletion({
  outcome,
  reason,
  realizedNetProfit,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  validateRecoveryCycleNonCompletionReason({
    outcome,
    reason,
  })
  validateRecoveryCycleNonCompletionQuantities({
    outcome,
    reason,
    realizedNetProfit,
    activeQuantity,
    keepQuantity,
    minProfit,
  })
}

function mapRecoveryCycleOrderIdentity({
  symbol,
  marketId,
  sellOrderClientId,
  sellOrderBrokerOrderId,
}) {
  return {
    symbol: requireString({
      value: symbol,
      field: "symbol",
    }),
    marketId: requireString({
      value: marketId,
      field: "marketId",
    }),
    sellOrderClientId: requireString({
      value: sellOrderClientId,
      field: "sellOrderClientId",
    }),
    sellOrderBrokerOrderId: requireString({
      value: sellOrderBrokerOrderId,
      field: "sellOrderBrokerOrderId",
    }),
  }
}

function mapRecoveryCycleNotCompletedFields({
  symbol,
  marketId,
  sellOrderClientId,
  sellOrderBrokerOrderId,
  outcome,
  reason,
  realizedNetProfit,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  const metrics = {
    reason: requireString({
      value: reason,
      field: "reason",
    }),
    realizedNetProfit: requireDecimalString({
      value: realizedNetProfit,
      field: "realizedNetProfit",
    }),
    activeQuantity: requireDecimalString({
      value: activeQuantity,
      field: "activeQuantity",
    }),
    keepQuantity: requireDecimalString({
      value: keepQuantity,
      field: "keepQuantity",
    }),
    minProfit: requireDecimalString({
      value: minProfit,
      field: "minProfit",
    }),
  }
  validateRecoveryCycleNonCompletion({
    outcome,
    ...metrics,
  })
  return {
    ...mapRecoveryCycleOrderIdentity({
      symbol,
      marketId,
      sellOrderClientId,
      sellOrderBrokerOrderId,
    }),
    outcome,
    ...metrics,
  }
}

/** Map an explicit non-completion evaluation for a fully filled recovery SELL. */
export const mapRecoveryCycleNotCompletedData = (input = {}) =>
  mapData({
    input,
    operation: "Recovery-cycle-not-completed event mapping",
    mapper: (fields) => mapRecoveryCycleNotCompletedFields(fields),
  })

function requireOpenOrderSide({
      order,
      index,
    }) {
  if (order.side !== "BUY" && order.side !== "SELL") {
    throw new TypeError(`orders[${index}].side must be BUY or SELL`)
  }
  return order.side
}

function mapOpenOrderIdentity({ order, index, symbol, brokerOrderId }) {
  return {
    ...(typeof order.clientOrderId === "string" && order.clientOrderId.trim()
      ? { clientOrderId: order.clientOrderId.trim() }
      : {}),
    brokerOrderId: requireString({
      value: brokerOrderId,
      field: `orders[${index}].brokerOrderId`,
    }),
    symbol: requireString({
      value: symbol,
      field: `orders[${index}].symbol`,
    }),
    side: requireOpenOrderSide({
      order,
      index,
    }),
    type: requireString({
      value: order.type,
      field: `orders[${index}].type`,
    }),
  }
}

function mapOpenOrderQuantities({ order, index, price, quantity, executedQuantity }) {
  return {
    ...(price === undefined ? {} : {
      price: requireDecimalString({
        value: price,
        field: `orders[${index}].price`,
      }),
    }),
    quantity: requireDecimalString({
      value: quantity,
      field: `orders[${index}].quantity`,
    }),
    executedQuantity: requireDecimalString({
      value: executedQuantity,
      field: `orders[${index}].executedQuantity`,
    }),
    status: requireString({
      value: order.status,
      field: `orders[${index}].status`,
    }),
  }
}

/** Map the complete account-wide open-order snapshot; BLOCKED classifies audit ownership, not process startup readiness. */
const mapAccountOpenOrder = ({ order, index }) => {
  if (!order || typeof order !== "object") {
    throw new TypeError(`orders[${index}] must be a normalized broker order`)
  }
  const symbol = order.market?.symbol ?? order.symbol
  const brokerOrderId = order.brokerOrderId ?? order.id
  const price = order.limitPrice?.amount ?? order.originalPrice
  const quantity = order.originalQuantity?.amount ?? order.originalQuantity
  const executedQuantity = order.executedQuantity?.amount ?? order.executedQuantity ?? "0"
  return {
    ...mapOpenOrderIdentity({
      order,
      index,
      symbol,
      brokerOrderId,
    }),
    ...mapOpenOrderQuantities({
      order,
      index,
      price,
      quantity,
      executedQuantity,
    }),
  }
}

const assertAccountOpenOrdersReadiness = ({ readiness, mappedOrders, blockReasons }) => {
  if (readiness === "READY" && (mappedOrders.length > 0 || blockReasons.length > 0)) {
    throw new TypeError("READY open-order audit requires no open orders and no block reasons")
  }
  if (readiness === "RECONCILED" && (mappedOrders.length === 0 || blockReasons.length > 0)) {
    throw new TypeError("RECONCILED open-order audit requires owned open orders and no block reasons")
  }
  if (readiness === "BLOCKED" && blockReasons.length === 0) {
    throw new TypeError("BLOCKED open-order audit requires blockReasons")
  }
}

export const mapAccountOpenOrdersCapturedData = (input = {}) =>
  mapData({
    input,
    operation: "Account-open-orders-captured event mapping",
    mapper: ({ phase, observedAt, orders, readiness, blockReasons = [] }) => {
      if (!["OPENING", "CLOSING", "PREFLIGHT", "RECOVERY"].includes(phase)) {
        throw new TypeError("phase must be OPENING, CLOSING, PREFLIGHT, or RECOVERY")
      }
      const normalizedObservedAt = requireNonNegativeSafeInteger({
        value: observedAt,
        field: "observedAt",
      })
      if (!Array.isArray(orders)) {
        throw new TypeError("orders must be an array")
      }
      if (!["READY", "RECONCILED", "BLOCKED"].includes(readiness)) {
        throw new TypeError("readiness must be READY or BLOCKED")
      }
      if (!Array.isArray(blockReasons) || blockReasons.some((reason) => typeof reason !== "string" || !reason.trim())) {
        throw new TypeError("blockReasons must contain non-empty strings")
      }
      const mappedOrders = mapArrayWithIndex({
        values: orders,
        mapper: ({ value: order, index }) => mapAccountOpenOrder({
          order,
          index,
        }),
      }).sort((...orderPair) => {
        const [left, right] = orderPair
        return left.symbol.localeCompare(right.symbol) ||
          left.brokerOrderId.localeCompare(right.brokerOrderId)
      })
      const identities = mappedOrders.map(({ symbol, brokerOrderId }) => `${symbol}:${brokerOrderId}`)
      if (new Set(identities).size !== identities.length) {
        throw new TypeError("orders must not contain duplicate symbol/brokerOrderId identities")
      }
      assertAccountOpenOrdersReadiness({
        readiness,
        mappedOrders,
        blockReasons,
      })
      return {
        phase,
        observedAt: normalizedObservedAt,
        readiness,
        orderCount: mappedOrders.length,
        orders: mappedOrders,
        blockReasons: [...blockReasons],
      }
    },
  })

/** Map configured trading-pair balances into an exact-decimal account audit event. */
const requireAccountSnapshotPhase = ({ phase }) => {
  if (!["OPENING", "CLOSING", "PREFLIGHT", "RECOVERY", "COMMISSION_BASELINE"].includes(phase)) {
    throw new TypeError("phase must be OPENING, CLOSING, PREFLIGHT, RECOVERY, or COMMISSION_BASELINE")
  }
}

const requireAccountSnapshotAuditStatus = ({ auditStatus }) => {
  if (!["COMPLETE", "INCOMPLETE"].includes(auditStatus)) {
    throw new TypeError("auditStatus must be COMPLETE or INCOMPLETE")
  }
}

const requireAccountSnapshotAuditReasons = ({ auditReasons }) => {
  if (!Array.isArray(auditReasons) || auditReasons.some((reason) => typeof reason !== "string" || !reason.trim())) {
    throw new TypeError("auditReasons must contain non-empty strings")
  }
}

const selectAccountSnapshotBalances = ({ snapshot, allowedAssetCodes }) => {
  if (allowedAssetCodes !== undefined && (!Array.isArray(allowedAssetCodes) || allowedAssetCodes.some((code) => typeof code !== "string" || !code.trim()))) {
    throw new TypeError("allowedAssetCodes must contain non-empty asset codes")
  }
  const allowedAssets = allowedAssetCodes === undefined ? undefined : new Set(allowedAssetCodes)
  const selectedBalances = allowedAssets === undefined
    ? snapshot.balances
    : snapshot.balances.filter((balance) => allowedAssets.has(balance?.asset?.code))
  if (allowedAssets !== undefined && selectedBalances.length !== allowedAssets.size) {
    const found = new Set(selectedBalances.map((balance) => balance.asset.code))
    const missing = [...allowedAssets].filter((code) => !found.has(code))
    throw new TypeError(`snapshot is missing configured assets: ${missing.join(", ")}`)
  }
  return selectedBalances
}

const mapAccountSnapshotBalance = ({ balance, index }) => {
  const asset = requireString({
    value: balance?.asset?.code,
    field: `balances[${index}].asset.code`,
  })
  const free = requireDecimalString({
    value: balance?.free?.amount,
    field: `balances[${index}].free`,
  })
  const locked = requireDecimalString({
    value: balance?.locked?.amount,
    field: `balances[${index}].locked`,
  })
  return {
    asset,
    free,
    locked,
    total: addDecimal({
      left: free,
      right: locked,
    }),
  }
}

const assertUniqueAccountSnapshotBalances = ({ balances }) => {
  if (new Set(balances.map(({ asset }) => asset)).size !== balances.length) {
    throw new TypeError("snapshot must not contain duplicate asset codes")
  }
}

const assertAccountSnapshotAuditStatus = ({ auditStatus, auditReasons }) => {
  if (auditStatus === "COMPLETE" && auditReasons.length > 0) {
    throw new TypeError("COMPLETE snapshot cannot contain auditReasons")
  }
  if (auditStatus === "INCOMPLETE" && auditReasons.length === 0) {
    throw new TypeError("INCOMPLETE snapshot requires auditReasons")
  }
}

export const mapAccountSnapshotCapturedData = (input = {}) =>
  mapData({
    input,
    operation: "Account-snapshot-captured event mapping",
    mapper: ({
      phase, snapshot, allowedAssetCodes, auditStatus = "COMPLETE", auditReasons = [],
    }) => {
      requireAccountSnapshotPhase({ phase })
      requireAccountSnapshotAuditStatus({ auditStatus })
      if (!snapshot || !Array.isArray(snapshot.balances)) {
        throw new TypeError("snapshot must contain sourceTime and canonical balances")
      }
      const sourceTime = requireNonNegativeSafeInteger({
        value: snapshot.sourceTime,
        field: "snapshot.sourceTime",
      })
      requireAccountSnapshotAuditReasons({ auditReasons })
      const selectedBalances = selectAccountSnapshotBalances({
        snapshot,
        allowedAssetCodes,
      })
      const balances = mapArrayWithIndex({
        values: selectedBalances,
        mapper: ({ value: balance, index }) => mapAccountSnapshotBalance({
          balance,
          index,
        }),
      }).sort((...balancePair) => {
        const [left, right] = balancePair
        return left.asset.localeCompare(right.asset)
      })
      assertUniqueAccountSnapshotBalances({ balances })
      assertAccountSnapshotAuditStatus({
        auditStatus,
        auditReasons,
      })
      return {
        phase,
        auditStatus,
        sourceTime,
        assetCount: balances.length,
        balances,
        auditReasons: [...auditReasons],
      }
    },
  })

function copyBrokerEvidenceStringFields({
    evidence,
    data,
  }) {
  const fields = [
    "symbol",
    "clientOrderId",
    "originalClientOrderId",
    "side",
    "orderType",
    "timeInForce",
    "executionType",
    "orderStatus",
    "rejectReason",
    "selfTradePreventionMode",
    "matchType",
  ]
  for (const field of fields) {
    if (evidence[field] === undefined) {
      continue
    }
    if (typeof evidence[field] !== "string") {
      throw new TypeError(`evidence.${field} must be a string`)
    }
    data[field] = evidence[field].slice(0, 256)
  }
  if (evidence.commissionAsset !== undefined) {
    if (evidence.commissionAsset !== null && typeof evidence.commissionAsset !== "string") {
      throw new TypeError("evidence.commissionAsset must be a string or null")
    }
    data.commissionAsset = evidence.commissionAsset
  }
}

function copyBrokerEvidenceIdentifierFields({
    evidence,
    data,
  }) {
  for (const field of ["orderId", "orderListId", "tradeId", "executionId", "tradeGroupId"]) {
    if (evidence[field] !== undefined) {
      data[field] = String(evidence[field])
    }
  }
}

function copyBrokerEvidenceDecimalFields({
    evidence,
    data,
  }) {
  const fields = [
    "orderQuantity",
    "orderPrice",
    "stopPrice",
    "icebergQuantity",
    "quoteOrderQuantity",
    "lastExecutedQuantity",
    "cumulativeExecutedQuantity",
    "lastExecutedPrice",
    "commissionAmount",
    "cumulativeQuoteQuantity",
    "lastQuoteQuantity",
  ]
  for (const field of fields) {
    if (evidence[field] !== undefined) {
      data[field] = requireDecimalString({
        value: evidence[field],
        field: `evidence.${field}`,
      })
    }
  }
}

function copyBrokerEvidenceTimestampFields({
    evidence,
    data,
  }) {
  for (const field of ["eventTime", "transactionTime", "orderCreationTime", "workingTime"]) {
    if (evidence[field] !== undefined) {
      data[field] = requireNonNegativeSafeInteger({
        value: evidence[field],
        field: `evidence.${field}`,
      })
    }
  }
}

function copyBrokerEvidenceBooleanFields({
    evidence,
    data,
  }) {
  for (const field of ["isMaker", "working"]) {
    if (evidence[field] !== undefined) {
      data[field] = requireBoolean({
        value: evidence[field],
        field: `evidence.${field}`,
      })
    }
  }
}

function mapBrokerExecutionReportEvidence({ evidence }) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence) ||
      evidence.schemaVersion !== 1 || evidence.source !== "binance.spot.userData.executionReport") {
    throw new TypeError("evidence must be a version 1 Binance Spot executionReport")
  }
  const data = {
    schemaVersion: 1,
    source: "binance.spot.userData.executionReport",
  }
  copyBrokerEvidenceStringFields({
    evidence,
    data,
  })
  copyBrokerEvidenceIdentifierFields({
    evidence,
    data,
  })
  copyBrokerEvidenceDecimalFields({
    evidence,
    data,
  })
  copyBrokerEvidenceTimestampFields({
    evidence,
    data,
  })
  copyBrokerEvidenceBooleanFields({
    evidence,
    data,
  })
  return data
}

/** Preserve versioned, allowlisted Binance executionReport facts separately from normalized events. */
export const mapBrokerExecutionReportData = (input = {}) =>
  mapData({
    input,
    operation: "Broker execution-report evidence mapping",
    mapper: ({ evidence }) => mapBrokerExecutionReportEvidence({ evidence }),
  })

/** Record an applied canonical order-state transition with exact cumulative quantities. */
export const mapOrderUpdatedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-updated event mapping",
    mapper: ({ order, executionType, evidence, ownership }) => ({
      ...requireOrderHistoryFacts({
        order,
        ownership,
      }),
      ...(executionType === undefined ? {} : {
        executionType: requireString({
          value: executionType,
          field: "executionType",
        }),
      }),
      ...(typeof evidence?.cumulativeQuoteQuantity === "string" ? {
        cumulativeQuoteQuantity: requireDecimalString({
          value: evidence.cumulativeQuoteQuantity,
          field: "cumulativeQuoteQuantity",
        }),
      } : {}),
      ...(evidence?.transactionTime === undefined ? {} : {
        brokerTransactionTime: requireNonNegativeSafeInteger({
          value: evidence.transactionTime,
          field: "evidence.transactionTime",
        }),
      }),
    }),
  })


function mapMarketTradingRuleConstraints({ constraints }) {
  return mapArrayWithIndex({
    values: constraints,
    mapper: ({ value: constraint, index }) => ({
      type: requireString({
        value: constraint?.type,
        field: `constraints[${index}].type`,
      }),
      status: requireString({
        value: constraint?.status,
        field: `constraints[${index}].status`,
      }),
      ...(constraint?.value === undefined ? {} : {
        amount: requireDecimalString({
          value: constraint.value.amount,
          field: `constraints[${index}].amount`,
        }),
        asset: requireString({
          value: constraint.value.asset?.code,
          field: `constraints[${index}].asset`,
        }),
      }),
    }),
  })
}

function mapOptionalEvidenceTimestamp({ value, field } = {}) {
  if (value === undefined || value === null) {
    return null
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError([field, " must be a non-negative safe integer timestamp or null"].join(""))
  }
  return value
}

function mapOptionalEvidenceVersion({ value, field } = {}) {
  if (value === undefined || value === null) {
    return null
  }
  if (typeof value === "string") {
    return requireString({
      value,
      field,
    })
  }
  if (Number.isSafeInteger(value) && value >= 0) {
    return value
  }
  throw new TypeError("Evidence version must be a string, non-negative safe integer, or null")
}

function mapMarketTradingRulesFields({ metadata }) {
  const market = metadata?.market
  const tradingRules = metadata?.tradingRules
  if (!market || typeof market !== "object" || !Array.isArray(tradingRules?.constraints)) {
    throw new TypeError("metadata must contain a canonical market and trading rules")
  }
  if (!Array.isArray(metadata.supportedOrderTypes) || metadata.supportedOrderTypes.length === 0) {
    throw new TypeError("metadata.supportedOrderTypes must be a non-empty array")
  }
  return {
    venue: requireString({
      value: market.venue,
      field: "market.venue",
    }),
    symbol: requireString({
      value: market.symbol,
      field: "market.symbol",
    }),
    baseAsset: requireString({
      value: market.baseAsset?.code,
      field: "market.baseAsset.code",
    }),
    quoteAsset: requireString({
      value: market.quoteAsset?.code,
      field: "market.quoteAsset.code",
    }),
    orderType: requireString({
      value: metadata.orderType,
      field: "metadata.orderType",
    }),
    metadataCapturedAt: mapOptionalEvidenceTimestamp({
      value: metadata.metadataCapturedAt,
      field: "metadata.metadataCapturedAt",
    }),
    metadataVersion: mapOptionalEvidenceVersion({
      value: metadata.metadataVersion,
      field: "metadata.metadataVersion",
    }),
    supportedOrderTypes: mapArrayWithIndex({
      values: metadata.supportedOrderTypes,
      mapper: ({ value: type, index }) => requireString({
        value: type,
        field: `supportedOrderTypes[${index}]`,
      }),
    }),
    constraints: mapMarketTradingRuleConstraints({
      constraints: tradingRules.constraints,
    }),
  }
}

/** Capture the exact validated exchange filters used by Harvester order planning. */
export const mapMarketTradingRulesCapturedData = (input = {}) =>
  mapData({
    input,
    operation: "Market trading-rules event mapping",
    mapper: ({ metadata }) => mapMarketTradingRulesFields({ metadata }),
  })

/** Map a local pre-broker deferral without retaining raw gate diagnostics. */
export const mapOrderSubmissionDeferredData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submission-deferred event mapping",
    mapper: ({ order, reason, purpose, registered, explanation }) => {
      const boundedReason = requireString({
        value: reason,
        field: "reason",
      })
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(boundedReason)) {
        throw new TypeError("reason must be a bounded uppercase deferral code")
      }
      const mapped = {
        ...requireOrderFacts({ order }),
        reason: boundedReason,
      }
      if (explanation !== undefined) {
        const humanReason = requireString({
          value: explanation,
          field: "explanation",
        })
        if (!humanReason.startsWith("REASON: ")) {
          throw new TypeError("explanation must start with REASON:")
        }
        mapped.explanation = humanReason
      }
      if (purpose !== undefined) {
        const boundedPurpose = requireString({
          value: purpose,
          field: "purpose",
        })
        if (boundedPurpose !== "RECOVERY_SELL") {
          throw new TypeError("purpose must be RECOVERY_SELL when supplied")
        }
        mapped.purpose = boundedPurpose
      }
      if (registered !== undefined) {
        if (typeof registered !== "boolean") {
          throw new TypeError("registered must be a boolean when supplied")
        }
        mapped.registered = registered
      }
      return mapped
    },
  })
