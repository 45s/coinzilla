import { SystemCustomError } from "@coinzilla/utils"
import { normalizeStrategyId } from "../strategy-ids.js"

const IDENTIFIER_MAX_LENGTH = 256

export class StrategySubmissionOwnershipError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    super(message, { code, context, ...(cause === undefined ? {} : { cause }) })
  }
}

function ownershipError(code, message, context = {}, cause) {
  return new StrategySubmissionOwnershipError({ code, message, context, cause })
}

function requireOrderIdentity({ order, ownership } = {}) {
  if (ownership.clientOrderId !== undefined && ownership.clientOrderId !== order?.clientOrderId) {
    throw ownershipError("HARVESTER_SUBMISSION_OWNERSHIP_CLIENT_ORDER_ID_MISMATCH", "Submission ownership clientOrderId does not match the canonical order", {
      expectedClientOrderId: order?.clientOrderId ?? null,
      receivedClientOrderId: ownership.clientOrderId,
    })
  }
  if (ownership.brokerOrderId !== undefined && ownership.brokerOrderId !== order?.brokerOrderId) {
    throw ownershipError("HARVESTER_SUBMISSION_OWNERSHIP_BROKER_ORDER_ID_MISMATCH", "Submission ownership brokerOrderId does not match the canonical order", {
      expectedBrokerOrderId: order?.brokerOrderId ?? null,
      receivedBrokerOrderId: ownership.brokerOrderId,
    })
  }
}

function requireOwnership({ purpose, ownership }) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw ownershipError("HARVESTER_SUBMISSION_OWNERSHIP_REQUIRED", "Strategy submission requires explicit strategy and Position ownership", { purpose })
  }
  if (ownership.purpose !== purpose) {
    throw ownershipError("HARVESTER_SUBMISSION_OWNERSHIP_PURPOSE_MISMATCH", "Submission ownership purpose does not match the requested purpose", {
      expectedPurpose: purpose,
      receivedPurpose: ownership.purpose ?? null,
    })
  }
  for (const field of ["clientOrderId", "brokerOrderId"]) {
    if (ownership[field] !== undefined &&
        (typeof ownership[field] !== "string" ||
         ownership[field].trim().length === 0 ||
         ownership[field].length > IDENTIFIER_MAX_LENGTH)) {
      throw ownershipError("HARVESTER_SUBMISSION_OWNERSHIP_IDENTIFIER_INVALID", `Submission ownership ${field} must be a valid identifier`, { field })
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
        throw ownershipError("HARVESTER_UNOWNED_SUBMISSION_HAS_OWNERSHIP", "Unowned order submissions cannot persist strategy ownership")
      }
      return undefined
    }
    requireOwnership({ purpose, ownership })
    requireOrderIdentity({ order, ownership })
    let strategyId
    try {
      strategyId = normalizeStrategyId({
        strategyId: ownership.strategyId,
        errorMessage: `Submission ownership strategyId ${ownership.strategyId ?? "missing"} is not a supported canonical strategy identity`,
      })
    } catch (cause) {
      throw ownershipError("HARVESTER_SUBMISSION_OWNERSHIP_STRATEGY_ID_INVALID", "Submission ownership strategyId is not a supported canonical strategy identity", {
        strategyId: ownership.strategyId ?? null,
        causeName: cause?.name ?? null,
      })
    }
    const validator = validators[strategyId]
    if (typeof validator !== "function") {
      throw ownershipError("HARVESTER_SUBMISSION_OWNERSHIP_POLICY_NOT_REGISTERED", `No submission ownership policy is registered for strategy ${strategyId}`, { strategyId })
    }
    return validator({
      order,
      purpose,
      ownership: Object.freeze({ ...ownership, strategyId }),
      strategyId,
    })
  }
}
