import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  buildCandleGeometry,
  createChartInteractionModel,
  createViewport,
  getPriceAtPointer,
  getPriceTicks,
  getPriceTicksForViewport,
  normalizeCandles,
  selectCandleIndex,
  zoomViewport,
} from "../src/index.js"

function valuesFor(options) {
  const { records, key } = options
  const values = []
  for (const record of records) {
    values.push(record[key])
  }
  return values
}

const candles = [
  {
    open: 10,
    high: 13,
    low: 9,
    close: 12,
  },
  {
    open: 12,
    high: 14,
    low: 8,
    close: 10,
  },
  {
    open: 10,
    high: 15,
    low: 9,
    close: 14,
  },
  {
    open: 14,
    high: 16,
    low: 12,
    close: 13,
  },
  {
    open: 13,
    high: 15,
    low: 11,
    close: 12,
  },
  {
    open: 12,
    high: 14,
    low: 10,
    close: 13,
  },
  {
    open: 13,
    high: 17,
    low: 12,
    close: 16,
  },
  {
    open: 16,
    high: 18,
    low: 15,
    close: 17,
  },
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

  it("rejects non-array datasets and invalid records", () => {
    assert.throws(normalizeCandles.bind(null, null), TypeError)
    assert.throws(normalizeCandles.bind(null, [null]), TypeError)
    assert.throws(normalizeCandles.bind(null, [[]]), TypeError)
    assert.throws(normalizeCandles.bind(null, [
      {
        open: 1,
        high: Infinity,
        low: 0,
        close: 1,
      },
    ]), RangeError)
    assert.throws(normalizeCandles.bind(null, [
      {
        open: 2,
        high: 1,
        low: 0,
        close: 1,
      },
    ]), RangeError)
    assert.throws(normalizeCandles.bind(null, [
      {
        open: 1,
        high: 2,
        low: 1.5,
        close: 2,
      },
    ]), RangeError)
  })
})

describe("createViewport", () => {
  it("creates a full-data viewport by default", () => {
    assert.deepEqual(createViewport({
      totalItems: 8,
    }), {
      startIndex: 0,
      visibleCount: 8,
      totalItems: 8,
    })
  })

  it("preserves a valid selected range", () => {
    assert.deepEqual(createViewport({
      totalItems: 8,
      visibleCount: 4,
      startIndex: 2,
    }), {
      startIndex: 2,
      visibleCount: 4,
      totalItems: 8,
    })
  })

  it("rejects invalid viewport options", () => {
    assert.throws(createViewport.bind(null, null), TypeError)
    assert.throws(createViewport.bind(null, {
      totalItems: 0,
    }), RangeError)
    assert.throws(createViewport.bind(null, {
      totalItems: 8,
      visibleCount: 1.5,
    }), RangeError)
    assert.throws(createViewport.bind(null, {
      totalItems: 8,
      visibleCount: 4,
      startIndex: 5,
    }), RangeError)
    assert.throws(createViewport.bind(null, {
      totalItems: 8,
      startIndex: -1,
    }), RangeError)
  })
})

describe("zoomViewport behavior", () => {
  it("zooms in around the pointer anchor without leaving the dataset", () => {
    const viewport = createViewport({
      totalItems: 8,
    })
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
    const viewport = createViewport({
      totalItems: 8,
      visibleCount: 4,
      startIndex: 2,
    })
    const zoomed = zoomViewport({
      viewport,
      totalItems: 8,
      delta: 1,
      minVisibleCount: 3,
    })
    const next = zoomViewport({
      viewport: zoomed,
      totalItems: 8,
      delta: 1,
      minVisibleCount: 3,
    })

    assert.deepEqual(next, {
      startIndex: 0,
      visibleCount: 8,
      totalItems: 8,
    })
    assert.deepEqual(zoomViewport({
      viewport: next,
      totalItems: 8,
      delta: 1,
      minVisibleCount: 3,
    }), next)
  })
})

describe("zoomViewport validation", () => {
  it("returns the current viewport for a zero delta", () => {
    const viewport = createViewport({
      totalItems: 8,
    })

    assert.deepEqual(zoomViewport({
      viewport,
      totalItems: 8,
      delta: 0,
    }), viewport)
  })

  it("rejects invalid zoom options", () => {
    const viewport = createViewport({
      totalItems: 8,
    })

    assert.throws(zoomViewport.bind(null, null), TypeError)
    assert.throws(zoomViewport.bind(null, {
      viewport,
      totalItems: 7,
      delta: -1,
    }), RangeError)
    assert.throws(zoomViewport.bind(null, {
      viewport,
      totalItems: 8,
      delta: Infinity,
    }), RangeError)
    assert.throws(zoomViewport.bind(null, {
      viewport,
      totalItems: 8,
      delta: -1,
      anchorRatio: 1.1,
    }), RangeError)
    assert.throws(zoomViewport.bind(null, {
      viewport,
      totalItems: 8,
      delta: -1,
      minVisibleCount: 0,
    }), RangeError)
  })
})

describe("selectCandleIndex", () => {
  it("maps and clamps a pointer ratio to an absolute visible index", () => {
    const viewport = createViewport({
      totalItems: 8,
      visibleCount: 4,
      startIndex: 2,
    })

    assert.equal(selectCandleIndex({
      viewport,
      pointerRatio: 0,
    }), 2)
    assert.equal(selectCandleIndex({
      viewport,
      pointerRatio: 0.5,
    }), 4)
    assert.equal(selectCandleIndex({
      viewport,
      pointerRatio: 1,
    }), 5)
    assert.equal(selectCandleIndex({
      viewport,
      pointerRatio: -1,
    }), 2)
    assert.equal(selectCandleIndex({
      viewport,
      pointerRatio: 2,
    }), 5)
  })

  it("rejects invalid selection options", () => {
    const viewport = createViewport({
      totalItems: 8,
    })

    assert.throws(selectCandleIndex.bind(null, null), TypeError)
    assert.throws(selectCandleIndex.bind(null, {
      viewport,
      pointerRatio: NaN,
    }), RangeError)
  })
})

describe("getPriceAtPointer mapping", () => {
  it("maps a vertical pointer ratio to the visible padded price domain", () => {
    const viewport = createViewport({
      totalItems: 8,
      visibleCount: 4,
      startIndex: 0,
    })

    assert.equal(getPriceAtPointer({
      candles,
      viewport,
      pointerRatio: 0,
    }), 16.64)
    assert.ok(Math.abs(getPriceAtPointer({
      candles,
      viewport,
      pointerRatio: 1,
    }) - 7.36) < Number.EPSILON * 16)
  })

  it("handles a flat price domain and clamps pointer ratios", () => {
    const flatCandles = [
      {
        open: 5,
        high: 5,
        low: 5,
        close: 5,
      },
    ]
    const viewport = createViewport({
      totalItems: 1,
    })

    assert.equal(getPriceAtPointer({
      candles: flatCandles,
      viewport,
      pointerRatio: -1,
      paddingRatio: 0,
    }), 6)
    assert.equal(getPriceAtPointer({
      candles: flatCandles,
      viewport,
      pointerRatio: 2,
      paddingRatio: 0,
    }), 4)
  })
})

describe("getPriceAtPointer validation", () => {
  it("rejects invalid price mapping options", () => {
    const viewport = createViewport({
      totalItems: 8,
    })

    assert.throws(getPriceAtPointer.bind(null, null), TypeError)
    assert.throws(getPriceAtPointer.bind(null, {
      candles: candles.slice(0, 7),
      viewport,
      pointerRatio: 0.5,
    }), RangeError)
    assert.throws(getPriceAtPointer.bind(null, {
      candles,
      viewport,
      pointerRatio: NaN,
    }), RangeError)
    assert.throws(getPriceAtPointer.bind(null, {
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
      candles: candles.slice(0, 2),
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

  it("returns an empty immutable geometry list for an empty dataset", () => {
    const geometry = buildCandleGeometry({
      candles: [],
    })

    assert.deepEqual(geometry, [])
    assert.equal(Object.isFrozen(geometry), true)
  })

  it("rejects invalid geometry options and bounds", () => {
    assert.throws(buildCandleGeometry.bind(null, null), TypeError)
    assert.throws(buildCandleGeometry.bind(null, {
      candles,
      startIndex: -1,
    }), RangeError)
    assert.throws(buildCandleGeometry.bind(null, {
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

    assert.deepEqual(valuesFor({
      records: ticks,
      key: "value",
    }), [20, 15, 10])
    assert.deepEqual(valuesFor({
      records: ticks,
      key: "y",
    }), [10, 30, 50])
    assert.deepEqual(valuesFor({
      records: ticks,
      key: "label",
    }), ["20.00", "15.00", "10.00"])
  })

  it("rejects invalid price tick options", () => {
    assert.throws(getPriceTicks.bind(null, null), TypeError)
    assert.throws(getPriceTicks.bind(null, {
      minimum: 10,
      maximum: 10,
    }), RangeError)
    assert.throws(getPriceTicks.bind(null, {
      minimum: 20,
      maximum: 10,
    }), RangeError)
    assert.throws(getPriceTicks.bind(null, {
      minimum: 10,
      maximum: 20,
      count: 1,
    }), RangeError)
    assert.throws(getPriceTicks.bind(null, {
      minimum: 10,
      maximum: 20,
      bottom: 10,
      top: 10,
    }), RangeError)
    assert.throws(getPriceTicks.bind(null, {
      minimum: 10,
      maximum: 20,
      precision: 101,
    }), RangeError)
  })
})

describe("createChartInteractionModel state", () => {
  it("starts with the full dataset and the latest candle selected", () => {
    const model = createChartInteractionModel({
      candles,
      minVisibleCount: 3,
    })
    const snapshot = model.getSnapshot()

    assert.equal(snapshot.viewport.visibleCount, candles.length)
    assert.deepEqual(snapshot.visibleCandles, candles)
    assert.equal(snapshot.selectedIndex, candles.length - 1)
    assert.equal(snapshot.crosshair, null)
    assert.equal(Object.isFrozen(snapshot), true)
  })

  it("zooms around a normalized pointer anchor and clears inspection", () => {
    const model = createChartInteractionModel({
      candles,
      minVisibleCount: 3,
    })
    model.inspect({
      horizontalRatio: 0.5,
      verticalRatio: 0.5,
    })

    const snapshot = model.zoom({
      delta: -1,
      anchorRatio: 0.75,
    })

    assert.equal(snapshot.viewport.visibleCount, 6)
    assert.equal(snapshot.crosshair, null)
    assert.ok(snapshot.viewport.startIndex >= 0)
    assert.ok(snapshot.viewport.startIndex + snapshot.viewport.visibleCount <= candles.length)
  })

  it("resets zoom and selection to the full synthetic dataset", () => {
    const model = createChartInteractionModel({
      candles,
      minVisibleCount: 3,
    })
    model.zoom({
      delta: -1,
      anchorRatio: 0.5,
    })

    const snapshot = model.reset()

    assert.equal(snapshot.viewport.startIndex, 0)
    assert.equal(snapshot.viewport.visibleCount, candles.length)
    assert.equal(snapshot.selectedIndex, candles.length - 1)
    assert.equal(snapshot.crosshair, null)
  })
})

describe("createChartInteractionModel pointer inspection", () => {
  it("updates selection and crosshair price from normalized pointer ratios", () => {
    const model = createChartInteractionModel({
      candles,
      minVisibleCount: 3,
    })
    const snapshot = model.inspect({
      horizontalRatio: 0.5,
      verticalRatio: 0.25,
    })

    assert.equal(snapshot.selectedIndex, 4)
    assert.equal(snapshot.crosshair.candleIndex, 4)
    assert.equal(snapshot.crosshair.horizontalRatio, 0.5625)
    assert.equal(snapshot.crosshair.verticalRatio, 0.25)
    assert.ok(Number.isFinite(snapshot.crosshair.price))
  })

  it("clears the crosshair for an out-of-chart pointer and on leave", () => {
    const model = createChartInteractionModel({
      candles,
      minVisibleCount: 3,
    })
    model.inspect({
      horizontalRatio: 0.5,
      verticalRatio: 0.5,
    })

    assert.equal(model.inspect({
      horizontalRatio: 1.1,
      verticalRatio: 0.5,
    }).crosshair, null)
    model.inspect({
      horizontalRatio: 0.5,
      verticalRatio: 0.5,
    })
    assert.equal(model.clearInspection().crosshair, null)
  })
})

describe("createChartInteractionModel validation", () => {
  it("rejects invalid model and interaction options", () => {
    assert.throws(createChartInteractionModel.bind(null, null), TypeError)
    assert.throws(createChartInteractionModel.bind(null, {
      candles: [],
    }), RangeError)
    assert.throws(createChartInteractionModel.bind(null, {
      candles,
      minVisibleCount: 0,
    }), RangeError)

    const model = createChartInteractionModel({
      candles,
      minVisibleCount: 3,
    })
    assert.throws(model.zoom.bind(null, null), TypeError)
    assert.throws(model.zoom.bind(null, {
      delta: NaN,
    }), RangeError)
    assert.throws(model.inspect.bind(null, null), TypeError)
    assert.throws(model.inspect.bind(null, {
      horizontalRatio: NaN,
      verticalRatio: 0.5,
    }), RangeError)

    const boundedModel = createChartInteractionModel({
      candles,
      minVisibleCount: 3,
    })
    const boundedSnapshot = boundedModel.zoom({
      delta: -1,
      anchorRatio: 1.5,
    })
    assert.equal(boundedSnapshot.viewport.startIndex, 2)
  })
})

describe("getPriceTicksForViewport", () => {
  it("builds ticks from the selected candle range", () => {
    const viewport = createViewport({
      totalItems: candles.length,
      visibleCount: 4,
      startIndex: 0,
    })
    const ticks = getPriceTicksForViewport({
      candles,
      viewport,
      count: 3,
      top: 10,
      bottom: 50,
    })

    const tickValues = valuesFor({
      records: ticks,
      key: "value",
    })
    assert.deepEqual(tickValues.slice(0, 2), [16.64, 12])
    assert.ok(Math.abs(tickValues[2] - 7.36) < Number.EPSILON * 16)
    assert.deepEqual(valuesFor({
      records: ticks,
      key: "y",
    }), [10, 30, 50])
  })

  it("rejects mismatched candles and invalid padding", () => {
    const viewport = createViewport({
      totalItems: candles.length,
    })

    assert.throws(getPriceTicksForViewport.bind(null, null), TypeError)
    assert.throws(getPriceTicksForViewport.bind(null, {
      candles: candles.slice(0, 2),
      viewport,
    }), RangeError)
    assert.throws(getPriceTicksForViewport.bind(null, {
      candles,
      viewport,
      paddingRatio: -1,
    }), RangeError)
  })
})
