import { ChangeDetectionStrategy, Component } from "@angular/core"

import {
  aggregateCandles,
  buildCandleGeometry,
  createChartInteractionModel,
  getPriceTicksForViewport,
  normalizeCandles,
  TIMEFRAMES,
  type Candle,
  type CandleGeometry,
  type PriceTick,
} from "@coinzilla/charting"

export interface DemoCandle extends Candle {
  readonly time: number
}

const CHART = Object.freeze({
  width: 920,
  height: 360,
  left: 12,
  right: 850,
  top: 18,
  bottom: 320,
  candleWidth: 15,
})

const DEMO_SEED_CANDLES = normalizeCandles([
  { open: 102.4, high: 104.2, low: 101.8, close: 103.6 },
  { open: 103.6, high: 105.1, low: 102.9, close: 104.7 },
  { open: 104.7, high: 105.4, low: 102.7, close: 103.2 },
  { open: 103.2, high: 104.0, low: 101.9, close: 102.5 },
  { open: 102.5, high: 103.8, low: 101.6, close: 103.4 },
  { open: 103.4, high: 106.0, low: 103.0, close: 105.5 },
  { open: 105.5, high: 107.2, low: 104.8, close: 106.4 },
  { open: 106.4, high: 107.0, low: 104.9, close: 105.2 },
  { open: 105.2, high: 106.1, low: 103.7, close: 104.1 },
  { open: 104.1, high: 105.0, low: 102.8, close: 103.0 },
  { open: 103.0, high: 104.4, low: 102.4, close: 104.0 },
  { open: 104.0, high: 106.3, low: 103.6, close: 105.8 },
  { open: 105.8, high: 108.1, low: 105.2, close: 107.4 },
  { open: 107.4, high: 108.0, low: 105.7, close: 106.2 },
  { open: 106.2, high: 107.0, low: 104.6, close: 105.0 },
  { open: 105.0, high: 106.5, low: 104.1, close: 106.0 },
  { open: 106.0, high: 109.0, low: 105.6, close: 108.3 },
  { open: 108.3, high: 110.2, low: 107.8, close: 109.4 },
  { open: 109.4, high: 110.0, low: 107.2, close: 107.9 },
  { open: 107.9, high: 108.6, low: 105.8, close: 106.5 },
  { open: 106.5, high: 107.4, low: 104.9, close: 105.4 },
  { open: 105.4, high: 107.0, low: 104.8, close: 106.7 },
  { open: 106.7, high: 109.3, low: 106.1, close: 108.8 },
  { open: 108.8, high: 111.0, low: 108.2, close: 110.1 },
  { open: 110.1, high: 111.4, low: 108.9, close: 109.3 },
  { open: 109.3, high: 110.0, low: 107.0, close: 107.8 },
  { open: 107.8, high: 109.2, low: 107.1, close: 108.6 },
  { open: 108.6, high: 112.0, low: 108.0, close: 111.2 },
])

const DEMO_START_TIME = 1_735_689_600

function createSyntheticCandles(): readonly DemoCandle[] {
  const candles: DemoCandle[] = []
  for (let index = 0; index < 1440; index += 1) {
    const seed = DEMO_SEED_CANDLES[index % DEMO_SEED_CANDLES.length]
    const drift = Math.floor(index / DEMO_SEED_CANDLES.length) * 0.035
    candles.push(Object.freeze({
      time: DEMO_START_TIME + index * 60,
      open: seed.open + drift,
      high: seed.high + drift,
      low: seed.low + drift,
      close: seed.close + drift,
    }))
  }
  return Object.freeze(candles)
}

export const DEMO_CANDLES = createSyntheticCandles()

@Component({
  selector: "app-demo-candlestick-chart",
  standalone: true,
  template: `
    <section class="chart-panel" aria-labelledby="demo-chart-title">
      <header class="chart-heading">
        <div>
          <span class="chart-eyebrow">CHART PROOF OF CONCEPT</span>
          <h2 id="demo-chart-title">Candlesticks</h2>
        </div>
        <span class="demo-label">SYNTHETIC DEMO DATA</span>
      </header>
      <div class="ohlc-strip" aria-live="polite">
        <span class="ohlc-index">BAR {{ activeCandleIndex + 1 }} / {{ activeCandles.length }}</span>
        <span>O <b>{{ activeCandle.open.toFixed(2) }}</b></span>
        <span>H <b class="up">{{ activeCandle.high.toFixed(2) }}</b></span>
        <span>L <b class="down">{{ activeCandle.low.toFixed(2) }}</b></span>
        <span>C <b [class.up]="activeCandle.close >= activeCandle.open" [class.down]="activeCandle.close < activeCandle.open">{{ activeCandle.close.toFixed(2) }}</b></span>
      </div>
      <div class="chart-toolbar" aria-label="Chart timeframe">
        <div class="timeframe-buttons">
          @for (timeframe of timeframeOptions; track timeframe.id) {
            <button type="button" class="timeframe-button" [class.active]="activeTimeframe === timeframe.id"
              [attr.aria-pressed]="activeTimeframe === timeframe.id" (click)="setTimeframe(timeframe.id)">
              {{ timeframe.label }}
            </button>
          }
        </div>
        <div class="zoom-controls">
          <button type="button" class="zoom-button" aria-label="Zoom in" (click)="zoomIn()">+</button>
          <button type="button" class="zoom-button" aria-label="Zoom out" (click)="zoomOut()">−</button>
          <button type="button" class="zoom-button" (click)="resetZoom()">Reset</button>
        </div>
      </div>
      <p class="chart-note">Scroll to zoom around the pointer; drag to pan. Synthetic OHLC data.</p>
      <div class="chart-frame">
        <svg class="candlestick-svg" viewBox="0 0 920 360" role="img"
          aria-label="Interactive synthetic candlestick chart. Mouse wheel zooms and pointer crosshair shows candle OHLC values."
          (wheel)="onWheel($event)" (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)"
          (pointerup)="onPointerUp($event)" (pointercancel)="onPointerUp($event)" (pointerleave)="onPointerLeave()">
          @for (tick of ticks; track tick.label) {
            <line x1="12" x2="850" [attr.y1]="tick.y" [attr.y2]="tick.y" class="grid-line" />
            <text x="862" [attr.y]="tick.y + 4" class="price-label">{{ tick.label }}</text>
          }
          @for (candle of geometry; track candle.index) {
            <line [attr.x1]="candle.x" [attr.x2]="candle.x" [attr.y1]="candle.wickTop"
              [attr.y2]="candle.wickBottom" [attr.class]="candle.rising ? 'wick rising' : 'wick falling'" />
            <rect [attr.x]="candle.x - candleWidth / 2" [attr.y]="candle.bodyY" [attr.width]="candleWidth"
              [attr.height]="candle.bodyHeight" [attr.class]="candle.rising ? 'body rising' : 'body falling'"
              [class.selected]="candle.index === activeCandleIndex" />
          }
          @if (crosshairVisible) {
            <line [attr.x1]="crosshairX" [attr.x2]="crosshairX" y1="18" y2="320" class="crosshair" />
            <line x1="12" x2="850" [attr.y1]="crosshairY" [attr.y2]="crosshairY" class="crosshair" />
            <circle [attr.cx]="crosshairX" [attr.cy]="crosshairY" r="3" class="crosshair-dot" />
            <rect x="850" [attr.y]="crosshairY - 10" width="68" height="20" rx="3" class="crosshair-tag" />
            <text x="884" [attr.y]="crosshairY + 4" text-anchor="middle" class="crosshair-tag-text">{{ crosshairPrice.toFixed(2) }}</text>
          }
          <line x1="850" x2="850" y1="18" y2="320" class="axis-line" />
          <line x1="12" x2="850" y1="320" y2="320" class="axis-line" />
        </svg>
      </div>
      <footer class="chart-footer">
        <span>{{ activeTimeframe }} · {{ visibleCount }} visible candles</span>
        <span>{{ activeCandleTimeLabel }}</span>
      </footer>
    </section>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .chart-panel { min-width: 0; padding: 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--text); }
    .chart-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .chart-eyebrow { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: 1px; }
    h2 { margin: 5px 0 0; font-size: 16px; }
    .demo-label { padding: 5px 8px; border: 1px solid var(--border); border-radius: 5px; color: var(--muted); font-size: 9px; font-weight: 700; letter-spacing: .5px; white-space: nowrap; }
    .ohlc-strip { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin-top: 14px; color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    .ohlc-strip b { color: var(--text); font-weight: 700; }
    .ohlc-strip b.up { color: #159b75; } .ohlc-strip b.down { color: #d65a62; }
    .ohlc-index { color: var(--muted); font-size: 9px; font-weight: 700; letter-spacing: .5px; }
    .chart-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
    .timeframe-buttons, .zoom-controls { display: flex; align-items: center; gap: 4px; }
    .timeframe-button, .zoom-button { border: 1px solid var(--border); border-radius: 5px; padding: 5px 8px; color: var(--muted); background: transparent; font: inherit; font-size: 10px; cursor: pointer; }
    .timeframe-button.active { color: var(--text); border-color: var(--text); background: var(--surface-hover, var(--border)); font-weight: 700; }
    .chart-note { margin: 8px 0 12px; color: var(--muted); font-size: 10px; }
    .chart-frame { width: 100%; min-width: 0; overflow: hidden; }
    .candlestick-svg { display: block; width: 100%; height: auto; min-height: 220px; overflow: visible; cursor: crosshair; touch-action: none; user-select: none; }
    .grid-line { stroke: var(--border); stroke-width: 1; stroke-dasharray: 3 5; }
    .axis-line { stroke: var(--muted); stroke-width: 1; opacity: .55; }
    .price-label { fill: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .wick { stroke-width: 1.5; pointer-events: none; }
    .body { stroke-width: 1; pointer-events: none; }
    .body.selected { stroke: var(--text); stroke-width: 2; }
    .rising { stroke: #159b75; fill: #159b75; }
    .falling { stroke: #d65a62; fill: #d65a62; }
    .crosshair { stroke: var(--muted); stroke-width: 1; stroke-dasharray: 4 4; opacity: .85; pointer-events: none; }
    .crosshair-dot { fill: var(--text); stroke: var(--panel); stroke-width: 1.5; pointer-events: none; }
    .crosshair-tag { fill: var(--text); pointer-events: none; }
    .crosshair-tag-text { fill: var(--panel); font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; pointer-events: none; }
    .chart-footer { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 8px; color: var(--muted); font-size: 10px; font-variant-numeric: tabular-nums; }
    .zoom-button:hover, .timeframe-button:hover { background: var(--surface-hover, var(--border)); }
    @media (max-width: 640px) { .chart-panel { padding: 12px; } .candlestick-svg { min-height: 180px; } .price-label { font-size: 14px; } .ohlc-strip { gap: 8px; } }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DemoCandlestickChartComponent {
  readonly DEMO_CANDLES = DEMO_CANDLES
  readonly timeframeOptions = TIMEFRAMES
  readonly candleWidth = CHART.candleWidth
  activeTimeframe = "15m"
  private selectedCandles = aggregateCandles({ candles: DEMO_CANDLES, intervalSeconds: 900 })
  private chartModel = createChartInteractionModel({
    candles: this.selectedCandles,
    minVisibleCount: 8,
  })
  private dragLastX: number | null = null
  private dragRemainder = 0

  get visibleCount(): number {
    return this.chartModel.getSnapshot().viewport.visibleCount
  }

  get startIndex(): number {
    return this.chartModel.getSnapshot().viewport.startIndex
  }

  get crosshairVisible(): boolean {
    return this.chartModel.getSnapshot().crosshair !== null
  }

  get crosshairX(): number {
    const crosshair = this.chartModel.getSnapshot().crosshair
    return crosshair
      ? CHART.left + crosshair.horizontalRatio * (CHART.right - CHART.left)
      : 0
  }

  get crosshairY(): number {
    const crosshair = this.chartModel.getSnapshot().crosshair
    return crosshair
      ? CHART.top + crosshair.verticalRatio * (CHART.bottom - CHART.top)
      : 0
  }

  get crosshairPrice(): number {
    return this.chartModel.getSnapshot().crosshair?.price ?? 0
  }

  get activeCandles(): readonly DemoCandle[] {
    return this.selectedCandles
  }

  get visibleCandles(): readonly Candle[] {
    return this.chartModel.getSnapshot().visibleCandles
  }

  get geometry(): readonly CandleGeometry[] {
    return buildCandleGeometry({
      candles: this.visibleCandles,
      startIndex: this.chartModel.getSnapshot().viewport.startIndex,
      width: CHART.width,
      height: CHART.height,
      left: CHART.left,
      right: CHART.right,
      top: CHART.top,
      bottom: CHART.bottom,
    })
  }

  get activeCandleIndex(): number {
    return this.chartModel.getSnapshot().selectedIndex
  }

  get activeCandle(): DemoCandle {
    return this.activeCandles[this.activeCandleIndex]
  }

  get activeCandleTimeLabel(): string {
    return new Date(this.activeCandle.time * 1000).toISOString().slice(0, 16).replace("T", " ")
  }

  get ticks(): readonly PriceTick[] {
    return getPriceTicksForViewport({
      candles: this.selectedCandles,
      viewport: this.chartModel.getSnapshot().viewport,
      top: CHART.top,
      bottom: CHART.bottom,
    })
  }

  setTimeframe(timeframeId: string): void {
    const timeframe = this.timeframeOptions.find((item) => item.id === timeframeId)
    if (!timeframe) return
    this.activeTimeframe = timeframe.id
    this.selectedCandles = aggregateCandles({ candles: DEMO_CANDLES, intervalSeconds: timeframe.seconds })
    this.chartModel = createChartInteractionModel({
      candles: this.activeCandles,
      minVisibleCount: Math.min(8, this.activeCandles.length),
    })
    this.dragLastX = null
    this.dragRemainder = 0
  }

  onWheel(event: WheelEvent): void {
    event.preventDefault()
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
    if (rect.width <= 0) return

    const pointerX = ((event.clientX - rect.left) / rect.width) * CHART.width
    const anchorRatio = Math.max(0, Math.min(1,
      (pointerX - CHART.left) / (CHART.right - CHART.left)))
    this.chartModel.zoom({
      delta: Math.sign(event.deltaY),
      anchorRatio,
    })
  }

  onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return
    this.dragLastX = event.clientX
    ;(event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId)
  }

  onPointerMove(event: PointerEvent): void {
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      this.chartModel.clearInspection()
      return
    }

    if (this.dragLastX !== null) {
      const deltaX = event.clientX - this.dragLastX
      this.dragLastX = event.clientX
      const deltaItems = (deltaX / rect.width) * this.chartModel.getSnapshot().viewport.visibleCount
        + this.dragRemainder
      const wholeItems = Math.round(deltaItems)
      this.dragRemainder = deltaItems - wholeItems
      if (wholeItems !== 0) this.chartModel.pan({ deltaItems: wholeItems })
      return
    }

    const x = ((event.clientX - rect.left) / rect.width) * CHART.width
    const y = ((event.clientY - rect.top) / rect.height) * CHART.height
    this.chartModel.inspect({
      horizontalRatio: (x - CHART.left) / (CHART.right - CHART.left),
      verticalRatio: (y - CHART.top) / (CHART.bottom - CHART.top),
    })
  }

  onPointerUp(event: PointerEvent): void {
    this.dragLastX = null
    this.dragRemainder = 0
    const target = event.currentTarget as SVGSVGElement
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId)
  }

  onPointerLeave(): void {
    if (this.dragLastX === null) this.chartModel.clearInspection()
  }

  zoomIn(): void {
    this.chartModel.zoom({ delta: -1, anchorRatio: 0.5 })
  }

  zoomOut(): void {
    this.chartModel.zoom({ delta: 1, anchorRatio: 0.5 })
  }

  resetZoom(): void {
    this.dragLastX = null
    this.dragRemainder = 0
    this.chartModel.reset()
  }
}
