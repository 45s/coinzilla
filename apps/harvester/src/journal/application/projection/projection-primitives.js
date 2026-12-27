import { JournalProjectionError, JOURNAL_PROJECTION_ERROR_CODES } from "../journal-projection-error.js"
import { assertDecimalString, compareDecimal } from "@coinzilla/utils"
import { normalizeStrategyId } from "../../../shared/domain/strategy-ids.js"


export function requireString({ value, field }) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${field  } must be a non-empty string`)
  }
  return value.trim()
}


export function requireDecimal({ value, field, positive = false }) {
  if (typeof value !== "string") {throw new TypeError(`${field  } must be an exact decimal string`)}
  assertDecimalString({ value,
field })
  if (compareDecimal({ left: value,
right: "0" }) < (positive ? 1 : 0)) {
    throw new RangeError(field + (positive ? " must be positive" : " must be non-negative"))
  }
  return value
}


export function requireJournalOrderOwnership({ data, validateStrategySubmissionOwnership } = {}) {
  const purpose = data.purpose ?? null
  const hasOwnership = ["strategyId", "positionId", "cycleId"].some(
    (field) => data[field] !== undefined
  )
  const ownership = hasOwnership
    ? {
        strategyId: data.strategyId,
        positionId: data.positionId,
        cycleId: data.cycleId,
        purpose,
        ...(data.clientOrderId === undefined ? {} : { clientOrderId: data.clientOrderId }),
        ...(data.brokerOrderId === undefined ? {} : { brokerOrderId: data.brokerOrderId }),
      }
    : undefined
  let normalized
  if (purpose !== null || ownership !== undefined) {
    if (typeof validateStrategySubmissionOwnership !== "function") {
      throw new JournalProjectionError({
        code: JOURNAL_PROJECTION_ERROR_CODES.INVARIANT_VIOLATION,
        message: "Journal order and fill ownership requires an injected strategy validator",
        context: {
          purpose,
          clientOrderId: data.clientOrderId,
        },
      })
    }
    normalized = validateStrategySubmissionOwnership({
      order: {
        side: data.side,
        clientOrderId: data.clientOrderId,
        brokerOrderId: data.brokerOrderId,
      },
      purpose,
      ownership,
    })
  }
  return {
    purpose,
    ...(normalized ?? {}),
  }
}


export function normalizeJournalStrategyId(value) {
  return value === undefined ? undefined : normalizeStrategyId({ strategyId: value })
}


export function requireProjectedOrder({ state, clientOrderId, eventName }) {
  const order = state.ordersByClientId.get(clientOrderId)
  if (!order) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.INVARIANT_VIOLATION,
      message: `${eventName} references an unknown clientOrderId ${clientOrderId}`,
    })
  }
  return order
}


export function assertJournalOrderFieldsMatch({ data, order, fields, message }) {
  if (fields.some((field) => {
    const dataValue = field === "strategyId"
      ? normalizeJournalStrategyId(data[field])
      : data[field]
    const orderValue = field === "strategyId"
      ? normalizeJournalStrategyId(order[field])
      : order[field]
    return dataValue !== orderValue
  })) {
    throw new JournalProjectionError({
      code: JOURNAL_PROJECTION_ERROR_CODES.INVARIANT_VIOLATION,
      message,
    })
  }
}


export function requireObject({ value, field }) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${field} must be an object`)
  }
  return value
}
