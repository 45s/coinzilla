import { assertDecimalString, compareDecimal, toResult } from "@coinzilla/utils"
import { isCanonicalNonNegativeSafeInteger } from "../../../../domain/time/is-canonical-non-negative-safe-integer.js"

export function createMarketBook({ bookTicker } = {}) {
  if (!bookTicker || typeof bookTicker !== "object" || Array.isArray(bookTicker)) {
    throw new TypeError("createMarketBook requires a normalized bookTicker object")
  }

  const { symbol, timestamp } = bookTicker
  if (typeof symbol !== "string" || !/^[A-Z0-9]+$/.test(symbol)) {
    throw new TypeError("Market book symbol must be a non-empty uppercase symbol")
  }
  if (!isCanonicalNonNegativeSafeInteger(timestamp)) {
    throw new TypeError("Market book timestamp must be a non-negative safe integer other than negative zero")
  }

  const positive = ({ value, field }) => {
    assertDecimalString({
      value,
      field,
    })
    if (compareDecimal({
      left: value,
      right: "0",
    }) <= 0) {
      throw new RangeError(`${field} must be positive`)
    }
    return value
  }

  const bestBidPrice = positive({
    value: bookTicker.bestBidPrice,
    field: "bestBidPrice",
  })
  const bestBidQuantity = positive({
    value: bookTicker.bestBidQuantity,
    field: "bestBidQuantity",
  })
  const bestAskPrice = positive({
    value: bookTicker.bestAskPrice,
    field: "bestAskPrice",
  })
  const bestAskQuantity = positive({
    value: bookTicker.bestAskQuantity,
    field: "bestAskQuantity",
  })

  if (compareDecimal({
    left: bestBidPrice,
    right: bestAskPrice,
  }) >= 0) {
    throw new RangeError("Market book best bid must be below best ask")
  }

  return Object.freeze({
    symbol,
    bestBidPrice,
    bestBidQuantity,
    bestAskPrice,
    bestAskQuantity,
    timestamp,
  })
}

export function isPostOnlyOrderCrossing({ order, marketBook } = {}) {
  if (order?.type !== "LIMIT_MAKER") {
    return false
  }
  if (!marketBook || order.market?.symbol !== marketBook.symbol) {
    throw new TypeError("Post-only order and market book must refer to the same symbol")
  }

  const price = order.limitPrice?.amount
  assertDecimalString({
    value: price,
    field: "post-only limit price",
  })
  if (order.side === "BUY") {
    return compareDecimal({
      left: price,
      right: marketBook.bestAskPrice,
    }) >= 0
  }
  if (order.side === "SELL") {
    return compareDecimal({
      left: price,
      right: marketBook.bestBidPrice,
    }) <= 0
  }
  throw new TypeError("Post-only order side must be BUY or SELL")
}

/** Coordinate market-book freshness, deferred evaluation and canonical market state. */
export function createMarketBookTransitionHandler({
  state,
  isMarketBookFresh,
  evaluateLatestTransition,
} = {}) {
  return async ({ symbol, bookTicker } = {}) => {
    try {
      const marketBook = createMarketBook({ bookTicker })
      if (marketBook.symbol !== symbol) {
        throw new Error("Market book symbol does not match subscription")
      }
      if (!isMarketBookFresh(marketBook)) {
        return toResult({
          data: {
            skipped: true,
            reason: "STALE_MARKET_BOOK",
          },
        })
      }

      state.books.set(symbol, marketBook)
      let evaluation
      if (state.deferredEvaluations.has(symbol) && !state.paused.has(symbol)) {
        try {
          evaluation = await evaluateLatestTransition({ symbol })
        } catch (error) {
          evaluation = toResult({ error })
        }
      }
      return toResult({
        data: {
          updated: true,
          ...(evaluation === undefined ? {} : { evaluation }),
        },
      })
    } catch (error) {
      state.books.delete(symbol)
      return toResult({ error })
    }
  }
}
