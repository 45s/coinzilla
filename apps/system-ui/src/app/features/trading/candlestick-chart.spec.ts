import { describe, expect, it, vi } from "vitest"

import { DEMO_CANDLES, DemoCandlestickChartComponent } from "./candlestick-chart"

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
    expect(component.activeCandle).toEqual(DEMO_CANDLES.at(-1))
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
    expect(component.visibleCount).toBeLessThan(DEMO_CANDLES.length)
    expect(component.startIndex).toBeGreaterThanOrEqual(0)
    expect(component.startIndex + component.visibleCount).toBeLessThanOrEqual(DEMO_CANDLES.length)
  })

  it("maps pointer movement to the active candle and price crosshair", () => {
    const component = new DemoCandlestickChartComponent()

    component.onPointerMove(createPointerEvent(460, 180) as PointerEvent)

    expect(component.crosshairVisible).toBe(true)
    expect(component.activeCandleIndex).toBeGreaterThanOrEqual(0)
    expect(component.activeCandleIndex).toBeLessThan(DEMO_CANDLES.length)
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

    expect(component.visibleCount).toBe(DEMO_CANDLES.length)
    expect(component.startIndex).toBe(0)
    expect(component.activeCandleIndex).toBe(DEMO_CANDLES.length - 1)
    expect(component.crosshairVisible).toBe(false)
  })
})
