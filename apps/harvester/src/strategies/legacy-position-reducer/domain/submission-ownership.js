import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  LegacyPositionReducerTransitionError,
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
} from "./transition-error.js"

const PURPOSE_SIDES = Object.freeze({
  RECOVERY_BUY: "BUY",
  RECOVERY_SELL: "SELL",
})

function ownershipError({ message, field, value } = {}) {
  return new LegacyPositionReducerTransitionError({
    message,
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_OWNERSHIP_INVALID,
    stage: "LPR_ORDER_SUBMISSION_OWNERSHIP_VALIDATION",
    operation: "validateLegacyPositionReducerSubmissionOwnership",
    context: {
      ...(field ? { field } : {}),
      ...(typeof value === "string" || typeof value === "number" ? { value } : {}),
      ...(field === "strategyId" && typeof value === "string"
        ? { strategyId: value }
        : {}),
    },
  })
}

function requireIdentifier({ value, field } = {}) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 256) {
    throw ownershipError({
      message: `Legacy Position Reducer submission ownership requires a valid ${field}`,
      field,
    })
  }
  return value.trim()
}

function assertOwnershipObject({ ownership }) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw ownershipError({
      message: "LPR submission requires explicit strategy, Position and cycle ownership",
      field: "ownership",
    })
  }
}

function assertOwnershipStrategy({ ownership }) {
  if (ownership.strategyId !== StrategyId.LEGACY_POSITION_REDUCER) {
    throw ownershipError({
      message: `LPR submission ownership strategyId must be ${StrategyId.LEGACY_POSITION_REDUCER}; received ${ownership.strategyId ?? "missing"}`,
      field: "strategyId",
      value: ownership.strategyId ?? "missing",
    })
  }
}

function assertOwnershipPurpose({ ownership, purpose }) {
  if (ownership.purpose !== purpose) {
    throw ownershipError({
      message: `LPR submission ownership purpose must match ${purpose}; received ${ownership.purpose ?? "missing"}`,
      field: "purpose",
      value: ownership.purpose ?? "missing",
    })
  }
}

function assertOwnershipSide({ order, purpose }) {
  const expectedSide = PURPOSE_SIDES[purpose]
  if (!expectedSide || order?.side !== expectedSide) {
    throw ownershipError({
      message: "Legacy Position Reducer submission purpose must match its canonical order side",
      field: "side",
      value: order?.side ?? "missing",
    })
  }
}

export function validateLegacyPositionReducerSubmissionOwnership({
  order,
  purpose,
  ownership,
} = {}) {
  assertOwnershipObject({ ownership })
  assertOwnershipStrategy({ ownership })
  assertOwnershipPurpose({
    ownership,
    purpose,
  })
  assertOwnershipSide({
    order,
    purpose,
  })

  return Object.freeze({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: requireIdentifier({
      value: ownership.positionId,
      field: "positionId",
    }),
    purpose,
    cycleId: requireIdentifier({
      value: ownership.cycleId,
      field: "cycleId",
    }),
  })
}
