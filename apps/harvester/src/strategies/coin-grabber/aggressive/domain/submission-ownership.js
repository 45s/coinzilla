import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

const PURPOSE_SIDES = Object.freeze({
  GRID_BUY: "BUY",
  GRID_SELL: "SELL",
})

function requireIdentifier({ value, field } = {}) {
  if (typeof value !== "string" || !value.trim() || value.length > 256) {
    throw new TypeError(`Aggressive submission ownership requires a valid ${field}`)
  }
  return value.trim()
}

/** Validate the Aggressive grid's market-Position and originating inventory-lot ownership. */
export function validateAggressiveSubmissionOwnership({ order, purpose, ownership } = {}) {
  if (!ownership || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw new TypeError("Aggressive submission requires explicit strategy and Position ownership")
  }
  if (ownership.strategyId !== StrategyId.COIN_GRABBER_AGGRESSIVE || ownership.purpose !== purpose) {
    throw new TypeError("Aggressive submission strategy and purpose must match its canonical ownership")
  }
  const expectedSide = PURPOSE_SIDES[purpose]
  if (!expectedSide || order?.side !== expectedSide) {
    throw new TypeError("Aggressive submission purpose must match its canonical order side")
  }
  if (ownership.cycleId !== undefined) {
    throw new TypeError("Aggressive submission ownership must not contain an LPR cycleId")
  }
  const normalized = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: requireIdentifier({
      value: ownership.positionId,
      field: "positionId",
    }),
    purpose,
  }
  if (purpose === "GRID_SELL") {
    normalized.inventoryLotId = requireIdentifier({
      value: ownership.inventoryLotId,
      field: "inventoryLotId",
    })
  } else if (ownership.inventoryLotId !== undefined) {
    throw new TypeError("Aggressive GRID_BUY ownership must not contain an originating inventoryLotId")
  }
  return Object.freeze(normalized)
}
