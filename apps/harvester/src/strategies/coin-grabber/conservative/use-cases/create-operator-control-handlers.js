import { toResult } from "@coinzilla/utils"
import { VOLATILITY_PROTECTION_MODES } from "../../../../domain/market/volatility-protection-state.js"
import { OperatorBuyCancellationIncompleteError } from "../../../../use-cases/errors/operator-buy-cancellation-incomplete-error.js"
import { getConservativeOwnedActiveOrders } from "./create-strategy-safety-pause-workflow.js"
import { isOperatorBuyPauseActive } from "./create-operator-market-snapshots.js"

function createOperatorMarketPauseHandler({ state, pairs, runTransition } = {}) {
  return ({ symbol, beforeApply } = {}) => runTransition({
    task: async () => {
      if (typeof symbol !== "string" || !Object.hasOwn(pairs, symbol)) {
        const error = new TypeError("Operator pause requires a configured market symbol")
        error.code = "INVALID_OPERATOR_MARKET"
        return toResult({ error })
      }
      if (state.operatorPausedMarkets.has(symbol)) {
        return toResult({ data: { symbol,
paused: true,
alreadyPaused: true,
durable: typeof beforeApply === "function" } })
      }
      let durable = false
      if (typeof beforeApply === "function") {
        let committed
        try {
          committed = await beforeApply({ symbol,
action: "PAUSE" })
        } catch (error) {
          return toResult({ error })
        }
        if (committed?.ok !== true || committed?.data?.durable !== true) {
          return committed?.ok === false
            ? committed
            : toResult({ error: new Error("Operator pause fact was not durably committed") })
        }
        durable = true
      } else {
        // TEMPORARY: with restart recovery disabled, CC pause is process-local only.
      }
      state.operatorPausedMarkets.add(symbol)
      return toResult({ data: { symbol,
paused: true,
alreadyPaused: false,
durable } })
    },
  })
}

function isOperatorResumeBlocked({ state, symbol, volatilityProtectionEnabled, hasPendingRecoveryManagedCancellation }) {
  const volatilityState = state.volatilityProtection.get(symbol)
  const volatilityBlocked = volatilityProtectionEnabled &&
    volatilityState !== undefined &&
    volatilityState.mode !== VOLATILITY_PROTECTION_MODES.NORMAL
  return state.paused.has(symbol) ||
    state.durablePausedMarkets.has(symbol) ||
    state.recoveryManagedPausedMarkets.has(symbol) ||
    state.replacementIntents.has(symbol) ||
    state.trailingBuyRepriceIntents.has(symbol) ||
    hasPendingRecoveryManagedCancellation({ symbol }) ||
    volatilityBlocked
}

function createOperatorMarketResumeHandler({
  state,
  pairs,
  volatilityProtectionEnabled,
  hasPendingRecoveryManagedCancellation,
  runTransition,
} = {}) {
  return ({ symbol, beforeApply } = {}) => runTransition({
    task: async () => {
      if (typeof symbol !== "string" || !Object.hasOwn(pairs, symbol)) {
        const error = new TypeError("Operator resume requires a configured market symbol")
        error.code = "INVALID_OPERATOR_MARKET"
        return toResult({ error })
      }
      if (isOperatorResumeBlocked({
        state,
        symbol,
        volatilityProtectionEnabled,
        hasPendingRecoveryManagedCancellation,
      })) {
        const error = new Error("Market cannot be resumed while a safety or recovery blocker is active")
        error.code = "SAFETY_BLOCKER_ACTIVE"
        return toResult({ error })
      }
      if (!state.operatorPausedMarkets.has(symbol)) {
        return toResult({ data: { symbol,
resumed: false,
reason: "NOT_OPERATOR_PAUSED" } })
      }
      let durable = false
      if (typeof beforeApply === "function") {
        let committed
        try {
          committed = await beforeApply({ symbol,
action: "RESUME" })
        } catch (error) {
          return toResult({ error })
        }
        if (committed?.ok !== true || committed?.data?.durable !== true) {
          return committed?.ok === false
            ? committed
            : toResult({ error: new Error("Operator resume fact was not durably committed") })
        }
        durable = true
      } else {
        // TEMPORARY: with restart recovery disabled, CC resume is process-local only.
      }
      state.operatorPausedMarkets.delete(symbol)
      return toResult({ data: { symbol,
resumed: true,
durable } })
    },
  })
}

function getActiveOwnedBuyOrders({ state, symbol } = {}) {
  return getConservativeOwnedActiveOrders({
    state,
    symbol,
  }).filter((order) => order.side === "BUY")
}

function getOperatorBuyScopeError({ pairs, symbol, operation } = {}) {
  if (symbol === undefined || (typeof symbol === "string" && Object.hasOwn(pairs, symbol))) {
    return undefined
  }
  const error = new TypeError(`Operator BUY ${operation} requires a configured market symbol`)
  error.code = "INVALID_OPERATOR_MARKET"
  return error
}

async function commitOperatorBuyControlFact({ beforeApply, symbol, action, failureMessage } = {}) {
  if (typeof beforeApply !== "function") {
    return toResult({
      data: { durable: false },
    })
  }
  let committed
  try {
    committed = await beforeApply({
      ...(symbol === undefined ? {} : { symbol }),
      action,
    })
  } catch (error) {
    return toResult({ error })
  }
  if (committed?.ok !== true || committed?.data?.durable !== true) {
    return committed?.ok === false
      ? committed
      : toResult({ error: new Error(failureMessage) })
  }
  return committed
}

async function applyOperatorBuyPauseTransition({ state, pairs, symbol, beforeApply } = {}) {
  const scopeError = getOperatorBuyScopeError({
    pairs,
    symbol,
    operation: "pause",
  })
  if (scopeError) {
    return toResult({ error: scopeError })
  }
  const alreadyPaused = symbol === undefined
    ? state.operatorAllBuysPaused === true
    : state.operatorBuyPausedMarkets.has(symbol)
  if (!alreadyPaused) {
    const committed = await commitOperatorBuyControlFact({
      beforeApply,
      symbol,
      action: symbol === undefined ? "PAUSE_ALL_BUYS" : "PAUSE_BUYS",
      failureMessage: "Operator BUY pause fact was not durably committed",
    })
    if (!committed.ok) {
      return committed
    }
  }
  if (symbol === undefined) {
    state.operatorAllBuysPaused = true
  } else {
    state.operatorBuyPausedMarkets.add(symbol)
  }
  return toResult({
    data: {
      ...(symbol === undefined ? {} : { symbol }),
      paused: true,
      alreadyPaused,
      durable: !alreadyPaused && typeof beforeApply === "function",
    },
  })
}

function createOperatorBuyPauseHandler({ state, pairs, runTransition, cancelOwnedBuyOrders } = {}) {
  return async ({ symbol, beforeApply } = {}) => {
    const applied = await runTransition({
      task: () => applyOperatorBuyPauseTransition({
        state,
        pairs,
        symbol,
        beforeApply,
      }),
    })
    if (!applied?.ok) {
      return applied
    }

    let cancellation
    try {
      cancellation = await cancelOwnedBuyOrders({
        ...(symbol === undefined ? {} : { symbol }),
        reason: "OPERATOR_BUY_PAUSE",
        pauseOnFailure: false,
      })
    } catch (error) {
      cancellation = toResult({ error })
    }
    const unresolvedOrders = getActiveOwnedBuyOrders({
      state,
      symbol,
    })
    if (!cancellation?.ok || unresolvedOrders.length > 0) {
      return toResult({
        error: new OperatorBuyCancellationIncompleteError({
          symbol,
          unresolvedOrderCount: unresolvedOrders.length,
          cause: cancellation?.errors?.[0],
        }),
      })
    }
    return toResult({
      data: {
        ...applied.data,
        canceled: cancellation.data?.canceled ?? 0,
        reconciled: cancellation.data?.reconciled ?? 0,
        unresolved: 0,
      },
    })
  }
}

function isOperatorBuyPauseStillActive({ state, symbol } = {}) {
  if (symbol === undefined) {
    return state.operatorAllBuysPaused === true || state.operatorBuyPausedMarkets.size > 0
  }
  return isOperatorBuyPauseActive({
    state,
    symbol,
  })
}

async function applyOperatorBuyResumeTransition({ state, pairs, symbol, beforeApply } = {}) {
  const scopeError = getOperatorBuyScopeError({
    pairs,
    symbol,
    operation: "resume",
  })
  if (scopeError) {
    return toResult({ error: scopeError })
  }
  const paused = symbol === undefined
    ? state.operatorAllBuysPaused === true
    : state.operatorBuyPausedMarkets.has(symbol)
  if (!paused) {
    return toResult({
      data: {
        ...(symbol === undefined ? {} : { symbol }),
        resumed: false,
        stillPaused: isOperatorBuyPauseStillActive({
          state,
          symbol,
        }),
        reason: "NOT_OPERATOR_BUY_PAUSED",
      },
    })
  }
  const committed = await commitOperatorBuyControlFact({
    beforeApply,
    symbol,
    action: symbol === undefined ? "RESUME_ALL_BUYS" : "RESUME_BUYS",
    failureMessage: "Operator BUY resume fact was not durably committed",
  })
  if (!committed.ok) {
    return committed
  }
  if (symbol === undefined) {
    state.operatorAllBuysPaused = false
  } else {
    state.operatorBuyPausedMarkets.delete(symbol)
  }
  return toResult({
    data: {
      ...(symbol === undefined ? {} : { symbol }),
      resumed: true,
      stillPaused: isOperatorBuyPauseStillActive({
        state,
        symbol,
      }),
      durable: typeof beforeApply === "function",
    },
  })
}

function createOperatorBuyResumeHandler({ state, pairs, runTransition } = {}) {
  return ({ symbol, beforeApply } = {}) => runTransition({
    task: () => applyOperatorBuyResumeTransition({
      state,
      pairs,
      symbol,
      beforeApply,
    }),
  })
}


export function createConservativeOperatorControlHandlers({
  state,
  pairs,
  runTransition,
  volatilityProtectionEnabled,
  hasPendingRecoveryManagedCancellation,
  cancelOwnedBuyOrders,
} = {}) {
  return {
    pauseMarket: createOperatorMarketPauseHandler({
      state,
      pairs,
      runTransition,
    }),
    resumeMarket: createOperatorMarketResumeHandler({
      state,
      pairs,
      volatilityProtectionEnabled,
      hasPendingRecoveryManagedCancellation,
      runTransition,
    }),
    pauseBuys: createOperatorBuyPauseHandler({
      state,
      pairs,
      runTransition,
      cancelOwnedBuyOrders,
    }),
    resumeBuys: createOperatorBuyResumeHandler({
      state,
      pairs,
      runTransition,
    }),
  }
}
