import assert from "node:assert/strict"
import test from "node:test"

import { StrategyId } from "../../shared/domain/strategy-ids.js"
import {
  logMarketPriceEvaluation,
  recordStrategyMarketEvent,
} from "./market-data-health.js"

test("market-data delivery health records each unique enabled strategy route", () => {
  const intakeState = {}
  const routes = [
    {
      symbol: "BTCUSDT",
      strategyId: StrategyId.COIN_GRABBER,
    },
    {
      symbol: "BTCUSDT",
      strategyId: StrategyId.COIN_GRABBER,
    },
    {
      symbol: "ETHUSDT",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    },
  ]

  recordStrategyMarketEvent({
    executionRoutes: routes,
    symbol: "BTCUSDT",
    intakeState,
    now: () => 123,
  })

  const health = intakeState.strategyHealth[StrategyId.COIN_GRABBER]
  assert.equal(health.eventDelivery.status, "RECEIVED")
  assert.equal(health.eventDelivery.receivedCount, 1)
  assert.equal(health.eventDelivery.lastReceivedAt, 123)
  assert.equal(
    intakeState.strategyHealth[StrategyId.LEGACY_POSITION_REDUCER],
    undefined,
  )
})

test("market-price evaluation updates strategy health and emits sanitized diagnostics", () => {
  const intakeState = {
    hasFreshWebSocketBook: true,
  }
  const messages = []
  const logger = {
    debug: (message) => messages.push(message),
    info: (message) => messages.push(message),
  }

  logMarketPriceEvaluation({
    logger,
    symbol: "BTCUSDT",
    priceEvent: { price: "100" },
    processed: {
      ok: true,
      data: {
        decision: {
          action: "BUY",
          reasonCode: "BUY_SIGNAL",
          explanation: "Entry conditions are satisfied.",
          evaluationId: "evaluation-1",
          decisionId: "decision-1",
        },
      },
    },
    executionRoutes: [{
      symbol: "BTCUSDT",
      strategyId: StrategyId.COIN_GRABBER,
    }],
    intakeState,
    now: () => 456,
    durationMs: 12,
  })

  const health = intakeState.strategyHealth[StrategyId.COIN_GRABBER]
  assert.equal(health.eventDelivery.status, "WAITING")
  assert.equal(health.evaluation.status, "COMPLETED")
  assert.equal(health.evaluation.count, 1)
  assert.equal(health.evaluation.lastEvaluatedAt, 456)
  assert.equal(health.decision.action, "BUY")
  assert.equal(health.inputSummary.marketPrice, "100")
  assert.equal(health.inputSummary.bookFresh, true)
  assert.ok(messages.some(({ message }) =>
    message === "Harvester strategy market evaluation completed"))
  assert.ok(messages.some(({ message }) =>
    message === "Market price evaluated"))
})
