import { assertDecimalString, compareDecimal, multiplyDecimal } from "@coinzilla/utils"

export const AGGRESSIVE_MODES = Object.freeze({
  GRID: "GRID",
  RECOVERY: "RECOVERY",
})

/**
 * Resolve the Aggressive grid/recovery mode from confirmed active BUY cost basis.
 *
 * Recovery is sticky: once entered, only an authoritative completed recovery
 * cycle can return the strategy to grid mode. Market valuation is deliberately
 * absent from this calculation.
 *
 * @param {object} input
 * @param {string} [input.currentMode] Previously accepted mode.
 * @param {string} input.activeBuyCostBasis Confirmed BUY cost basis of active inventory.
 * @param {string|number} input.investmentBudget Configured pair quote budget.
 * @param {boolean} [input.recoveryCycleCompleted] Authoritative completion signal.
 * @returns {Readonly<{mode: string, threshold: string, enteredRecovery: boolean, resumedGrid: boolean}>}
 */
export function resolveAggressiveMode({
  currentMode = AGGRESSIVE_MODES.GRID,
  activeBuyCostBasis,
  investmentBudget,
  recoveryCycleCompleted = false,
} = {}) {
  if (!Object.values(AGGRESSIVE_MODES).includes(currentMode)) {
    throw new TypeError("Aggressive mode must be GRID or RECOVERY")
  }
  if (typeof recoveryCycleCompleted !== "boolean") {
    throw new TypeError("Aggressive recoveryCycleCompleted must be a boolean")
  }

  assertDecimalString({
    value: activeBuyCostBasis,
    field: "Aggressive activeBuyCostBasis",
  })
  const normalizedBudget = String(investmentBudget)
  assertDecimalString({
    value: normalizedBudget,
    field: "Aggressive investmentBudget",
  })
  if (compareDecimal({
    left: activeBuyCostBasis,
    right: "0",
  }) < 0) {
    throw new RangeError("Aggressive active BUY cost basis cannot be negative")
  }
  if (compareDecimal({
    left: normalizedBudget,
    right: "0",
  }) <= 0) {
    throw new RangeError("Aggressive investment budget must be greater than zero")
  }

  const threshold = multiplyDecimal({
    left: normalizedBudget,
    right: "0.5",
  })
  let mode = currentMode
  if (currentMode === AGGRESSIVE_MODES.RECOVERY) {
    if (recoveryCycleCompleted) {
      mode = AGGRESSIVE_MODES.GRID
    }
  } else if (compareDecimal({
    left: activeBuyCostBasis,
    right: threshold,
  }) > 0) {
    mode = AGGRESSIVE_MODES.RECOVERY
  }

  return Object.freeze({
    mode,
    threshold,
    enteredRecovery: currentMode === AGGRESSIVE_MODES.GRID &&
      mode === AGGRESSIVE_MODES.RECOVERY,
    resumedGrid: currentMode === AGGRESSIVE_MODES.RECOVERY &&
      mode === AGGRESSIVE_MODES.GRID,
  })
}
