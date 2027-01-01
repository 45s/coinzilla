import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  aggregateCandles,
  createChartInteractionModel,
  createViewport,
  panViewport,
  TIMEFRAMES,
} from "../src/index.js"

function createTimedCandles() {
  const result = []
  for (let index = 0; index < 12; index += 1) {
    result.push({
      time: 1_735_689_600 + index * 60,
      open: 100 + index,
      high: 103 + index,
      low: 99 + index,
      close: 102 + index,
    })
  }
  return result
}

function createOHLCFromTimedCandles(candles) {
  const result = []
  for (const candle of candles) {
    result.push({
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
    })
  }
  return result
}

const candles = createTimedCandles()

describe("timeframe definitions", () => {
  it("exposes the supported minute-to-day intervals", () => {
    assert.deepEqual(TIMEFRAMES, [
      {
        id: "1m",
        label: "1m",
        seconds: 60,
      },
      {
        id: "5m",
        label: "5m",
        seconds: 300,
      },
      {
        id: "15m",
        label: "15m",
        seconds: 900,
      },
      {
        id: "1h",
        label: "1h",
        seconds: 3600,
      },
      {
        id: "4h",
        label: "4h",
        seconds: 14400,
      },
      {
        id: "1d",
        label: "1D",
        seconds: 86400,
      },
    ])
    assert.equal(Object.isFrozen(TIMEFRAMES), true)
  })
})

describe("aggregateCandles", () => {
  it("aggregates OHLC values into time buckets", () => {
    const result = aggregateCandles({
      candles,
      intervalSeconds: 300,
    })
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
    const result = aggregateCandles({
      candles,
      intervalSeconds: 60,
    })
    assert.deepEqual(result, candles)
  })

  it("returns an empty immutable result for empty input", () => {
    const result = aggregateCandles({
      candles: [],
      intervalSeconds: 60,
    })
    assert.deepEqual(result, [])
    assert.equal(Object.isFrozen(result), true)
  })

})

describe("aggregateCandles validation", () => {
  it("rejects invalid interval options", () => {
    assert.throws(aggregateCandles.bind(null, {
      candles,
      intervalSeconds: 0,
    }), RangeError)
    assert.throws(aggregateCandles.bind(null, {
      candles,
      intervalSeconds: 1.5,
    }), RangeError)
  })

  it("rejects invalid timestamps and OHLC records", () => {
    const duplicateTime = [
      candles[0],
      {
        ...candles[1],
        time: candles[0].time,
      },
    ]
    assert.throws(aggregateCandles.bind(null, {
      candles: duplicateTime,
      intervalSeconds: 60,
    }), RangeError)

    const invalidOHLC = [
      {
        ...candles[0],
        high: 1,
      },
    ]
    assert.throws(aggregateCandles.bind(null, {
      candles: invalidOHLC,
      intervalSeconds: 60,
    }), RangeError)
    assert.throws(aggregateCandles.bind(null, {
      candles: [null],
      intervalSeconds: 60,
    }), TypeError)
  })
})

describe("panViewport", () => {
  it("moves the visible range in both directions and clamps to the dataset", () => {
    const viewport = createViewport({
      totalItems: 12,
      visibleCount: 4,
      startIndex: 4,
    })
    assert.equal(panViewport({
      viewport,
      deltaItems: 2,
    }).startIndex, 2)
    assert.equal(panViewport({
      viewport,
      deltaItems: -2,
    }).startIndex, 6)
    assert.equal(panViewport({
      viewport,
      deltaItems: 20,
    }).startIndex, 0)
    assert.equal(panViewport({
      viewport,
      deltaItems: -20,
    }).startIndex, 8)
    assert.equal(panViewport({
      viewport,
      deltaItems: 0,
    }).startIndex, viewport.startIndex)
  })

  it("rejects non-finite movement", () => {
    assert.throws(panViewport.bind(null, {
      viewport: createViewport({
        totalItems: 4,
      }),
      deltaItems: NaN,
    }), RangeError)
  })
})

describe("chart interaction model panning", () => {
  it("pans while keeping the selected candle inside the visible range", () => {
    const model = createChartInteractionModel({
      candles: createOHLCFromTimedCandles(candles),
      minVisibleCount: 4,
    })
    model.zoom({
      delta: -1,
      anchorRatio: 0,
    })
    const snapshot = model.pan({
      deltaItems: -2,
    })
    assert.equal(snapshot.viewport.startIndex, 2)
    assert.ok(snapshot.selectedIndex >= snapshot.viewport.startIndex)
    assert.ok(snapshot.selectedIndex < snapshot.viewport.startIndex + snapshot.viewport.visibleCount)
    assert.equal(snapshot.crosshair, null)
  })
})
