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

function ownershipError({ code, message, context = {}, cause } = {}) {
  return new ConservativeSubmissionOwnershipError({
    code,
    message,
    context,
    cause,
  })
}

function requireIdentifier({ value, field } = {}) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 256) {
    throw ownershipError({
      code: "HARVESTER_CG_SUBMISSION_POSITION_ID_INVALID",
      message: `Conservative submission ownership requires a valid ${field}`,
      context: { field },
    })
  }
  return value.trim()
}

function validateStrategyIdentity({ ownership } = {}) {
  if (ownership.strategyId !== StrategyId.COIN_GRABBER) {
    throw ownershipError({
      code: "HARVESTER_CG_SUBMISSION_STRATEGY_MISMATCH",
      message: "Conservative submission ownership strategyId must be CG_coinGrabber",
      context: {
        expectedStrategyId: StrategyId.COIN_GRABBER,
        receivedStrategyId: ownership.strategyId ?? null,
      },
    })
  }
}

function validateSubmissionPurpose({ purpose, ownership } = {}) {
  if (ownership.purpose !== purpose) {
    throw ownershipError({
      code: "HARVESTER_CG_SUBMISSION_PURPOSE_MISMATCH",
      message: "Conservative submission ownership purpose does not match the requested purpose",
      context: {
        expectedPurpose: purpose,
        receivedPurpose: ownership.purpose ?? null,
      },
    })
  }
}

function validateOrderSide({ order, purpose } = {}) {
  const expectedSide = PURPOSE_SIDES[purpose]
  if (!expectedSide || order?.side !== expectedSide) {
    throw ownershipError({
      code: "HARVESTER_CG_SUBMISSION_SIDE_MISMATCH",
      message: "Conservative submission purpose must match its canonical order side",
      context: {
        purpose,
        expectedSide: expectedSide ?? null,
        receivedSide: order?.side ?? null,
      },
    })
  }
}

function rejectLprCycleIdentity({ ownership } = {}) {
  if (ownership.cycleId !== undefined) {
    throw ownershipError({
      code: "HARVESTER_CG_SUBMISSION_CYCLE_ID_FORBIDDEN",
      message: "Conservative submission ownership must not contain an LPR cycleId",
      context: { strategyId: ownership.strategyId },
    })
  }
}

export function validateConservativeSubmissionOwnership({ order, purpose, ownership } = {}) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw ownershipError({
      code: "HARVESTER_CG_SUBMISSION_OWNERSHIP_REQUIRED",
      message: "Conservative submission requires explicit strategy and Position ownership",
      context: { purpose },
    })
  }
  validateStrategyIdentity({ ownership })
  validateSubmissionPurpose({
    purpose,
    ownership,
  })
  validateOrderSide({
    order,
    purpose,
  })
  rejectLprCycleIdentity({ ownership })
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    positionId: requireIdentifier({
      value: ownership.positionId,
      field: "positionId",
    }),
    purpose,
  })
}
