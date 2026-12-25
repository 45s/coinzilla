import { StrategyId } from "../../../shared/domain/strategy-ids.js"

const PURPOSE_SIDES = Object.freeze({
  RECOVERY_BUY: "BUY",
  RECOVERY_SELL: "SELL",
})

function requireIdentifier({ value, field } = {}) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 256) {
    throw new TypeError(`Legacy Position Reducer submission ownership requires a valid ${field}`)
  }
  return value.trim()
}

export function validateLegacyPositionReducerSubmissionOwnership({ order, purpose, ownership } = {}) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw new TypeError("LPR submission requires explicit strategy, Position and cycle ownership")
  }
  if (ownership.strategyId !== StrategyId.LEGACY_POSITION_REDUCER) {
    throw new TypeError(`LPR submission ownership strategyId must be ${StrategyId.LEGACY_POSITION_REDUCER}; received ${ownership.strategyId ?? "missing"}`)
  }
  if (ownership.purpose !== purpose) {
    throw new TypeError(`LPR submission ownership purpose must match ${purpose}; received ${ownership.purpose ?? "missing"}`)
  }
  const expectedSide = PURPOSE_SIDES[purpose]
  if (!expectedSide || order?.side !== expectedSide) {
    throw new TypeError("Legacy Position Reducer submission purpose must match its canonical order side")
  }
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
