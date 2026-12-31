import { addDecimal, assertDecimalString, compareDecimal, multiplyDecimal, subtractDecimal, toResult } from "@coinzilla/utils"

function assertNonNegativeDecimal({ value, field } = {}) {
  assertDecimalString({ value,
field })
  if (compareDecimal({ left: value,
right: "0" }) < 0) {
    throw new RangeError(`${field  } must be non-negative`)
  }
}

function assertAllocationInventoryConsistency({
  activeBaseQuantity,
  accountTrackedBaseBalance,
  accountCommittedBase,
  committedBase,
  committedQuote,
  accountCommittedQuote,
} = {}) {
  if (compareDecimal({ left: activeBaseQuantity,
right: accountTrackedBaseBalance }) > 0) {
    throw new RangeError("activeBaseQuantity cannot exceed total tracked base balance")
  }
  if (compareDecimal({ left: accountCommittedBase,
right: accountTrackedBaseBalance }) > 0) {
    throw new RangeError("committedBaseBalance cannot exceed total tracked base balance")
  }
  if (compareDecimal({ left: committedBase,
right: activeBaseQuantity }) > 0) {
    throw new RangeError("committedBase cannot exceed activeBaseQuantity")
  }
  if (compareDecimal({ left: committedQuote,
right: accountCommittedQuote }) > 0) {
    throw new RangeError("committedQuote cannot exceed committedQuoteBalance")
  }
  if (compareDecimal({ left: committedBase,
right: accountCommittedBase }) > 0) {
    throw new RangeError("committedBase cannot exceed committedBaseBalance")
  }
}

function assertAllocationContextBalances({
  values,
  quoteCashFlow,
  activeBaseQuantity,
  portfolioBaseBalance,
  additionalTrackedBaseBalance,
  accountCommittedBase,
  committedBase,
  committedQuote,
  accountCommittedQuote,
}) {
  for (const [field, value] of Object.entries(values)) {
    assertNonNegativeDecimal({
      value,
      field,
    })
  }
  assertDecimalString({
    value: quoteCashFlow,
    field: "quoteCashFlow",
  })
  assertAllocationInventoryConsistency({
    activeBaseQuantity,
    accountTrackedBaseBalance: addDecimal({
      left: portfolioBaseBalance,
      right: additionalTrackedBaseBalance,
    }),
    accountCommittedBase,
    committedBase,
    committedQuote,
    accountCommittedQuote,
  })
}

function createAllocationContextValues(options) {
  const accountCommittedQuote = options.committedQuoteBalance ?? options.committedQuote
  const accountCommittedBase = options.committedBaseBalance ?? options.committedBase
  return {
    accountCommittedQuote,
    accountCommittedBase,
    values: {
      quoteFreeBalance: options.quoteFreeBalance,
      baseFreeBalance: options.baseFreeBalance,
      activeBaseQuantity: options.activeBaseQuantity,
      portfolioBaseBalance: options.portfolioBaseBalance,
      portfolioBaseBalanceBaseline: options.portfolioBaseBalanceBaseline,
      additionalTrackedBaseBalance: options.additionalTrackedBaseBalance,
      additionalTrackedBaseBalanceBaseline: options.additionalTrackedBaseBalanceBaseline,
      outstandingRecoveryAmount: options.outstandingRecoveryAmount,
      committedQuote: options.committedQuote,
      committedQuoteBalance: accountCommittedQuote,
      committedQuoteBalanceBaseline: options.committedQuoteBalanceBaseline,
      committedBase: options.committedBase,
      committedBaseBalance: accountCommittedBase,
      committedBaseBalanceBaseline: options.committedBaseBalanceBaseline,
      investmentLimit: options.investmentLimit,
    },
  }
}

function createAllocationContext(options = {}) {
  const {
    actions,
    quoteFreeBalance,
    baseFreeBalance,
    quoteCashFlow,
    activeBaseQuantity,
    portfolioBaseBalance,
    portfolioBaseBalanceBaseline = "0",
    additionalTrackedBaseBalance = "0",
    additionalTrackedBaseBalanceBaseline = "0",
    outstandingRecoveryAmount,
    committedQuote,
    committedQuoteBalanceBaseline = "0",
    committedBase,
    committedBaseBalanceBaseline = "0",
    investmentLimit,
  } = options
  if (!Array.isArray(actions)) {
    throw new TypeError("actions must be an array")
  }
  const { accountCommittedQuote, accountCommittedBase, values } = createAllocationContextValues({
    ...options,
    portfolioBaseBalanceBaseline,
    additionalTrackedBaseBalance,
    additionalTrackedBaseBalanceBaseline,
    committedQuoteBalanceBaseline,
    committedBaseBalanceBaseline,
  })
  assertAllocationContextBalances({
    values,
    quoteCashFlow,
    activeBaseQuantity,
    portfolioBaseBalance,
    additionalTrackedBaseBalance,
    accountCommittedBase,
    committedBase,
    committedQuote,
    accountCommittedQuote,
  })
  return {
    actions,
    quoteFreeBalance,
    baseFreeBalance,
    quoteCashFlow,
    activeBaseQuantity,
    portfolioBaseBalance,
    portfolioBaseBalanceBaseline,
    additionalTrackedBaseBalance,
    additionalTrackedBaseBalanceBaseline,
    outstandingRecoveryAmount,
    committedQuote,
    accountCommittedQuote,
    committedQuoteBalanceBaseline,
    committedBase,
    accountCommittedBase,
    committedBaseBalanceBaseline,
    investmentLimit,
  }
}

function createInitialAllocationState(context) {
  return {
    remainingQuoteBalance: subtractDecimal({
      left: addDecimal({
        left: context.quoteFreeBalance,
        right: context.quoteCashFlow,
      }),
      right: subtractDecimal({
        left: context.accountCommittedQuote,
        right: context.committedQuoteBalanceBaseline,
      }),
    }),
    remainingBaseBalance: subtractDecimal({
      left: addDecimal({
        left: context.baseFreeBalance,
        right: addDecimal({
          left: subtractDecimal({
            left: context.portfolioBaseBalance,
            right: context.portfolioBaseBalanceBaseline,
          }),
          right: subtractDecimal({
            left: context.additionalTrackedBaseBalance,
            right: context.additionalTrackedBaseBalanceBaseline,
          }),
        }),
      }),
      right: subtractDecimal({
        left: context.accountCommittedBase,
        right: context.committedBaseBalanceBaseline,
      }),
    }),
    remainingActiveBase: subtractDecimal({
      left: context.activeBaseQuantity,
      right: context.committedBase,
    }),
    remainingInvestment: subtractDecimal({
      left: context.investmentLimit,
      right: addDecimal({
        left: context.outstandingRecoveryAmount,
        right: context.committedQuote,
      }),
    }),
  }
}

function calculateBuyQuoteCommitment({ action }) {
  const notional = multiplyDecimal({
    left: action.price,
    right: action.quantity,
  })
  const quoteFeeRate = action.quoteFeeRate ?? "0"
  assertDecimalString({
    value: quoteFeeRate,
    field: "action.quoteFeeRate",
  })
  if (compareDecimal({
    left: quoteFeeRate,
    right: "0",
  }) < 0 || compareDecimal({
    left: quoteFeeRate,
    right: "1",
  }) >= 0) {
    throw new RangeError("Strategy BUY quoteFeeRate must be in the range [0, 1)")
  }
  return addDecimal({
    left: notional,
    right: multiplyDecimal({
      left: notional,
      right: quoteFeeRate,
    }),
  })
}

function applyAllocationAction({ action, state } = {}) {
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    throw new TypeError("Each strategy action must be an object")
  }
  assertDecimalString({ value: action.quantity,
field: "action.quantity" })
  if (compareDecimal({ left: action.quantity,
right: "0" }) <= 0) {
    throw new RangeError("Strategy action quantity must be positive")
  }

  if (action.side === "BUY") {
    assertDecimalString({ value: action.price,
field: "action.price" })
    if (compareDecimal({ left: action.price,
right: "0" }) <= 0) {
      throw new RangeError("Strategy BUY price must be positive")
    }
    const requiredQuote = calculateBuyQuoteCommitment({
      action,
    })
    if (compareDecimal({ left: requiredQuote,
right: state.remainingQuoteBalance }) > 0) {
      return "INSUFFICIENT_QUOTE_BALANCE"
    }
    if (compareDecimal({ left: requiredQuote,
right: state.remainingInvestment }) > 0) {
      return "PAIR_INVESTMENT_LIMIT"
    }
    state.remainingQuoteBalance = subtractDecimal({
      left: state.remainingQuoteBalance,
      right: requiredQuote,
    })
    state.remainingInvestment = subtractDecimal({
      left: state.remainingInvestment,
      right: requiredQuote,
    })
    return undefined
  }

  if (action.side !== "SELL") {
    throw new TypeError("Strategy action side must be BUY or SELL")
  }
  if (compareDecimal({ left: action.quantity,
right: state.remainingBaseBalance }) > 0) {
    throw new RangeError("Strategy SELL quantity exceeds available free base balance after commitments")
  }
  if (compareDecimal({ left: action.quantity,
right: state.remainingActiveBase }) > 0) {
    throw new RangeError("Strategy SELL quantity exceeds Harvester-owned active inventory after commitments")
  }
  state.remainingBaseBalance = subtractDecimal({
    left: state.remainingBaseBalance,
    right: action.quantity,
  })
  state.remainingActiveBase = subtractDecimal({
    left: state.remainingActiveBase,
    right: action.quantity,
  })
  return undefined
}

function allocateActions({ actions, state } = {}) {
  const executableActions = []
  const deferredActions = []
  for (const action of actions) {
    const deferredReason = applyAllocationAction({ action,
state })
    if (deferredReason) {
      deferredActions.push(Object.freeze({ action,
reason: deferredReason }))
    } else {
      executableActions.push(action)
    }
  }
  return { executableActions,
deferredActions }
}

/**
 * Allocate a strategy decision against the remaining account and pair budgets.
 * Exchange free balances are point-in-time values, so only current-minus-snapshot
 * deltas for Portfolio inventory, separately tracked Spot inventory, and active
 * order commitments adjust them. This prevents pre-snapshot locks from being
 * subtracted twice while reserving orders created after the snapshot.
 *
 * @param {object} options Account, Portfolio, additional Spot allocation and reservation inputs.
 * @returns {object} Executable/deferred actions and remaining account/pair budgets.
 */
export function allocateOrderCommitments(options = {}) {
  try {
    const context = createAllocationContext(options)
    const state = createInitialAllocationState(context)
    const { executableActions, deferredActions } = allocateActions({
      actions: context.actions,
      state,
    })
    return toResult({
      data: Object.freeze({
        executableActions: Object.freeze(executableActions),
        deferredActions: Object.freeze(deferredActions),
        remainingQuoteBalance: state.remainingQuoteBalance,
        remainingBaseBalance: state.remainingBaseBalance,
        remainingActiveBase: state.remainingActiveBase,
        remainingInvestment: state.remainingInvestment,
      }),
    })
  } catch (error) {
    return toResult({ error })
  }
}
