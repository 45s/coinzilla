import { SystemCustomError } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

const PURPOSE_SIDES = Object.freeze({
  GRID_BUY: "BUY",
  GRID_SELL: "SELL",
})

export class GridSubmissionOwnershipError extends SystemCustomError {
  constructor({ code,
  message,
  context = {},
  cause } = {}) {
    super(message,
    {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

function createOwnershipError({ code,
message,
context = {} } = {}) {
  return new GridSubmissionOwnershipError({
    code,
    message,
    context,
  })
}

function validateOwnershipShape({
    ownership,
    purpose,
  }) {
  if (ownership === null || typeof ownership !== "object" || Array.isArray(ownership)) {
    throw createOwnershipError({
      code: "HARVESTER_GRID_SUBMISSION_OWNERSHIP_REQUIRED",
      message: "Grid submission requires explicit settings ownership",
      context: { purpose },
    })
  }
}

function validateStrategyId(ownership) {
  if (ownership.strategyId !== StrategyId.GRID) {
    throw createOwnershipError({
      code: "HARVESTER_GRID_SUBMISSION_STRATEGY_MISMATCH",
      message: "Grid submission ownership strategyId must be grid",
      context: {
        expectedStrategyId: StrategyId.GRID,
        receivedStrategyId: ownership.strategyId ?? null,
      },
    })
  }
}

function validatePurposeAndSide({ order,
purpose,
ownership }) {
  const expectedSide = PURPOSE_SIDES[purpose]
  if (ownership.purpose !== purpose || !expectedSide || order?.side !== expectedSide) {
    throw createOwnershipError({
      code: "HARVESTER_GRID_SUBMISSION_PURPOSE_MISMATCH",
      message: "Grid submission purpose must match the canonical order side",
      context: {
        purpose,
        expectedSide: expectedSide ?? null,
        receivedSide: order?.side ?? null,
      },
    })
  }
}

function requireSettingsId(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 256) {
    throw createOwnershipError({
      code: "HARVESTER_GRID_SETTINGS_ID_INVALID",
      message: "Grid submission ownership requires a valid settingsId",
    })
  }
  return value.trim()
}

export function validateGridSubmissionOwnership({ order,
purpose,
ownership } = {}) {
  if (order?.type !== "LIMIT") {
    throw createOwnershipError({
      code: "HARVESTER_GRID_ORDER_TYPE_INVALID",
      message: "Grid only submits LIMIT orders",
    })
  }
  validateOwnershipShape({
    ownership,
    purpose,
  })
  validateStrategyId(ownership)
  validatePurposeAndSide({
    order,
    purpose,
    ownership,
  })
  if (ownership.cycleId !== undefined || ownership.inventoryLotId !== undefined) {
    throw createOwnershipError({
      code: "HARVESTER_GRID_SUBMISSION_FOREIGN_OWNERSHIP_FORBIDDEN",
      message: "Grid submission ownership cannot contain CG or LPR position identifiers",
    })
  }
  return Object.freeze({
    strategyId: StrategyId.GRID,
    positionId: requireSettingsId(ownership.positionId),
    purpose,
  })
}
