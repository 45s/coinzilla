import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

const PURPOSE_SIDES = Object.freeze({
  CONSERVATIVE_BUY: "BUY",
  CONSERVATIVE_SELL: "SELL",
  RECOVERY_SELL: "SELL",
})

function requireIdentifier({ value, field } = {}) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 256) {
    throw new TypeError(`Conservative submission ownership requires a valid ${field}`)
  }
  return value.trim()
}

export function validateConservativeSubmissionOwnership({ order, purpose, ownership } = {}) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw new TypeError("Conservative submission requires explicit strategy and Position ownership")
  }
  if (ownership.strategyId !== StrategyId.COIN_GRABBER) {
    throw new TypeError(`Conservative submission ownership strategyId must be ${StrategyId.COIN_GRABBER}; received ${ownership.strategyId ?? "missing"}`)
  }
  if (ownership.purpose !== purpose) {
    throw new TypeError(`Conservative submission ownership purpose must match ${purpose}; received ${ownership.purpose ?? "missing"}`)
  }
  const expectedSide = PURPOSE_SIDES[purpose]
  if (!expectedSide || order?.side !== expectedSide) {
    throw new TypeError("Conservative submission purpose must match its canonical order side")
  }
  if (ownership.cycleId !== undefined) {
    throw new TypeError("Conservative submission ownership must not contain an LPR cycleId")
  }
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    positionId: requireIdentifier({
      value: ownership.positionId,
      field: "positionId",
    }),
    purpose,
  })
}
