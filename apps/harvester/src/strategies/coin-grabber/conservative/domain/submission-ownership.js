import { SystemCustomError } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

const PURPOSE_SIDES = Object.freeze({
  CONSERVATIVE_BUY: "BUY",
  CONSERVATIVE_SELL: "SELL",
  RECOVERY_SELL: "SELL",
})

export class ConservativeSubmissionOwnershipError extends SystemCustomError {
  constructor({ code, message, context = {}, cause } = {}) {
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

function ownershipError({ code, message, context = {} } = {}) {
  return new ConservativeSubmissionOwnershipError({ code, message, context })
}

function requireIdentifier({ value, field } = {}) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 256) {
    throw ownershipError({ code: "HARVESTER_CG_SUBMISSION_POSITION_ID_INVALID", `Conservative submission ownership requires a valid ${field}`, context: { field } })
  }
  return value.trim()
}

export function validateConservativeSubmissionOwnership({ order, purpose, ownership } = {}) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw ownershipError({ code: "HARVESTER_CG_SUBMISSION_OWNERSHIP_REQUIRED", "Conservative submission requires explicit strategy and Position ownership", context: { purpose } })
  }
  if (ownership.strategyId !== StrategyId.COIN_GRABBER) {
    throw ownershipError({ code: "HARVESTER_CG_SUBMISSION_STRATEGY_MISMATCH", "Conservative submission ownership strategyId must be CG_coinGrabber", {
      expectedStrategyId: StrategyId.COIN_GRABBER,
      receivedStrategyId: ownership.strategyId ?? null,
    } })
  }
  if (ownership.purpose !== purpose) {
    throw ownershipError({ code: "HARVESTER_CG_SUBMISSION_PURPOSE_MISMATCH", "Conservative submission ownership purpose does not match the requested purpose", {
      expectedPurpose: purpose,
      receivedPurpose: ownership.purpose ?? null,
    } })
  }
  const expectedSide = PURPOSE_SIDES[purpose]
  if (!expectedSide || order?.side !== expectedSide) {
    throw ownershipError({ code: "HARVESTER_CG_SUBMISSION_SIDE_MISMATCH", "Conservative submission purpose must match its canonical order side", {
      purpose,
      expectedSide: expectedSide ?? null,
      receivedSide: order?.side ?? null,
    } })
  }
  if (ownership.cycleId !== undefined) {
    throw ownershipError({ code: "HARVESTER_CG_SUBMISSION_CYCLE_ID_FORBIDDEN", "Conservative submission ownership must not contain an LPR cycleId", {
      strategyId: ownership.strategyId,
    } })
  }
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    positionId: requireIdentifier({ value: ownership.positionId, field: "positionId" }),
    purpose,
  })
}
