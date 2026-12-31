import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  buildCandleGeometry,
  createViewport,
  getPriceAtPointer,
  getPriceTicks,
  normalizeCandles,
  selectCandleIndex,
  zoomViewport,
} from "../src/index.js"

const candles = [
  { open: 10, high: 13, low: 9, close: 12 },
  { open: 12, high: 14, low: 8, close: 10 },
  { open: 10, high: 15, low: 9, close: 14 },
  { open: 14, high: 16, low: 12, close: 13 },
  { open: 13, high: 15, low: 11, close: 12 },
  { open: 12, high: 14, low: 10, close: 13 },
  { open: 13, high: 17, low: 12, close: 16 },
  { open: 16, high: 18, low: 15, close: 17 },
]

describe("normalizeCandles", () => {
  it("returns an immutable copy of valid OHLC data", () => {
    const result = normalizeCandles(candles)

    assert.deepEqual(result, candles)
    assert.notEqual(result, candles)
    assert.equal(Object.isFrozen(result), true)
    assert.equal(Object.isFrozen(result[0]), true)
  })

  it("allows an empty dataset", () => {
    assert.deepEqual(normalizeCandles([]), [])
  })

  it("rejects non-array datasets", () => {
    assert.throws(() => normalizeCandles(null), TypeError)
  })

  it("rejects non-finite values and inconsistent OHLC ranges", () => {
    assert.throws(() => normalizeCandles([{ open: 1, high: Infinity, low: 0, close: 1 }]), RangeError)
    assert.throws(() => normalizeCandles([{ open: 2, high: 1, low: 0, close: 1 }]), RangeError)
    assert.throws(() => normalizeCandles([{ open: 1, high: 2, low: 1.5, close: 2 }]), RangeError)
  })
})

describe("createViewport", () => {
  it("creates a full-data viewport by default", () => {
    assert.deepEqual(createViewport({ totalItems: 8 }), {
      startIndex: 0,
      visibleCount: 8,
      totalItems: 8,
    })
  })

  it("preserves a valid selected range", () => {
    assert.deepEqual(createViewport({ totalItems: 8, visibleCount: 4, startIndex: 2 }), {
      startIndex: 2,
      visibleCount: 4,
      totalItems: 8,
    })
  })

  it("rejects empty, non-integer and out-of-range viewport values", () => {
    assert.throws(() => createViewport({ totalItems: 0 }), RangeError)
    assert.throws(() => createViewport({ totalItems: 8, visibleCount: 1.5 }), RangeError)
    assert.throws(() => createViewport({ totalItems: 8, visibleCount: 4, startIndex: 5 }), RangeError)
  })
})

describe("zoomViewport", () => {
  it("zooms in around the pointer anchor without leaving the dataset", () => {
    const viewport = createViewport({ totalItems: 8 })
    const next = zoomViewport({
      viewport,
      totalItems: 8,
      delta: -1,
      anchorRatio: 0.75,
      minVisibleCount: 3,
    })

    assert.equal(next.visibleCount, 6)
    assert.ok(next.startIndex >= 0)
    assert.ok(next.startIndex + next.visibleCount <= 8)
  })

  it("zooms out to the full dataset and is stable at the limit", () => {
    const viewport = createViewport({ totalItems: 8, visibleCount: 4, startIndex: 2 })
    const zoomed = zoomViewport({ viewport, totalItems: 8, delta: 1, minVisibleCount: 3 })
    const next = zoomViewport({ viewport: zoomed, totalItems: 8, delta: 1, minVisibleCount: 3 })

    assert.deepEqual(next, { startIndex: 0, visibleCount: 8, totalItems: 8 })
    assert.deepEqual(zoomViewport({
      viewport: next,
      totalItems: 8,
      delta: 1,
      minVisibleCount: 3,
    }), next)
  })

  it("rejects invalid anchors and mismatched viewport data", () => {
    const viewport = createViewport({ totalItems: 8 })
    assert.throws(() => zoomViewport({
      viewport,
      totalItems: 8,
      delta: -1,
      anchorRatio: 1.1,
    }), RangeError)
    assert.throws(() => zoomViewport({
      viewport,
      totalItems: 7,
      delta: -1,
    }), RangeError)
  })
})

describe("selectCandleIndex", () => {
  it("maps a pointer ratio to an absolute visible candle index", () => {
    const viewport = createViewport({ totalItems: 8, visibleCount: 4, startIndex: 2 })

    assert.equal(selectCandleIndex({ viewport, pointerRatio: 0 }), 2)
    assert.equal(selectCandleIndex({ viewport, pointerRatio: 0.5 }), 4)
    assert.equal(selectCandleIndex({ viewport, pointerRatio: 1 }), 5)
  })

  it("clamps pointer ratios to the first and last visible candle", () => {
    const viewport = createViewport({ totalItems: 8, visibleCount: 4, startIndex: 2 })

    assert.equal(selectCandleIndex({ viewport, pointerRatio: -1 }), 2)
    assert.equal(selectCandleIndex({ viewport, pointerRatio: 2 }), 5)
  })
})

describe("getPriceAtPointer", () => {
  it("maps a vertical pointer ratio to the visible padded price domain", () => {
    const viewport = createViewport({ totalItems: 8, visibleCount: 4, startIndex: 0 })

    assert.equal(getPriceAtPointer({
      candles,
      viewport,
      pointerRatio: 0,
    }), 16.64)
    assert.equal(getPriceAtPointer({
      candles,
      viewport,
      pointerRatio: 1,
    }), 7.36)
  })

  it("rejects mismatched data and invalid padding", () => {
    const viewport = createViewport({ totalItems: 8 })

    assert.throws(() => getPriceAtPointer({
      candles: candles.slice(0, 7),
      viewport,
      pointerRatio: 0.5,
    }), RangeError)
    assert.throws(() => getPriceAtPointer({
      candles,
      viewport,
      pointerRatio: 0.5,
      paddingRatio: -1,
    }), RangeError)
  })
})

describe("buildCandleGeometry", () => {
  it("maps visible OHLC records to renderer-independent candle coordinates", () => {
    const geometry = buildCandleGeometry({
      candles: [
        { open: 10, high: 13, low: 9, close: 12 },
        { open: 12, high: 14, low: 8, close: 10 },
      ],
      startIndex: 5,
      width: 200,
      height: 100,
      left: 10,
      right: 190,
      top: 10,
      bottom: 90,
    })

    assert.equal(geometry.length, 2)
    assert.equal(geometry[0].index, 5)
    assert.equal(geometry[1].index, 6)
    assert.equal(geometry[0].rising, true)
    assert.equal(geometry[1].rising, false)
    assert.ok(geometry[0].wickTop < geometry[0].bodyY)
    assert.ok(geometry[0].bodyHeight > 0)
    assert.ok(geometry[0].x < geometry[1].x)
    assert.equal(Object.isFrozen(geometry), true)
  })

  it("returns an empty immutable geometry list for no candles", () => {
    const geometry = buildCandleGeometry({ candles: [] })

    assert.deepEqual(geometry, [])
    assert.equal(Object.isFrozen(geometry), true)
  })

  it("rejects invalid chart bounds", () => {
    assert.throws(() => buildCandleGeometry({
      candles,
      width: 100,
      left: 50,
      right: 40,
    }), RangeError)
  })
})

describe("getPriceTicks", () => {
  it("creates descending ticks and matching top-to-bottom coordinates", () => {
    const ticks = getPriceTicks({
      minimum: 10,
      maximum: 20,
      count: 3,
      top: 10,
      bottom: 50,
    })

    assert.deepEqual(ticks.map((tick) => tick.value), [20, 15, 10])
    assert.deepEqual(ticks.map((tick) => tick.y), [10, 30, 50])
    assert.deepEqual(ticks.map((tick) => tick.label), ["20.00", "15.00", "10.00"])
  })

  it("rejects invalid price domains and tick counts", () => {
    assert.throws(() => getPriceTicks({ minimum: 10, maximum: 10 }), RangeError)
    assert.throws(() => getPriceTicks({ minimum: 20, maximum: 10 }), RangeError)
    assert.throws(() => getPriceTicks({ minimum: 10, maximum: 20, count: 1 }), RangeError)
  })
})
