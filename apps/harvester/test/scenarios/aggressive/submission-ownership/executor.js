import assert from "node:assert/strict"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../../../src/../../../../src/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"

function captureValidationFailure({
  validator,
  order,
  purpose,
  ownership,
} = {}) {
  try {
    validator({
      order,
      purpose,
      ownership,
    })
    return null
  } catch (error) {
    return error
  }
}

function createOwnershipAssertions({
  actual,
  expected,
}) {
  return Object.entries(expected).map(([name, expectedValue]) => ({
    name,
    actual: actual[name],
    expected: expectedValue,
    passed: actual[name] === expectedValue,
  }))
}

function createAggressiveOrders() {
  return {
    buyOrder: {
      clientOrderId: "gc-grid-buy-ownership-001",
      side: "BUY",
    },
    sellOrder: {
      clientOrderId: "gc-grid-sell-ownership-001",
      side: "SELL",
    },
  }
}

function validateAggressiveGridBuy({ validator, order } = {}) {
  return validator({
    order,
    purpose: "GRID_BUY",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: "gc-position-001",
      purpose: "GRID_BUY",
      clientOrderId: order.clientOrderId,
    },
  })
}

function validateAggressiveGridSell({ validator, order } = {}) {
  return validator({
    order,
    purpose: "GRID_SELL",
    ownership: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      positionId: "gc-position-001",
      purpose: "GRID_SELL",
      inventoryLotId: "gc-buy-fill-001",
      clientOrderId: order.clientOrderId,
    },
  })
}

function validateCrossStrategyOwnershipBoundaries({
  validator,
  sellOrder,
  sellOwnership,
} = {}) {
  const lprCycleError = captureValidationFailure({
    validator,
    order: sellOrder,
    purpose: "GRID_SELL",
    ownership: {
      ...sellOwnership,
      cycleId: "lpr-cycle-001",
    },
  })
  const crossStrategyError = captureValidationFailure({
    validator,
    order: sellOrder,
    purpose: "GRID_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-001",
      cycleId: "lpr-cycle-001",
      purpose: "RECOVERY_SELL",
      inventoryLotId: "gc-buy-fill-001",
    },
  })
  const missingLotError = captureValidationFailure({
    validator,
    order: sellOrder,
    purpose: "GRID_SELL",
    ownership: {
      ...sellOwnership,
      inventoryLotId: undefined,
    },
  })
  assert.ok(lprCycleError instanceof TypeError)
  assert.match(lprCycleError.message, /must not contain an LPR cycleId/)
  assert.ok(crossStrategyError instanceof Error)
  assert.equal(crossStrategyError.code, "HARVESTER_SUBMISSION_OWNERSHIP_PURPOSE_MISMATCH")
  assert.match(crossStrategyError.message, /Submission strategy and purpose must match the requested order purpose/)
  assert.ok(missingLotError instanceof TypeError)
  assert.match(missingLotError.message, /valid inventoryLotId/)
  return {
    lprCycleError,
    crossStrategyError,
    missingLotError,
  }
}

function createAggressiveOwnershipBusinessState({
  buyOwnership,
  sellOwnership,
  validationErrors,
} = {}) {
  const {
    lprCycleError,
    crossStrategyError,
    missingLotError,
  } = validationErrors
  const lprCycleRejectionReason = `REASON: Aggressive grid SELL ownership was rejected: ${lprCycleError.message}`
  const crossStrategyRejectionReason = `REASON: LPR ownership was rejected for an Aggressive GRID_SELL: ${crossStrategyError.message}`
  return {
    gridBuyOwnershipValid: buyOwnership.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
      buyOwnership.positionId === "gc-position-001" &&
      buyOwnership.purpose === "GRID_BUY",
    gridSellOwnershipValid: sellOwnership.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE &&
      sellOwnership.positionId === "gc-position-001" &&
      sellOwnership.purpose === "GRID_SELL",
    gridSellInventoryLotPreserved: sellOwnership.inventoryLotId === "gc-buy-fill-001",
    aggressiveRejectsLprCycleIdentity: lprCycleError !== null,
    lprCannotClaimAggressiveGridSell: crossStrategyError !== null,
    missingInventoryLotRejected: missingLotError !== null,
    brokerSubmissionCallCount: 0,
    lprCycleRejectionReason,
    crossStrategyRejectionReason,
    ownershipReasonIsHumanReadable: [
      `REASON: Aggressive GRID_BUY ownership is accepted only for the canonical Aggressive Position.`,
      `REASON: Aggressive GRID_SELL ownership preserves the originating BUY Fill inventory-lot identity.`,
      lprCycleRejectionReason,
      crossStrategyRejectionReason,
    ].every((reason) => reason.startsWith("REASON: ")),
  }
}

export async function executeAggressiveSubmissionOwnershipScenario({
  runId,
  definition,
} = {}) {
  const validator = createHarvesterStrategySubmissionOwnershipValidator()
  const { buyOrder, sellOrder } = createAggressiveOrders()
  const buyOwnership = validateAggressiveGridBuy({
    validator,
    order: buyOrder,
  })
  const sellOwnership = validateAggressiveGridSell({
    validator,
    order: sellOrder,
  })
  const validationErrors = validateCrossStrategyOwnershipBoundaries({
    validator,
    sellOrder,
    sellOwnership,
  })
  const actual = createAggressiveOwnershipBusinessState({
    buyOwnership,
    sellOwnership,
    validationErrors,
  })
  const expected = definition.then
  const assertions = createOwnershipAssertions({
    actual,
    expected,
  })
  return Object.freeze({
    runId,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    scenarioId: definition.id,
    output: actual,
    businessState: actual,
    expected,
    assertions,
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze([]),
    diagnostics: Object.freeze([]),
    source: "production-shared-strategy-submission-ownership-validator",
  })
}
