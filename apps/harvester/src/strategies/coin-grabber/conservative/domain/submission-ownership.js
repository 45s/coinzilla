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
