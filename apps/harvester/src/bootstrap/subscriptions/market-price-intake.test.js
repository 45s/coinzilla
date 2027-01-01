import assert from "node:assert/strict"
import test from "node:test"
import { createBookTickerHandler,
  createMarketPriceErrorReporter,
  createMarketPriceHandler } from "./market-price-intake.js"
import { createMarketBookTransitionHandler } from "../../strategies/coin-grabber/conservative/index.js"
import { getEvaluationGateResult } from "../../shared/application/get-strategy-evaluation-gate.js"

const identity = { providerInstanceId: "binance-primary",
  providerType: "binance",
  accountId: "account-1",
  environment: "testnet" }
const logger = { debug() {},
  info() {},
  warn() {},
  error() {} }
const state = () => ({ hasFreshWebSocketPrice: false,
  hasFreshWebSocketBook: false,
  initialPriceSeeded: true })

test("routes expected post-only rejections to WARN and contains error-handler failures", () => {
  const warnings = []
  const errors = []
  const report = createMarketPriceErrorReporter({ logger: { warn: (x) => warnings.push(x),
    error: (x) => errors.push(x) },
    onMarketPriceError: () => { throw new Error("handler failed") } })
  report({ symbol: "BTCUSDT",
    errors: [{ code: "POST_ONLY_WOULD_TAKE" }] })
  report({ symbol: "BTCUSDT",
    errors: [new Error("unexpected")] })
  assert.equal(warnings.length, 1)
  assert.equal(errors.length, 1)
})

test("book handler skips stopping streams, accepts fresh books and contains failures", async () => {
  const intakeState = state()
  const stopped = createBookTickerHandler({ symbol: "BTCUSDT",
    sourceIdentity: identity,
    isStopped: () => true,
    processMarketBook: async () => ({ ok: true }),
    logger,
    intakeState })
  assert.equal((await stopped({})).data.skipped, true)
  const handler = createBookTickerHandler({ symbol: "BTCUSDT",
    sourceIdentity: identity,
    isStopped: () => false,
    processMarketBook: async () => ({ ok: true,
    data: {} }),
    logger,
    intakeState })
  assert.equal((await handler({ bidPrice: "1" })).ok, true)
  assert.equal(intakeState.hasFreshWebSocketBook, true)
  const failed = createBookTickerHandler({ symbol: "BTCUSDT",
    sourceIdentity: identity,
    isStopped: () => false,
    processMarketBook: async () => { throw new Error("book failed") },
    logger,
    intakeState })
  assert.equal((await failed({})).ok, false)
})

test("book intake records a fresh accepted book when deferred CG-C evaluation fails", async () => {
  const intakeState = state()
  const evaluationError = new Error("CG-C evaluation remains blocked by account readiness")
  const handler = createBookTickerHandler({
    symbol: "DOGEFDUSD",
    sourceIdentity: identity,
    isStopped: () => false,
    processMarketBook: async () => ({
      ok: true,
      data: {
        updated: true,
        evaluation: {
          ok: false,
          errors: [evaluationError],
        },
      },
    }),
    logger,
    intakeState,
  })

  const result = await handler({
    symbol: "DOGEFDUSD",
    bestBidPrice: "0.099",
    bestBidQuantity: "100",
    bestAskPrice: "0.100",
    bestAskQuantity: "120",
    timestamp: 100,
  })

  assert.equal(result.ok, true, "The accepted market-book result must remain successful despite a separate evaluation failure.")
  assert.equal(intakeState.hasFreshWebSocketBook, true, "Bootstrap must record accepted fresh book data independently of strategy evaluation.")
  assert.equal(result.data.evaluation.errors[0], evaluationError, "Bootstrap must preserve the deferred evaluation failure for diagnostics.")
})

test("accepts the first book when the first price already deferred CG-C evaluation", async () => {
  let canTrade = false
  const symbol = "DOGEFDUSD"
  const engineState = {
    books: new Map(),
    prices: new Map([[symbol, {
      symbol,
      price: "0.0995",
      timestamp: 100,
    }]]),
    deferredEvaluations: new Set(),
    paused: new Set(),
    shutdownBuyGate: false,
  }
  const dependencies = {
    state: engineState,
    hasBlockingOpenOrdersForSymbol: () => false,
    isStopping: () => false,
    canTrade: () => canTrade,
    isMarketPriceFresh: () => true,
  }
  const initialEvaluation = getEvaluationGateResult({
    dependencies,
    symbol,
  })
  assert.equal(initialEvaluation.data.reason, "TRADING_NOT_READY", "The first price must defer evaluation while account readiness is closed.")
  assert.equal(engineState.deferredEvaluations.has(symbol), true, "The deferred market must be registered for reevaluation.")

  const intakeState = state()
  const processMarketBook = createMarketBookTransitionHandler({
    state: engineState,
    isMarketBookFresh: () => true,
    evaluateLatestTransition: async (input) => getEvaluationGateResult({
      dependencies,
      ...input,
    }),
  })
  const handler = createBookTickerHandler({
    symbol,
    sourceIdentity: identity,
    isStopped: () => false,
    processMarketBook,
    logger,
    intakeState,
  })
  const bookResult = await handler({
    symbol,
    bestBidPrice: "0.099",
    bestBidQuantity: "100",
    bestAskPrice: "0.100",
    bestAskQuantity: "120",
    timestamp: 100,
  })

  assert.equal(bookResult.ok, true, "A fresh first book must be accepted even when its deferred evaluation is not yet permitted.")
  assert.equal(bookResult.data.updated, true, "The accepted-book outcome must remain independent from evaluation.")
  assert.equal(bookResult.data.evaluation.data.reason, "TRADING_NOT_READY", "The blocked evaluation outcome must remain observable.")
  assert.equal(intakeState.hasFreshWebSocketBook, true, "Bootstrap must record the accepted book so startup readiness can progress.")
  assert.equal(engineState.books.has(symbol), true, "The accepted book must remain in canonical engine state.")

  canTrade = true
  const resumedEvaluation = getEvaluationGateResult({
    dependencies,
    symbol,
  })
  assert.equal(resumedEvaluation.marketPrice, engineState.prices.get(symbol), "The deferred evaluation must become eligible once the global account gate opens.")
  assert.equal(engineState.deferredEvaluations.has(symbol), false, "Successful reevaluation must clear the deferred market.")
})

test("price handler records fresh events, reports rejected results and catches thrown processors", async () => {
  const intakeState = state()
  const options = { symbol: "BTCUSDT",
    pairConfig: {},
    settings: {},
    isStopped: () => false,
    isMarketPriceFresh: () => true,
    processMarketPrice: async () => ({ ok: true,
    data: { decision: { action: "NO_ACTION" } } }),
    reportPriceError() {},
    logger,
    intakeState,
    sourceIdentity: identity,
    executionRoutes: [],
    now: () => 100 }
  const handler = createMarketPriceHandler(options)
  assert.equal((await handler({ symbol: "BTCUSDT",
    price: "10",
    timestamp: 100 })).ok, true)
  assert.equal(intakeState.hasFreshWebSocketPrice, true)
  assert.equal(intakeState.initialPriceSeeded, false)
  assert.equal(intakeState.lastPriceTimestamp, 100)
  assert.equal(intakeState.lastPriceSource, "WEBSOCKET")
  const reports = []
  const rejected = createMarketPriceHandler({ ...options,
    intakeState: state(),
    isMarketPriceFresh: () => false,
    processMarketPrice: async () => ({ ok: false,
    errors: [new Error("rejected")] }),
    reportPriceError: (x) => reports.push(x) })
  assert.equal((await rejected({ symbol: "BTCUSDT",
    price: "10",
    timestamp: 100 })).ok, false)
  assert.equal(reports.length, 1)
  const thrown = createMarketPriceHandler({ ...options,
    intakeState: state(),
    processMarketPrice: async () => { throw new Error("processor failed") },
    reportPriceError: (x) => reports.push(x) })
  assert.equal((await thrown({ symbol: "BTCUSDT",
    price: "10",
    timestamp: 100 })).ok, false)
  assert.equal(reports.length, 2)
})

test("does not mark a valid price event fresh when the engine explicitly skips processing", async () => {
  const intakeState = state()
  const handler = createMarketPriceHandler({
    symbol: "BTCUSDT",
    pairConfig: {},
    settings: {},
    isStopped: () => false,
    isMarketPriceFresh: () => true,
    processMarketPrice: async () => ({
      ok: true,
      data: {
        skipped: true,
        reason: "USER_DATA_NOT_READY",
      },
    }),
    reportPriceError() {},
    logger,
    intakeState,
    sourceIdentity: identity,
    executionRoutes: [],
    now: () => 100,
  })

  const result = await handler({
    symbol: "BTCUSDT",
    price: "10",
    timestamp: 100,
  })

  assert.equal(result.ok, true)
  assert.equal(intakeState.hasFreshWebSocketPrice, false)
  assert.equal(intakeState.initialPriceSeeded, true)
  assert.equal(intakeState.lastPriceTimestamp, undefined)
  assert.equal(intakeState.lastPriceSource, undefined)
})

test("price handler skips stopping markets and tolerates malformed freshness evidence", async () => {
  const intakeState = state()
  const options = { symbol: "BTCUSDT",
    pairConfig: {},
    settings: {},
    isStopped: () => true,
    isMarketPriceFresh: () => true,
    processMarketPrice: async () => ({ ok: true,
    data: {} }),
    reportPriceError() {},
    logger,
    intakeState,
    sourceIdentity: identity,
    executionRoutes: [],
    now: () => 100 }
  assert.equal((await createMarketPriceHandler(options)({})).data.skipped, true)
  const handler = createMarketPriceHandler({ ...options,
    isStopped: () => false,
    isMarketPriceFresh: () => { throw new Error("bad ticker") } })
  assert.equal((await handler({ symbol: "BTCUSDT",
    price: "10",
    timestamp: 100 })).ok, true)
  assert.equal(intakeState.hasFreshWebSocketPrice, false)
})
