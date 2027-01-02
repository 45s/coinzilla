import { randomUUID } from "node:crypto"

import { TradingConsoleMergeError } from "../domain/calculate-merged-limit-order.js"

import {
  logPortStage,
  resultData,
  withAccountScope,
} from "./binance-spot-merge-port-protocol.js"

function createReplacementOrder({ input, clientOrderId }) {
  return {
    symbol: input.symbol,
    side: input.side,
    type: "LIMIT",
    quantity: input.quantity,
    price: input.price,
    timeInForce: input.timeInForce,
    clientOrderId,
    ...(input.executionPolicy?.selfTradePreventionMode === undefined
      ? {}
      : { selfTradePreventionMode: input.executionPolicy.selfTradePreventionMode }),
  }
}

function createSubmissionFailure(submitted) {
  const outcome = submitted?.mutationOutcome ?? "OUTCOME_UNKNOWN"
  const mutationOutcome = outcome === "NOT_SENT" || outcome === "REJECTED"
    ? outcome
    : "UNKNOWN"
  return {
    ok: false,
    mutationOutcome,
    orderOutcome: mutationOutcome,
    error: new TradingConsoleMergeError({
      code: submitted?.errors?.[0]?.code ?? "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
      message: submitted?.errors?.[0]?.message
        ?? "Binance replacement submission was not authoritatively confirmed.",
      cause: submitted?.errors?.[0],
    }),
  }
}

function createUnknownReadbackFailure({ cause } = {}) {
  return {
    ok: false,
    mutationOutcome: "UNKNOWN",
    orderOutcome: "UNKNOWN",
    error: new TradingConsoleMergeError({
      code: "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
      message: "Binance accepted the replacement request but exact order readback is unavailable. Do not retry.",
      cause,
    }),
  }
}

function createMissingOrderIdFailure() {
  return {
    ok: false,
    mutationOutcome: "UNKNOWN",
    orderOutcome: "UNKNOWN",
    error: new TradingConsoleMergeError({
      code: "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN",
      message: "Binance acknowledged the replacement without a usable broker order ID.",
    }),
  }
}

function createCancelOrderMethod({ broker, identity, logger }) {
  return async function cancelOrder({ brokerOrderId, symbol } = {}) {
    const startedAt = Date.now()
    logPortStage({
      logger,
      identity,
      stage: "source-cancellation.dispatch",
      status: "started",
      details: {
        symbol,
        brokerOrderId,
      },
    })
    const result = await broker.cancelOrder({
      symbol,
      orderId: brokerOrderId,
    })
    let status = "failed"
    if (result?.ok === true) {
      status = "completed"
    } else if (["UNKNOWN", "OUTCOME_UNKNOWN"].includes(result?.mutationOutcome)) {
      status = "unknown"
    }
    logPortStage({
      logger,
      identity,
      stage: "source-cancellation.dispatch",
      status,
      details: {
        symbol,
        brokerOrderId,
        mutationOutcome: result?.mutationOutcome ?? "NOT_SENT",
        durationMs: Date.now() - startedAt,
      },
    })
    return result
  }
}

async function submitReplacement({
  broker,
  identity,
  logger,
  input,
  order,
  clientOrderId,
  startedAt,
}) {
  const submitted = await broker.placeOrder({ order })
  if (submitted?.ok === true && submitted.mutationOutcome === "CONFIRMED") {
    const brokerOrderId = submitted.data?.brokerOrderId
    if (typeof brokerOrderId === "string" && brokerOrderId) {
      return {
        ok: true,
        brokerOrderId,
      }
    }
    const failure = createMissingOrderIdFailure()
    logPortStage({
      logger,
      identity,
      stage: "replacement.dispatch",
      status: "unknown",
      details: {
        symbol: input.symbol,
        clientOrderId,
        errorCode: failure.error.code,
        durationMs: Date.now() - startedAt,
      },
    })
    return failure
  }
  const failure = createSubmissionFailure(submitted)
  logPortStage({
    logger,
    identity,
    stage: "replacement.dispatch",
    status: failure.mutationOutcome === "UNKNOWN" ? "unknown" : "failed",
    details: {
      symbol: input.symbol,
      side: input.side,
      clientOrderId,
      mutationOutcome: failure.mutationOutcome,
      errorCode: failure.error.code,
      durationMs: Date.now() - startedAt,
    },
  })
  return failure
}

function logReplacementDispatchCompleted({ logger, identity, input, clientOrderId, brokerOrderId, startedAt }) {
  logPortStage({
    logger,
    identity,
    stage: "replacement.dispatch",
    status: "completed",
    details: {
      symbol: input.symbol,
      brokerOrderId,
      clientOrderId,
      mutationOutcome: "CONFIRMED",
      durationMs: Date.now() - startedAt,
    },
  })
}

function logReplacementReadbackFailure({
  logger,
  identity,
  input,
  clientOrderId,
  brokerOrderId,
  readback,
  startedAt,
}) {
  const failure = createUnknownReadbackFailure({
    cause: readback.errors?.[0]?.cause ?? readback.errors?.[0],
  })
  logPortStage({
    logger,
    identity,
    stage: "replacement.readback",
    status: "unknown",
    details: {
      symbol: input.symbol,
      brokerOrderId,
      clientOrderId,
      errorCode: failure.error.code,
      durationMs: Date.now() - startedAt,
    },
  })
  return failure
}

function logReplacementReadbackCompleted({
  logger,
  identity,
  input,
  clientOrderId,
  brokerOrderId,
  readback,
  startedAt,
}) {
  logPortStage({
    logger,
    identity,
    stage: "replacement.readback",
    status: "completed",
    details: {
      symbol: input.symbol,
      brokerOrderId,
      clientOrderId,
      orderStatus: readback.data.status,
      durationMs: Date.now() - startedAt,
    },
  })
}

async function readReplacement({
  broker,
  identity,
  symbolsByOrderId,
  logger,
  input,
  clientOrderId,
  brokerOrderId,
  startedAt,
}) {
  symbolsByOrderId.set(brokerOrderId, input.symbol)
  logReplacementDispatchCompleted({
    logger,
    identity,
    input,
    clientOrderId,
    brokerOrderId,
    startedAt,
  })
  const readback = resultData({
    result: await broker.getManualOrder({
      symbol: input.symbol,
      orderId: brokerOrderId,
    }),
    operation: "replacement order readback",
  })
  if (readback.ok !== true || !readback.data) {
    return logReplacementReadbackFailure({
      logger,
      identity,
      input,
      clientOrderId,
      brokerOrderId,
      readback,
      startedAt,
    })
  }
  logReplacementReadbackCompleted({
    logger,
    identity,
    input,
    clientOrderId,
    brokerOrderId,
    readback,
    startedAt,
  })
  return {
    ok: true,
    mutationOutcome: "CONFIRMED",
    orderOutcome: "CONFIRMED",
    data: withAccountScope({
      order: readback.data,
      identity,
    }),
  }
}

function createSubmitOrderMethod({
  broker,
  identity,
  symbolsByOrderId,
  logger,
}) {
  return async function submitOrder(input = {}) {
    const startedAt = Date.now()
    const clientOrderId = ["czm-", randomUUID().replace(/-/g, "").slice(0, 28)].join("")
    const order = createReplacementOrder({
      input,
      clientOrderId,
    })
    logPortStage({
      logger,
      identity,
      stage: "replacement.dispatch",
      status: "started",
      details: {
        symbol: input.symbol,
        side: input.side,
        quantity: input.quantity,
        price: input.price,
        timeInForce: input.timeInForce,
        clientOrderId,
      },
    })
    const submitted = await submitReplacement({
      broker,
      identity,
      logger,
      input,
      order,
      clientOrderId,
      startedAt,
    })
    if (submitted.ok !== true) {
      return submitted
    }
    return readReplacement({
      broker,
      identity,
      symbolsByOrderId,
      logger,
      input,
      clientOrderId,
      brokerOrderId: submitted.brokerOrderId,
      startedAt,
    })
  }
}

export function createBinanceSpotMergeMutationMethods({
  broker,
  identity,
  symbolsByOrderId,
  logger,
}) {
  return {
    cancelOrder: createCancelOrderMethod({
      broker,
      identity,
      logger,
    }),
    submitOrder: createSubmitOrderMethod({
      broker,
      identity,
      symbolsByOrderId,
      logger,
    }),
  }
}
