import { randomUUID } from "node:crypto"
import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { AGGRESSIVE_ORDER_TYPES } from "../domain/fee-rate.js"
import {
  markAggressiveGridBuySubmitted,
  releaseAggressiveGridBuyReservation,
  reserveAggressiveGridBuy,
} from "../domain/grid-runtime-state.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
const RECONCILED_TERMINAL_ORDER_STATUSES = new Set([
  "CANCELED",
  "EXPIRED",
  "FILLED",
  "REJECTED",
])

function createAggressiveGridBuyIntents({ buyPlans, marketId } = {}) {
  return buyPlans.map((plan) => {
    const reservationId = randomUUID().replaceAll("-", "")
    return {
      reservation: {
        reservationId,
        level: plan.level,
        quoteCommitment: plan.quoteCommitment,
      },
      action: {
        clientOrderId: reservationId,
        side: "BUY",
        type: AGGRESSIVE_ORDER_TYPES.LIMIT,
        price: plan.price,
        quantity: plan.quantity,
        quoteFeeRate: plan.quoteFeeRate,
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
        positionId: `${StrategyId.COIN_GRABBER_AGGRESSIVE}:${marketId}`,
        purpose: "GRID_BUY",
      },
    }
  })
}

function getAcknowledgedAggressiveGridBuyOrder({
  reservationId,
  submissionResult,
  registry,
} = {}) {
  const submittedOrder = submissionResult?.data?.submittedOrders?.find((order) =>
    order.clientOrderId === reservationId)
  return submittedOrder ?? registry?.getOrder?.({
    clientOrderId: reservationId,
  })
}

function isAggressiveGridBuySubmissionKnownNotSent({
  reservationId,
  submissionResult,
  submit,
} = {}) {
  if (submissionResult?.data?.deferred === true) {
    return true
  }
  return submissionResult?.ok === false &&
    typeof submit.isCurrentProcessClientOrderId === "function" &&
    submit.isCurrentProcessClientOrderId(reservationId) === false
}

function reconcileAggressiveGridBuyReservation({
  state,
  reservation,
  order,
  knownNotSent,
} = {}) {
  const existingReservation = state.buyReservations.find((item) =>
    item.reservationId === reservation.reservationId)
  if (order?.brokerOrderId) {
    if (!existingReservation) {
      const alreadyFilled = state.activeLots.some((lot) =>
        lot.reservationId === reservation.reservationId &&
        lot.brokerOrderId === order.brokerOrderId)
      if (alreadyFilled || RECONCILED_TERMINAL_ORDER_STATUSES.has(order.status)) {
        return state
      }
      throw createAggressiveStrategyError({
        code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_RESERVATION_MISSING,
        message: `REASON: Acknowledged Aggressive grid BUY ${reservation.reservationId} has no matching grid reservation; submission ownership must be reconciled before any further order.`,
        context: { reservationId: reservation.reservationId },
      })
    }
    return markAggressiveGridBuySubmitted({
      state,
      reservationId: reservation.reservationId,
      brokerOrderId: order.brokerOrderId,
    })
  }
  if (knownNotSent && existingReservation) {
    return releaseAggressiveGridBuyReservation({
      state,
      reservationId: reservation.reservationId,
      terminalOutcome: "NOT_SENT",
      fillReconciled: true,
    })
  }
  return state
}

function reconcileAggressiveGridBuyIntent({
  state,
  intent,
  submissionResult,
  submit,
  registry,
} = {}) {
  const { reservationId } = intent.reservation
  const order = getAcknowledgedAggressiveGridBuyOrder({
    reservationId,
    submissionResult,
    registry,
  })
  return reconcileAggressiveGridBuyReservation({
    state,
    reservation: intent.reservation,
    order,
    knownNotSent: isAggressiveGridBuySubmissionKnownNotSent({
      reservationId,
      submissionResult,
      submit,
    }),
  })
}

function reconcileAggressiveGridBuySubmissions({
  state,
  intents,
  submissionResult,
  submit,
  registry,
} = {}) {
  let nextState = state
  for (const intent of intents) {
    nextState = reconcileAggressiveGridBuyIntent({
      state: nextState,
      intent,
      submissionResult,
      submit,
      registry,
    })
  }
  return nextState
}

function reserveAggressiveGridBuyReservations({ state, intents } = {}) {
  let nextState = state
  for (const intent of intents) {
    nextState = reserveAggressiveGridBuy({
      state: nextState,
      reservation: intent.reservation,
    })
  }
  return nextState
}

async function reserveAggressiveGridBuyIntents({
  transitionAggressiveGridState,
  marketId,
  gridDepth,
  intents,
} = {}) {
  return transitionAggressiveGridState({
    marketId,
    gridDepth,
    transition: (state) => reserveAggressiveGridBuyReservations({
      state,
      intents,
    }),
  })
}

async function reconcileAggressiveGridBuySubmissionResult({
  transitionAggressiveGridState,
  marketId,
  gridDepth,
  intents,
  submissionResult,
  submit,
  registry,
} = {}) {
  return transitionAggressiveGridState({
    marketId,
    gridDepth,
    transition: (state) => reconcileAggressiveGridBuySubmissions({
      state,
      intents,
      submissionResult,
      submit,
      registry,
    }),
  })
}

async function submitAggressiveGridBuyOrderIntents({
  submit,
  executableDecision,
  marketMetadata,
} = {}) {
  try {
    const result = await submit({
      decision: executableDecision,
      marketMetadata,
    })
    if (result && typeof result.ok === "boolean") {
      return result
    }
    return toResult({
      error: createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_SUBMISSION_RESULT_INVALID,
message: "REASON: Aggressive grid BUY submission returned an invalid result; no further order may be submitted until the submission boundary is reconciled." }),
    })
  } catch (error) {
    return toResult({ error })
  }
}

async function reconcileAggressiveGridBuySubmission({
  dependencies,
  marketId,
  pairConfig,
  symbol,
  intents,
  submissionResult,
} = {}) {
  try {
    await reconcileAggressiveGridBuySubmissionResult({
      transitionAggressiveGridState: dependencies.transitionAggressiveGridState,
      marketId,
      gridDepth: pairConfig.gridDepth,
      intents,
      submissionResult,
      submit: dependencies.submit,
      registry: dependencies.state.registry,
    })
  } catch (error) {
    await dependencies.pause?.({
      symbol,
      reason: "AGGRESSIVE_GRID_BUY_ACKNOWLEDGEMENT_RECONCILIATION_FAILED",
      explanation: `REASON: Aggressive grid BUY acknowledgement reconciliation failed; broker order identity is not safely reconciled. Pause ${symbol} until durable order state is repaired. Detail: ${error?.message ?? "unknown error"}`,
      error,
    })
    return toResult({ error })
  }
  return toResult({ data: { reconciled: true } })
}

function createAggressiveGridBuySubmissionResult({
  executableDecision,
  submissionResult,
  intents,
  blockers,
} = {}) {
  if (submissionResult.ok !== true) {
    return submissionResult
  }
  const submittedOrders = submissionResult.data?.submittedOrders ?? []
  const deferred = submissionResult.data?.deferred === true
  const everyOrderHasBrokerIdentity = submittedOrders.every((order) =>
    typeof order.brokerOrderId === "string" && order.brokerOrderId.trim())
  if (!deferred &&
      (submittedOrders.length !== intents.length || !everyOrderHasBrokerIdentity)) {
    return toResult({
      error: createAggressiveStrategyError({
        code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_SUBMISSION_RESULT_INVALID,
        message: "REASON: Aggressive grid BUY submission returned without a canonical brokerOrderId for every reserved order; no further BUY order may be submitted until ownership is reconciled.",
      }),
    })
  }
  return toResult({
    data: {
      decision: {
        ...executableDecision,
        action: deferred && submittedOrders.length === 0 ? "NO_ACTION" : "BUY",
        blockers: deferred
          ? [...blockers, "AGGRESSIVE_GRID_BUY_SUBMISSION_DEFERRED"]
          : blockers,
        ...(deferred
          ? { reason: "REASON: Aggressive grid BUY submission is deferred because durable submission intent is not confirmed; no additional BUY order will be submitted until state is reconciled." }
          : {}),
      },
      submittedOrders,
      deferred,
    },
  })
}

function createNoopAggressiveGridBuySubmissionResult(decision) {
  return toResult({
    data: {
      decision,
      submittedOrders: [],
      deferred: false,
    },
  })
}

function getAggressiveGridBuyBlockers(decision) {
  return (decision.blockers ?? []).filter((blocker) =>
    blocker !== "AGGRESSIVE_BUY_EXECUTION_NOT_IMPLEMENTED")
}

function createExecutableAggressiveGridBuyDecision({ decision, intents, blockers } = {}) {
  return {
    ...decision,
    action: "BUY",
    blockers,
    actions: intents.map(({ action }) => action),
  }
}

async function executeAggressiveGridBuySubmission({
  dependencies,
  decision,
  marketId,
  pairConfig,
  marketMetadata,
  intents,
  blockers,
} = {}) {
  const executableDecision = createExecutableAggressiveGridBuyDecision({
    decision,
    intents,
    blockers,
  })
  const submissionResult = await submitAggressiveGridBuyOrderIntents({
    submit: dependencies.submit,
    executableDecision,
    marketMetadata,
  })
  const reconciliation = await reconcileAggressiveGridBuySubmission({
    dependencies,
    marketId,
    pairConfig,
    symbol: marketMetadata.market.symbol,
    intents,
    submissionResult,
  })
  if (reconciliation.ok !== true) {
    return reconciliation
  }
  return createAggressiveGridBuySubmissionResult({
    executableDecision,
    submissionResult,
    intents,
    blockers,
  })
}

export async function submitAggressiveGridBuyPlans({
  dependencies,
  decision,
  marketId,
  pairConfig,
  marketMetadata,
} = {}) {
  const buyPlans = decision.buyPlans ?? []
  const blockers = getAggressiveGridBuyBlockers(decision)
  if (buyPlans.length === 0 || blockers.length > 0) {
    return createNoopAggressiveGridBuySubmissionResult(decision)
  }
  if (typeof dependencies.submit !== "function" ||
      typeof dependencies.transitionAggressiveGridState !== "function") {
    return toResult({
      error: createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.BUY_EXECUTION_DEPENDENCIES_UNAVAILABLE,
message: "REASON: Aggressive grid BUY execution dependencies are unavailable; no order was submitted." }),
    })
  }
  const intents = createAggressiveGridBuyIntents({
    buyPlans,
    marketId,
  })
  try {
    await reserveAggressiveGridBuyIntents({
      transitionAggressiveGridState: dependencies.transitionAggressiveGridState,
      marketId,
      gridDepth: pairConfig.gridDepth,
      intents,
    })
  } catch (error) {
    return toResult({ error })
  }
  return executeAggressiveGridBuySubmission({
    dependencies,
    decision,
    marketId,
    pairConfig,
    marketMetadata,
    intents,
    blockers,
  })
}

