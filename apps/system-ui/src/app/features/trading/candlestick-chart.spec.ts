import { describe, expect, it } from "vitest"

import { buildCandleGeometry, getPriceTicks } from "./candlestick-chart"

describe("interactive candlestick chart geometry", () => {
  it("maps each OHLC candle to a wick and a direction-aware body", () => {
    const geometry = buildCandleGeometry([
      { open: 10, high: 13, low: 9, close: 12 },
      { open: 12, high: 14, low: 8, close: 10 },
    ])

    expect(geometry).toHaveLength(2)
    expect(geometry[0].rising).toBe(true)
    expect(geometry[1].rising).toBe(false)
    expect(geometry[0].wickTop).toBeLessThan(geometry[0].bodyY)
    expect(geometry[0].wickBottom).toBeGreaterThan(geometry[0].bodyY + geometry[0].bodyHeight)
    expect(geometry.every((candle) => candle.bodyHeight > 0)).toBe(true)
  })

  it("returns an empty immutable geometry list for an empty dataset", () => {
    const geometry = buildCandleGeometry([])
    expect(geometry).toEqual([])
    expect(Object.isFrozen(geometry)).toBe(true)
  })

  it("rejects malformed OHLC records", () => {
    expect(() => buildCandleGeometry([
      { open: 10, high: 9, low: 8, close: 9 },
    ])).toThrow(RangeError)
  })

  it("creates descending price ticks with matching top-to-bottom positions", () => {
    const ticks = getPriceTicks(10, 20, 3)
    expect(ticks.map((tick) => tick.value)).toEqual([20, 15, 10])
    expect(ticks[0].y).toBeLessThan(ticks[1].y)
    expect(ticks[1].y).toBeLessThan(ticks[2].y)
    expect(ticks.map((tick) => tick.label)).toEqual(["20.00", "15.00", "10.00"])
  })

  it("rejects an invalid price-scale domain", () => {
    expect(() => getPriceTicks(10, 10)).toThrow(RangeError)
    expect(() => getPriceTicks(20, 10)).toThrow(RangeError)
  })
})
