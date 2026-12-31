import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  aggregateCandles,
  createChartInteractionModel,
  createViewport,
  panViewport,
  TIMEFRAMES,
} from "../src/index.js"

const candles = Array.from({ length: 12 }, (_, index) => ({
  time: 1_735_689_600 + index * 60,
  open: 100 + index,
  high: 103 + index,
  low: 99 + index,
  close: 102 + index,
}))

describe("timeframe definitions", () => {
  it("exposes the supported minute-to-day intervals", () => {
    assert.deepEqual(TIMEFRAMES.map(({ id, seconds }) => [id, seconds]), [
      ["1m", 60],
      ["5m", 300],
      ["15m", 900],
      ["1h", 3600],
      ["4h", 14400],
      ["1d", 86400],
    ])
    assert.equal(Object.isFrozen(TIMEFRAMES), true)
  })
})

describe("aggregateCandles", () => {
  it("aggregates OHLC values into time buckets", () => {
    const result = aggregateCandles(candles, 300)
    assert.equal(result.length, 3)
    assert.deepEqual(result[0], {
      time: Math.floor(candles[0].time / 300) * 300,
      open: candles[0].open,
      high: candles[4].high,
      low: candles[0].low,
      close: candles[4].close,
    })
    assert.equal(Object.isFrozen(result), true)
    assert.equal(Object.isFrozen(result[0]), true)
  })

  it("keeps individual candles when the interval is one minute", () => {
    assert.deepEqual(aggregateCandles(candles, 60), candles)
  })

  it("returns an empty immutable result for empty input", () => {
    assert.deepEqual(aggregateCandles([], 60), [])
    assert.equal(Object.isFrozen(aggregateCandles([], 60)), true)
  })

  it("rejects invalid intervals, timestamps and OHLC records", () => {
    assert.throws(aggregateCandles.bind(null, candles, 0), RangeError)
    assert.throws(aggregateCandles.bind(null, candles, 1.5), RangeError)
    assert.throws(aggregateCandles.bind(null, [candles[0], { ...candles[1], time: candles[0].time }], 60), RangeError)
    assert.throws(aggregateCandles.bind(null, [{ ...candles[0], high: 1 }], 60), RangeError)
    assert.throws(aggregateCandles.bind(null, [null], 60), TypeError)
  })
})

describe("panViewport", () => {
  it("moves the visible range in both directions and clamps to the dataset", () => {
    const viewport = createViewport({ totalItems: 12, visibleCount: 4, startIndex: 4 })
    assert.equal(panViewport({ viewport, deltaItems: 2 }).startIndex, 2)
    assert.equal(panViewport({ viewport, deltaItems: -2 }).startIndex, 6)
    assert.equal(panViewport({ viewport, deltaItems: 20 }).startIndex, 0)
    assert.equal(panViewport({ viewport, deltaItems: -20 }).startIndex, 8)
    assert.equal(panViewport({ viewport, deltaItems: 0 }).startIndex, viewport.startIndex)
  })

  it("rejects non-finite movement", () => {
    assert.throws(panViewport.bind(null, { viewport: createViewport({ totalItems: 4 }), deltaItems: NaN }), RangeError)
  })
})

describe("chart interaction model panning", () => {
  it("pans while keeping the selected candle inside the visible range", () => {
    const model = createChartInteractionModel({
      candles: candles.map(({ open, high, low, close }) => ({ open, high, low, close })),
      minVisibleCount: 4,
    })
    model.zoom({ delta: -1, anchorRatio: 0 })
    const snapshot = model.pan({ deltaItems: -2 })
    assert.equal(snapshot.viewport.startIndex, 2)
    assert.ok(snapshot.selectedIndex >= snapshot.viewport.startIndex)
    assert.ok(snapshot.selectedIndex < snapshot.viewport.startIndex + snapshot.viewport.visibleCount)
    assert.equal(snapshot.crosshair, null)
  })
})
