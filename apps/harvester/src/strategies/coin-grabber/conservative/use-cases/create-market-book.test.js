import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createMarketBook,
  createMarketBookTransitionHandler,
  isPostOnlyOrderCrossing,
} from "./create-market-book.js"

function createBookTicker(overrides = {}) {
  return {
    symbol: "ADAUSDT",
    bestBidPrice: "0.49",
    bestBidQuantity: "10",
    bestAskPrice: "0.51",
    bestAskQuantity: "12",
    timestamp: 100,
    ...overrides,
  }
}

nodeTest("creates an immutable normalized market book with exact decimal strings", () => {
  const marketBook = createMarketBook({
    bookTicker: createBookTicker(),
  })
  assert.equal(Object.isFrozen(marketBook), true, "A normalized market book must be immutable.")
  assert.equal(marketBook.bestBidPrice, "0.49", "The best bid must retain its exact decimal representation.")
  assert.equal(marketBook.bestAskPrice, "0.51", "The best ask must retain its exact decimal representation.")
})

nodeTest("rejects crossed market books and invalid timestamps", () => {
  assert.throws(
    () => createMarketBook({
      bookTicker: createBookTicker({
        bestAskPrice: "0.49",
      }),
    }),
    /Market book best bid must be below best ask/,
    "A crossed or locked market book must be rejected.",
  )
  assert.throws(
    () => createMarketBook({
      bookTicker: createBookTicker({
        timestamp: -0,
      }),
    }),
    /timestamp must be a non-negative safe integer/,
    "Negative zero must not be accepted as a canonical timestamp.",
  )
})

nodeTest("classifies BUY and SELL post-only crossing against the opposite best quote", () => {
  const marketBook = createMarketBook({
    bookTicker: createBookTicker(),
  })
  assert.equal(isPostOnlyOrderCrossing({
    order: {
      type: "LIMIT_MAKER",
      side: "BUY",
      market: {
        symbol: "ADAUSDT",
      },
      limitPrice: {
        amount: "0.51",
      },
    },
    marketBook,
  }), true, "A BUY at or above the best ask would cross.")
  assert.equal(isPostOnlyOrderCrossing({
    order: {
      type: "LIMIT_MAKER",
      side: "SELL",
      market: {
        symbol: "ADAUSDT",
      },
      limitPrice: {
        amount: "0.49",
      },
    },
    marketBook,
  }), true, "A SELL at or below the best bid would cross.")
})

nodeTest("stores a fresh market book and resumes only a deferred unpaused market", async () => {
  const calls = []
  const state = {
    books: new Map(),
    deferredEvaluations: new Set(["ADAUSDT"]),
    paused: new Set(),
  }
  const processBookTicker = createMarketBookTransitionHandler({
    state,
    isMarketBookFresh: () => true,
    evaluateLatestTransition: async (input) => {
      calls.push(input)
      return {
        ok: true,
        data: {
          evaluated: true,
        },
      }
    },
  })
  const result = await processBookTicker({
    symbol: "ADAUSDT",
    bookTicker: createBookTicker(),
  })
  assert.equal(result.ok, true, "A fresh market book must be accepted.")
  assert.equal(state.books.get("ADAUSDT").bestAskPrice, "0.51", "The canonical book must be stored before evaluation.")
  assert.deepEqual(calls, [{ symbol: "ADAUSDT" }], "A deferred unpaused market must be reevaluated.")
})

nodeTest("rejects malformed ticker fields and non-positive book quantities", () => {
  assert.throws(
    () => createMarketBook({
      bookTicker: [],
    }),
    /normalized bookTicker object/,
    "An array is not a normalized market book.",
  )
  assert.throws(
    () => createMarketBook({
      bookTicker: createBookTicker({
        symbol: "ada-usdt",
      }),
    }),
    /uppercase symbol/,
    "Market symbols must use the canonical uppercase exchange form.",
  )
  assert.throws(
    () => createMarketBook({
      bookTicker: createBookTicker({
        bestBidQuantity: "0",
      }),
    }),
    /bestBidQuantity must be positive/,
    "A zero best-bid quantity is not valid book liquidity.",
  )
  assert.throws(
    () => createMarketBook({
      bookTicker: createBookTicker({
        bestAskPrice: "not-decimal",
      }),
    }),
    /decimal/,
    "Malformed exchange prices must be rejected.",
  )
})

nodeTest("rejects post-only orders with a mismatched book or unsupported side", () => {
  const marketBook = createMarketBook({
    bookTicker: createBookTicker(),
  })
  assert.throws(
    () => isPostOnlyOrderCrossing({
      order: {
        type: "LIMIT_MAKER",
        market: {
          symbol: "BTCUSDT",
        },
        side: "BUY",
        limitPrice: {
          amount: "0.5",
        },
      },
      marketBook,
    }),
    /same symbol/,
    "A market book from another symbol cannot authorize a post-only order.",
  )
  assert.throws(
    () => isPostOnlyOrderCrossing({
      order: {
        type: "LIMIT_MAKER",
        market: {
          symbol: "ADAUSDT",
        },
        side: "HOLD",
        limitPrice: {
          amount: "0.5",
        },
      },
      marketBook,
    }),
    /side must be BUY or SELL/,
    "Only BUY and SELL orders have valid post-only crossing semantics.",
  )
})

nodeTest("skips stale books and does not resume paused markets", async () => {
  const state = {
    books: new Map(),
    deferredEvaluations: new Set(["ADAUSDT"]),
    paused: new Set(["ADAUSDT"]),
  }
  let evaluations = 0
  const processBookTicker = createMarketBookTransitionHandler({
    state,
    isMarketBookFresh: () => false,
    evaluateLatestTransition: async () => {
      evaluations += 1
      return {
        ok: true,
      }
    },
  })
  const stale = await processBookTicker({
    symbol: "ADAUSDT",
    bookTicker: createBookTicker(),
  })
  assert.equal(stale.data.skipped, true, "A stale market book must be ignored.")
  assert.equal(stale.data.reason, "STALE_MARKET_BOOK")
  assert.equal(evaluations, 0, "Stale data must never trigger strategy evaluation.")
})


nodeTest("keeps a valid fresh book accepted when deferred CG-C evaluation throws", async () => {
  const state = {
    books: new Map(),
    deferredEvaluations: new Set(["DOGEFDUSD"]),
    paused: new Set(),
  }
  const evaluationError = new Error("Deferred CG-C evaluation failed unexpectedly")
  const processBookTicker = createMarketBookTransitionHandler({
    state,
    isMarketBookFresh: () => true,
    evaluateLatestTransition: async () => {
      throw evaluationError
    },
  })

  const result = await processBookTicker({
    symbol: "DOGEFDUSD",
    bookTicker: createBookTicker({
      symbol: "DOGEFDUSD",
      bestBidPrice: "0.099",
      bestAskPrice: "0.100",
    }),
  })

  assert.equal(result.ok, true, "A valid fresh book must remain accepted when deferred evaluation throws.")
  assert.equal(result.data.updated, true, "Book acceptance must not depend on deferred evaluation completion.")
  assert.equal(result.data.evaluation.ok, false, "The thrown evaluation failure must remain visible in its own result.")
  assert.equal(result.data.evaluation.errors[0], evaluationError, "The original deferred evaluation error must be preserved.")
  assert.equal(state.books.get("DOGEFDUSD").bestBidPrice, "0.099", "A failed evaluation must not delete the accepted market book.")
})

nodeTest("keeps a valid fresh book accepted when its deferred CG-C evaluation fails", async () => {
  const state = {
    books: new Map(),
    deferredEvaluations: new Set(["DOGEFDUSD"]),
    paused: new Set(),
  }
  const evaluationError = new Error("CG-C evaluation is temporarily blocked by account readiness")
  const processBookTicker = createMarketBookTransitionHandler({
    state,
    isMarketBookFresh: () => true,
    evaluateLatestTransition: async () => ({
      ok: false,
      errors: [evaluationError],
    }),
  })

  const result = await processBookTicker({
    symbol: "DOGEFDUSD",
    bookTicker: createBookTicker({
      symbol: "DOGEFDUSD",
      bestBidPrice: "0.099",
      bestAskPrice: "0.100",
    }),
  })

  assert.equal(result.ok, true, "A valid fresh exchange book must be accepted independently of CG-C evaluation success.")
  assert.equal(result.data.updated, true, "The accepted book must remain the successful market-data result.")
  assert.equal(result.data.evaluation.ok, false, "A failed deferred CG-C evaluation must remain observable to its caller.")
  assert.equal(result.data.evaluation.errors[0], evaluationError, "The original evaluation failure must be preserved.")
  assert.equal(state.books.get("DOGEFDUSD").bestAskPrice, "0.100", "The valid DOGEFDUSD book must remain available for freshness and post-only checks.")
})
