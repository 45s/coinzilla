import { randomUUID } from "node:crypto"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { AGGRESSIVE_ORDER_TYPES } from "../domain/fee-rate.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
function createAggressiveGridSellIntents({ sellPlans, marketId } = {}) {
  return sellPlans.map((plan) => {
    if (typeof plan.buyFillId !== "string" || !plan.buyFillId.trim() ||
        typeof plan.price !== "string" ||
        typeof plan.quantity !== "string" ||
        compareDecimal({
          left: plan.price,
          right: "0",
        }) <= 0 ||
        compareDecimal({
          left: plan.quantity,
          right: "0",
        }) <= 0) {
      throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_PLAN_INVALID,
message: "REASON: Aggressive grid SELL plan requires a positive price, quantity and originating BUY Fill ID; no SELL can be submitted without the source inventory identity." })
    }
    const clientOrderId = randomUUID().replaceAll("-", "")
    return {
      action: {
        clientOrderId,
        side: "SELL",
        type: AGGRESSIVE_ORDER_TYPES.LIMIT,
        price: plan.price,
        quantity: plan.quantity,
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
        positionId: `${StrategyId.COIN_GRABBER_AGGRESSIVE}:${marketId}`,
        purpose: "GRID_SELL",
        inventoryLotId: plan.buyFillId,
      },
    }
  })
}

function getAggressiveGridSellBlockers(decision) {
  return (decision.blockers ?? []).filter((blocker) =>
    ![
      "AGGRESSIVE_BUY_EXECUTION_NOT_IMPLEMENTED",
      "AGGRESSIVE_SELL_EXECUTION_NOT_IMPLEMENTED",
      "AGGRESSIVE_SHUTDOWN_BUY_ADMISSION_CLOSED",
      "AGGRESSIVE_OPERATOR_BUY_ADMISSION_CLOSED",
      "AGGRESSIVE_STOP_BUY_ADMISSION_CLOSED",
    ].includes(blocker))
}

function createAggressiveGridSellDecision({ decision, intents, blockers } = {}) {
  return {
    ...decision,
    action: "SELL",
    blockers,
    actions: intents.map(({ action }) => action),
  }
}

function createNoopAggressiveGridSellResult(decision) {
  return toResult({
    data: {
      decision,
      submittedOrders: [],
      deferred: false,
    },
  })
}

async function submitAggressiveGridSellOrderIntents({
  submit,
  decision,
  marketMetadata,
} = {}) {
  try {
    const result = await submit({
      decision,
      marketMetadata,
    })
    if (result && typeof result.ok === "boolean") {
      return result
    }
    return toResult({
      error: createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_SUBMISSION_RESULT_INVALID,
message: "REASON: Aggressive grid SELL submission returned an invalid result; no duplicate SELL may be submitted until the submission boundary is reconciled." }),
    })
  } catch (error) {
    return toResult({ error })
  }
}

async function handleAggressiveGridSellAcknowledgement({
  dependencies,
  decision,
  intents,
  submissionResult,
  symbol,
} = {}) {
  if (submissionResult.ok !== true) {
    return submissionResult
  }
  const submittedOrders = submissionResult.data?.submittedOrders ?? []
  const deferred = submissionResult.data?.deferred === true
  const everyOrderHasBrokerIdentity = submittedOrders.every((order) =>
    typeof order.brokerOrderId === "string" && order.brokerOrderId.trim())
  if (deferred) {
    if (!everyOrderHasBrokerIdentity) {
      const error = createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_ACKNOWLEDGEMENT_IDENTITY_MISSING,
message: "REASON: Deferred Aggressive grid SELL response included an acknowledgement without canonical brokerOrderId; the order identity cannot be safely reconciled." })
      await dependencies.pause?.({
        symbol,
        reason: "AGGRESSIVE_GRID_SELL_ACKNOWLEDGEMENT_RECONCILIATION_FAILED",
        explanation: `REASON: Aggressive grid SELL acknowledgement reconciliation failed; broker order identity is not safely reconciled. Pause ${symbol} until durable order state is repaired. Detail: ${error.message}`,
        error,
      })
      return toResult({ error })
    }
    return toResult({
      data: {
        decision: {
          ...decision,
          action: submittedOrders.length > 0 ? "SELL" : "NO_ACTION",
          blockers: [...decision.blockers, "AGGRESSIVE_GRID_SELL_SUBMISSION_DEFERRED"],
          reason: "REASON: Aggressive grid SELL submission is deferred because durable intent or broker outcome is unresolved; no duplicate SELL will be submitted until reconciliation completes.",
        },
        submittedOrders,
        deferred: true,
      },
    })
  }
  if (submittedOrders.length !== intents.length || !everyOrderHasBrokerIdentity) {
    const error = createAggressiveStrategyError({
      code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_ACKNOWLEDGEMENT_IDENTITY_MISSING,
      message: "REASON: Aggressive grid SELL submission returned without a canonical brokerOrderId for every planned lot; no duplicate SELL may be submitted until ownership is reconciled.",
    })
    await dependencies.pause?.({
      symbol,
      reason: "AGGRESSIVE_GRID_SELL_ACKNOWLEDGEMENT_RECONCILIATION_FAILED",
      explanation: `REASON: Aggressive grid SELL acknowledgement reconciliation failed; broker order identity is not safely reconciled. Pause ${symbol} until durable order state is repaired. Detail: ${error.message}`,
      error,
    })
    return toResult({ error })
  }
  return toResult({
    data: {
      decision,
      submittedOrders,
      deferred: false,
    },
  })
}

export async function submitAggressiveGridSellPlans({
  dependencies,
  decision,
  marketId,
  marketMetadata,
} = {}) {
  const sellPlans = decision.sellPlans ?? []
  const blockers = getAggressiveGridSellBlockers(decision)
  if (sellPlans.length === 0 || blockers.length > 0) {
    return createNoopAggressiveGridSellResult(decision)
  }
  if (typeof dependencies.submit !== "function") {
    return toResult({
      error: createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.SELL_EXECUTION_DEPENDENCIES_UNAVAILABLE,
message: "REASON: Aggressive grid SELL execution dependencies are unavailable; no order was submitted." }),
    })
  }
  let intents
  try {
    intents = createAggressiveGridSellIntents({
      sellPlans,
      marketId,
    })
  } catch (error) {
    return toResult({ error })
  }
  const executableDecision = createAggressiveGridSellDecision({
    decision,
    intents,
    blockers,
  })
  const submissionResult = await submitAggressiveGridSellOrderIntents({
    submit: dependencies.submit,
    decision: executableDecision,
    marketMetadata,
  })
  return handleAggressiveGridSellAcknowledgement({
    dependencies,
    decision: executableDecision,
    intents,
    submissionResult,
    symbol: marketMetadata.market.symbol,
  })
}

