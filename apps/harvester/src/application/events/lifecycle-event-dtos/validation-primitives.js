import { CanonicalOrder } from "@coinzilla/entities"
import { assertDecimalString, assertObjectInput, toResult } from "@coinzilla/utils"


export const requireNonNegativeSafeInteger = ({ value, field }) => {
  if (!isNonNegativeSafeInteger(value)) {
    throw new TypeError(`${field} must be a non-negative safe integer other than negative zero`)
  }
  return value
}


export const requireString = ({ value, field }) => {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${field} must be a non-empty string`)
  }
  return value.trim()
}


export const safeError = ({ error }) => {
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


export const mapData = ({ input, operation, mapper }) => {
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

export const SECRET_ASSIGNMENT = /\b(api[\s_-]?key|api[\s_-]?secret|client[\s_-]?secret|access[\s_-]?token|secret|token|password|authorization|signature)\b(\s*[:=]\s*|\s+is\s+|\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi

export const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi

export const URL_CREDENTIALS = /(https?:\/\/)[^/@\s:]+:[^/@\s]+@/gi


export const isSafeInteger = (value) => Number.isSafeInteger(value) && !Object.is(value, -0)

export const isNonNegativeSafeInteger = (value) => isSafeInteger(value) && value >= 0


export const requireBoolean = ({ value, field }) => {
  if (typeof value !== "boolean") {
    throw new TypeError(`${field} must be a boolean`)
  }
  return value
}


export const mapArrayWithIndex = ({ values, mapper }) =>
  values.map((...args) => mapper({
    value: args[0],
    index: args[1],
  }))



export const requireDecimalString = ({ value, field }) => {
  if (typeof value !== "string") {throw new TypeError(`${field} must be a decimal string`)}
  assertDecimalString({ value,
    field })
  return value
}


export function mapOptionalEvidenceTimestamp({ value, field } = {}) {
  if (value === undefined || value === null) {
    return null
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError([field, " must be a non-negative safe integer timestamp or null"].join(""))
  }
  return value
}


export function mapOptionalEvidenceVersion({ value, field } = {}) {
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


export const mapProviderProvenance = ({ value, field = "provider" } = {}) => {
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


export const requireProviderIdentifier = ({ value, field }) => {
  const identifier = requireString({
    value,
    field,
  })
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(identifier)) {
    throw new TypeError(`${field} must be a stable provider identifier token`)
  }
  return identifier
}


export const requireExecutionOrderFacts = ({ order }) => {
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



export function mapOrderHistoryOwnership({ ownership } = {}) {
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
