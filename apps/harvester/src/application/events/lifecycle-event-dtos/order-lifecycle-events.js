import { CanonicalOrder } from "@coinzilla/entities"
import { subtractDecimal } from "@coinzilla/utils"
import { requireNonNegativeSafeInteger, requireString, safeError, mapData, requireDecimalString, mapProviderProvenance, requireExecutionOrderFacts, mapOrderHistoryOwnership } from "./validation-primitives.js"


/** Map the local pending order immediately before broker submission. */
export const mapOrderSubmissionRequestedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submission-requested event mapping",
    mapper: ({ order, ownership }) => ({
      ...requireOrderFacts({ order }),
      status: requireString({
        value: order.status,
        field: "order.status",
      }),
      ...(ownership === undefined
        ? {}
        : { ownership: mapOrderHistoryOwnership({ ownership }) }),
    }),
  })


/** Map only a broker-acknowledged canonical order. */
export const mapOrderSubmittedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submitted event mapping",
    mapper: ({ order, ownership }) => order instanceof CanonicalOrder
      ? requireOrderHistoryFacts({
          order,
          ownership,
        })
      : ({
        ...requireOrderFacts({ order }),
        brokerOrderId: requireString({
          value: order.brokerOrderId,
          field: "brokerOrderId",
        }),
        status: requireString({
          value: order.status,
          field: "order.status",
        }),
      }),
  })


/** Map a rejected or unknown submission without retaining raw errors or SDK data. */
export const mapOrderSubmissionFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submission-failed event mapping",
    mapper: ({ order, ownership, outcome, error, reasonCode, explanation }) => {
      if (!["REJECTED", "REJECTED_OR_UNKNOWN", "UNKNOWN"].includes(outcome)) {
        throw new TypeError("outcome must be REJECTED, REJECTED_OR_UNKNOWN, or UNKNOWN")
      }
      const mapped = {
        clientOrderId: requireString({ value: order?.clientOrderId,
          field: "clientOrderId" }),
        ...mapProviderProvenance({
          value: order,
          field: "order",
        }),
        ...(ownership === undefined
          ? {}
          : { ownership: mapOrderHistoryOwnership({ ownership }) }),
        symbol: requireString({ value: order?.market?.symbol,
          field: "symbol" }),
        side: order?.side === "BUY" || order?.side === "SELL"
          ? order.side
          : (() => { throw new TypeError("order.side must be BUY or SELL") })(),
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
      if (reasonCode !== undefined) {
        const boundedReasonCode = requireString({
          value: reasonCode,
          field: "reasonCode",
        })
        if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(boundedReasonCode)) {
          throw new TypeError("reasonCode must be a bounded uppercase failure code")
        }
        mapped.reasonCode = boundedReasonCode
      }
      if (explanation !== undefined) {
        const humanReason = requireString({
          value: explanation,
          field: "explanation",
        })
        if (!humanReason.startsWith("REASON: ")) {
          throw new TypeError("explanation must start with REASON:")
        }
        mapped.explanation = humanReason
      }
      return mapped
    },
  })



/** Map the first transition of a strategy pair into its paused state. */
export const mapStrategyPausedData = (input = {}) =>
  mapData({
    input,
    operation: "Strategy-paused event mapping",
    mapper: ({ symbol, reason, error }) => ({
      symbol: requireString({ value: symbol,
        field: "symbol" }),
      reason: requireString({ value: reason,
        field: "reason" }),
      ...(error === undefined ? {} : { error: safeError({ error }) }),
    }),
  })


/** Map a cancellation intent before any broker cancellation request is sent. */
export const mapOrderCancellationRequestedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-cancellation-requested event mapping",
    mapper: ({ order, ownership, reason }) => {
      const facts = requireOrderFacts({ order })
      if (!["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
        throw new TypeError("order.status must be OPEN or PARTIALLY_FILLED before cancellation")
      }
      return {
        ...facts,
        ...(ownership === undefined
          ? {}
          : { ownership: mapOrderHistoryOwnership({ ownership }) }),
        brokerOrderId: requireString({ value: order.brokerOrderId,
          field: "brokerOrderId" }),
        executedQuantity: requireDecimalString({
          value: order.executedQuantity?.amount,
          field: "executedQuantity",
        }),
        status: order.status,
        reason: requireString({ value: reason,
          field: "reason" }),
      }
    },
  })


/** Map a broker-confirmed cancellation after the local order registry is updated. */
export const mapOrderCancelledData = (input = {}) =>
  mapData({
    input,
    operation: "Order-cancelled event mapping",
    mapper: ({ order, ownership }) => {
      if (order.status !== "CANCELED") {
        throw new TypeError("order.status must be CANCELED")
      }
      if (order instanceof CanonicalOrder) {
        return requireOrderHistoryFacts({
          order,
          ownership,
        })
      }
      const facts = requireOrderFacts({ order })
      return {
        ...facts,
        brokerOrderId: requireString({
          value: order.brokerOrderId,
          field: "brokerOrderId",
        }),
        executedQuantity: requireDecimalString({
          value: order.executedQuantity?.amount,
          field: "executedQuantity",
        }),
        status: "CANCELED",
      }
    },
  })


/** Map a cancellation that was not confirmed without retaining raw broker data. */
export const mapOrderCancelFailedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-cancel-failed event mapping",
    mapper: ({ order, ownership, outcome, error }) => {
      if (!["ORDER_STATE_UNKNOWN", "UNCONFIRMED", "NOT_SENT", "NOT_REGISTERED", "NOT_CANCELED"].includes(outcome)) {
        throw new TypeError("outcome must describe an unconfirmed or unsuccessful cancellation")
      }
      const facts = order instanceof CanonicalOrder
        ? requireOrderHistoryFacts({
          order,
          ownership,
        })
        : {
          clientOrderId: requireString({
            value: order?.clientOrderId,
            field: "clientOrderId",
          }),
          ...mapProviderProvenance({
            value: order,
            field: "order",
          }),
          symbol: requireString({
            value: order?.market?.symbol,
            field: "symbol",
          }),
          side: order?.side === "BUY" || order?.side === "SELL"
            ? order.side
            : (() => { throw new TypeError("order.side must be BUY or SELL") })(),
          ...(typeof order?.brokerOrderId === "string" && order.brokerOrderId.trim()
            ? { brokerOrderId: order.brokerOrderId.trim() }
            : {}),
          status: requireString({
            value: order?.status,
            field: "order.status",
          }),
        }
      return {
        ...facts,
        outcome,
        ...(error === undefined ? {} : { error: safeError({ error }) }),
      }
    },
  })


/** Record an applied canonical order-state transition with exact cumulative quantities. */
export const mapOrderUpdatedData = (input = {}) =>
  mapData({
    input,
    operation: "Order-updated event mapping",
    mapper: ({ order, executionType, evidence, ownership }) => ({
      ...requireOrderHistoryFacts({
        order,
        ownership,
      }),
      ...(executionType === undefined ? {} : {
        executionType: requireString({
          value: executionType,
          field: "executionType",
        }),
      }),
      ...(typeof evidence?.cumulativeQuoteQuantity === "string" ? {
        cumulativeQuoteQuantity: requireDecimalString({
          value: evidence.cumulativeQuoteQuantity,
          field: "cumulativeQuoteQuantity",
        }),
      } : {}),
      ...(evidence?.transactionTime === undefined ? {} : {
        brokerTransactionTime: requireNonNegativeSafeInteger({
          value: evidence.transactionTime,
          field: "evidence.transactionTime",
        }),
      }),
    }),
  })


/** Map a local pre-broker deferral without retaining raw gate diagnostics. */
export const mapOrderSubmissionDeferredData = (input = {}) =>
  mapData({
    input,
    operation: "Order-submission-deferred event mapping",
    mapper: ({ order, reason, purpose, registered, explanation }) => {
      const boundedReason = requireString({
        value: reason,
        field: "reason",
      })
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(boundedReason)) {
        throw new TypeError("reason must be a bounded uppercase deferral code")
      }
      const mapped = {
        ...requireOrderFacts({ order }),
        reason: boundedReason,
      }
      if (explanation !== undefined) {
        const humanReason = requireString({
          value: explanation,
          field: "explanation",
        })
        if (!humanReason.startsWith("REASON: ")) {
          throw new TypeError("explanation must start with REASON:")
        }
        mapped.explanation = humanReason
      }
      if (purpose !== undefined) {
        const boundedPurpose = requireString({
          value: purpose,
          field: "purpose",
        })
        if (boundedPurpose !== "RECOVERY_SELL") {
          throw new TypeError("purpose must be RECOVERY_SELL when supplied")
        }
        mapped.purpose = boundedPurpose
      }
      if (registered !== undefined) {
        if (typeof registered !== "boolean") {
          throw new TypeError("registered must be a boolean when supplied")
        }
        mapped.registered = registered
      }
      return mapped
    },
  })


const requireOrderFacts = ({ order }) => {
  if (!order || typeof order !== "object" || !order.market?.symbol) {
    throw new TypeError("order must contain canonical market facts")
  }
  return {
    clientOrderId: requireString({ value: order.clientOrderId,
      field: "clientOrderId" }),
    ...mapProviderProvenance({
          value: order,
          field: "order",
        }),
    symbol: requireString({ value: order.market.symbol,
      field: "symbol" }),
    side: order.side === "BUY" || order.side === "SELL"
      ? order.side
      : (() => { throw new TypeError("order.side must be BUY or SELL") })(),
    type: requireString({ value: order.type,
      field: "type" }),
    price: requireDecimalString({ value: order.limitPrice?.amount,
      field: "price" }),
    quantity: requireDecimalString({ value: order.originalQuantity?.amount,
      field: "quantity" }),
  }
}


function requireOrderHistoryFacts({ order, ownership }) {
  if (!(order instanceof CanonicalOrder)) {
    throw new TypeError("order must be a canonical Harvester order")
  }
  const facts = {
    ...requireExecutionOrderFacts({ order }),
    type: requireString({
      value: order.type,
      field: "order.type",
    }),
    ...(order.limitPrice === undefined ? {} : {
      price: requireDecimalString({
        value: order.limitPrice.amount,
        field: "order.limitPrice",
      }),
    }),
    quantity: requireDecimalString({
      value: order.originalQuantity.amount,
      field: "order.originalQuantity",
    }),
    market: order.market.value,
    originalQuantity: requireDecimalString({
      value: order.originalQuantity.amount,
      field: "order.originalQuantity",
    }),
    executedQuantity: requireDecimalString({
      value: order.executedQuantity.amount,
      field: "order.executedQuantity",
    }),
    remainingQuantity: requireDecimalString({
      value: order.remainingQuantity?.amount ?? subtractDecimal({
        left: order.originalQuantity.amount,
        right: order.executedQuantity.amount,
      }),
      field: "order.remainingQuantity",
    }),
  }
  if (order.limitPrice !== undefined) {
    facts.price = requireDecimalString({
      value: order.limitPrice.amount,
      field: "order.limitPrice",
    })
  }
  const timestampFields = ["createdAt", "acknowledgedAt", "updatedAt", "completedAt"]
  for (const field of timestampFields) {
    if (order[field] !== undefined) {
      facts[field] = requireNonNegativeSafeInteger({
        value: order[field],
        field,
      })
    }
  }
  const mappedOwnership = mapOrderHistoryOwnership({ ownership })
  if (mappedOwnership !== undefined) {
    facts.ownership = mappedOwnership
  }
  return facts
}
