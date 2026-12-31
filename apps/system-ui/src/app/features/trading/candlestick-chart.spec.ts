import { describe, expect, it, vi } from "vitest"

import { DemoCandlestickChartComponent } from "./candlestick-chart"

function createPointerEvent(clientX: number, clientY: number): MouseEvent {
  return {
    currentTarget: {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 920,
        height: 360,
      }),
    },
    clientX,
    clientY,
  } as unknown as MouseEvent
}

describe("Trading Demo chart integration", () => {
  it("renders geometry and price ticks from the neutral chart package", () => {
    const component = new DemoCandlestickChartComponent()

    expect(component.geometry).toHaveLength(component.activeCandles.length)
    expect(component.ticks).toHaveLength(6)
    expect(component.activeCandle).toEqual(component.activeCandles.at(-1))
  })

  it("zooms around the wheel pointer and clamps to the demo dataset", () => {
    const component = new DemoCandlestickChartComponent()
    const event = {
      ...createPointerEvent(460, 180),
      deltaY: -1,
      preventDefault: vi.fn(),
    } as unknown as WheelEvent

    component.onWheel(event)

    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(component.visibleCount).toBeLessThan(component.activeCandles.length)
    expect(component.startIndex).toBeGreaterThanOrEqual(0)
    expect(component.startIndex + component.visibleCount).toBeLessThanOrEqual(component.activeCandles.length)
  })

  it("maps pointer movement to the active candle and price crosshair", () => {
    const component = new DemoCandlestickChartComponent()

    component.onPointerMove(createPointerEvent(460, 180) as PointerEvent)

    expect(component.crosshairVisible).toBe(true)
    expect(component.activeCandleIndex).toBeGreaterThanOrEqual(0)
    expect(component.activeCandleIndex).toBeLessThan(component.activeCandles.length)
    expect(Number.isFinite(component.crosshairPrice)).toBe(true)

    component.onPointerLeave()
    expect(component.crosshairVisible).toBe(false)
  })

  it("restores the complete synthetic dataset when zoom is reset", () => {
    const component = new DemoCandlestickChartComponent()
    const event = {
      ...createPointerEvent(460, 180),
      deltaY: -1,
      preventDefault: vi.fn(),
    } as unknown as WheelEvent

    component.onWheel(event)
    component.resetZoom()

    expect(component.visibleCount).toBe(component.activeCandles.length)
    expect(component.startIndex).toBe(0)
    expect(component.activeCandleIndex).toBe(component.activeCandles.length - 1)
    expect(component.crosshairVisible).toBe(false)
  })

  it("switches between supported timeframes using aggregated OHLC candles", () => {
    const component = new DemoCandlestickChartComponent()

    expect(component.activeTimeframe).toBe("15m")
    expect(component.activeCandles).toHaveLength(96)

    component.setTimeframe("1h")
    expect(component.activeCandles).toHaveLength(24)
    expect(component.activeTimeframe).toBe("1h")
    expect(component.activeCandle.time).toBe(component.activeCandles.at(-1)?.time)

    component.setTimeframe("1d")
    expect(component.activeCandles).toHaveLength(1)
    expect(component.visibleCount).toBe(1)
    expect(component.activeCandle).toEqual(component.activeCandles[0])
  })

  it("zooms in and out through controls and resets the selected timeframe", () => {
    const component = new DemoCandlestickChartComponent()
    component.zoomIn()
    expect(component.visibleCount).toBeLessThan(96)
    component.zoomOut()
    expect(component.visibleCount).toBeGreaterThan(0)
    component.resetZoom()
    expect(component.visibleCount).toBe(96)
    expect(component.activeTimeframe).toBe("15m")
  })

  it("pans candle history by dragging", () => {
    const component = new DemoCandlestickChartComponent()
    const target = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 920, height: 360 }),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => true),
      releasePointerCapture: vi.fn(),
    }
    component.zoomIn()
    component.zoomIn()
    component.zoomIn()
    const startIndex = component.startIndex
    const down = { button: 0, clientX: 300, pointerId: 1, currentTarget: target } as unknown as PointerEvent
    const move = { clientX: 400, clientY: 180, pointerId: 1, currentTarget: target } as unknown as PointerEvent
    component.onPointerDown(down)
    component.onPointerMove(move)
    expect(component.startIndex).toBeLessThan(startIndex)
    expect(component.startIndex).toBeGreaterThan(0)
    expect(component.crosshairVisible).toBe(false)
    component.onPointerUp(move)
    expect(target.releasePointerCapture).toHaveBeenCalledOnce()
  })

  it("maps drag distance to the plot width rather than the full SVG including the price axis", () => {
    const component = new DemoCandlestickChartComponent()
    component.zoomIn()
    component.zoomIn()
    component.zoomIn()
    const startIndex = component.startIndex
    const visibleCount = component.visibleCount
    const dragDistance = component.plotWidth / 4
    const target = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 920, height: 360 }),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => true),
      releasePointerCapture: vi.fn(),
    }
    component.onPointerDown({ button: 0, clientX: 300, pointerId: 1, currentTarget: target } as unknown as PointerEvent)
    component.onPointerMove({ clientX: 300 + dragDistance, clientY: 180, pointerId: 1, currentTarget: target } as unknown as PointerEvent)

    expect(component.startIndex).toBe(startIndex - Math.round((dragDistance / component.plotWidth) * visibleCount))
  })

  it("preserves a manually panned historical viewport when the container grows", () => {
    const component = new DemoCandlestickChartComponent()
    component.setTimeframe("1m")
    const target = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 920, height: 360 }),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => true),
      releasePointerCapture: vi.fn(),
    }
    component.onPointerDown({ button: 0, clientX: 300, pointerId: 1, currentTarget: target } as unknown as PointerEvent)
    component.onPointerMove({ clientX: 500, clientY: 180, pointerId: 1, currentTarget: target } as unknown as PointerEvent)
    const pannedStartIndex = component.startIndex
    expect(pannedStartIndex).toBeGreaterThan(0)

    component.resizeChart(1200)

    expect(component.startIndex).toBe(pannedStartIndex)
  })

  it("derives the visible candle count from the available plot width and keeps the latest candle anchored", () => {
    const component = new DemoCandlestickChartComponent()

    component.resizeChart(400)
    expect(component.visibleCount).toBeLessThan(96)
    expect(component.visibleCount).toBeLessThanOrEqual(Math.floor(component.plotWidth / 6))
    expect(component.startIndex + component.visibleCount).toBe(component.activeCandles.length)

    component.resizeChart(920)
    expect(component.visibleCount).toBe(96)
    expect(component.startIndex).toBe(0)
  })
})
