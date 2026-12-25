import { normalizeStrategyId } from "../strategy-ids.js"

const IDENTIFIER_MAX_LENGTH = 256

function requireOrderIdentity({ order, ownership } = {}) {
  if (ownership.clientOrderId !== undefined && ownership.clientOrderId !== order?.clientOrderId) {
    throw new TypeError(`Submission ownership clientOrderId must match the canonical order: expected ${order?.clientOrderId ?? "missing"}; received ${ownership.clientOrderId}.`)
  }
  if (ownership.brokerOrderId !== undefined && ownership.brokerOrderId !== order?.brokerOrderId) {
    throw new TypeError(`Submission ownership brokerOrderId must match the canonical order: expected ${order?.brokerOrderId ?? "missing"}; received ${ownership.brokerOrderId}.`)
  }
}

function requireOwnership({ purpose, ownership }) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw new TypeError("Strategy submission requires explicit strategy and Position ownership")
  }
  if (ownership.purpose !== purpose) {
    throw new TypeError(`Submission ownership strategy and purpose mismatch: expected purpose ${purpose}; received ${ownership.purpose ?? "missing"}.`)
  }
  for (const field of ["clientOrderId", "brokerOrderId"]) {
    if (ownership[field] !== undefined &&
        (typeof ownership[field] !== "string" ||
         ownership[field].trim().length === 0 ||
         ownership[field].length > IDENTIFIER_MAX_LENGTH)) {
      throw new TypeError(`Submission ownership ${field} must be a valid identifier`)
    }
  }
}

/**
 * Compose strategy-owned ownership policies behind one strategy-neutral contract.
 * Strategy policy is supplied by the composition root and is never implemented here.
 */
export function createStrategySubmissionOwnershipValidator({ validatorsByStrategyId } = {}) {
  if (!validatorsByStrategyId || typeof validatorsByStrategyId !== "object" || Array.isArray(validatorsByStrategyId)) {
    throw new TypeError("Strategy submission ownership requires a validator registry")
  }
  const validators = Object.freeze({ ...validatorsByStrategyId })
  return function validateStrategySubmissionOwnership({ order, purpose, ownership } = {}) {
    if (purpose === null) {
      if (ownership !== undefined) {
        throw new TypeError("Unowned order submissions cannot persist strategy ownership")
      }
      return undefined
    }
    requireOwnership({
      purpose,
      ownership,
    })
    requireOrderIdentity({
      order,
      ownership,
    })
    const strategyId = normalizeStrategyId({
      strategyId: ownership.strategyId,
      errorMessage: `Submission ownership strategyId ${ownership.strategyId ?? "missing"} is not a supported canonical strategy identity`,
    })
    const validator = validators[strategyId]
    if (typeof validator !== "function") {
      throw new TypeError(`Submission ownership has no registered policy for strategy ${strategyId}`)
    }
    return validator({
      order,
      purpose,
      ownership: Object.freeze({
        ...ownership,
        strategyId,
      }),
      strategyId,
    })
  }
}
