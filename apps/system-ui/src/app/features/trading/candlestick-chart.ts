import { ChangeDetectionStrategy, Component } from "@angular/core"

export interface DemoCandle {
  readonly open: number
  readonly high: number
  readonly low: number
  readonly close: number
}

export interface CandleGeometry extends DemoCandle {
  readonly index: number
  readonly x: number
  readonly bodyY: number
  readonly bodyHeight: number
  readonly wickTop: number
  readonly wickBottom: number
  readonly rising: boolean
}

export interface PriceTick {
  readonly value: number
  readonly y: number
  readonly label: string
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

export const DEMO_CANDLES: readonly DemoCandle[] = Object.freeze([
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

export function getPriceTicks(minimum: number, maximum: number, count = 6): readonly PriceTick[] {
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || maximum <= minimum || count < 2) {
    throw new RangeError("Price tick range must be finite, increasing, and contain at least two ticks")
  }

  const step = (maximum - minimum) / (count - 1)
  return Object.freeze(Array.from({ length: count }, (_, index) => {
    const value = maximum - step * index
    const y = CHART.top + (index / (count - 1)) * (CHART.bottom - CHART.top)
    return Object.freeze({ value, y, label: value.toFixed(2) })
  }))
}

export function buildCandleGeometry(candles: readonly DemoCandle[]): readonly CandleGeometry[] {
  if (candles.length === 0) return Object.freeze([])

  for (const candle of candles) {
    const values = [candle.open, candle.high, candle.low, candle.close]
    if (!values.every(Number.isFinite) || candle.high < Math.max(candle.open, candle.close)
      || candle.low > Math.min(candle.open, candle.close) || candle.high < candle.low) {
      throw new RangeError("Each candle must contain finite OHLC values with high/low enclosing open and close")
    }
  }

  const minimum = Math.min(...candles.map((candle) => candle.low))
  const maximum = Math.max(...candles.map((candle) => candle.high))
  const padding = (maximum - minimum) * 0.08 || 1
  const domainMinimum = minimum - padding
  const domainMaximum = maximum + padding
  const yFor = (value: number) => CHART.bottom
    - ((value - domainMinimum) / (domainMaximum - domainMinimum)) * (CHART.bottom - CHART.top)
  const slotWidth = (CHART.right - CHART.left) / candles.length

  return Object.freeze(candles.map((candle, index) => {
    const openY = yFor(candle.open)
    const closeY = yFor(candle.close)
    return Object.freeze({
      ...candle,
      index,
      x: CHART.left + slotWidth * (index + 0.5),
      bodyY: Math.min(openY, closeY),
      bodyHeight: Math.max(Math.abs(closeY - openY), 1.5),
      wickTop: yFor(candle.high),
      wickBottom: yFor(candle.low),
      rising: candle.close >= candle.open,
    })
  }))
}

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
      <p class="chart-note">Illustrative OHLC values only. No market or timeframe is represented.</p>
      <div class="chart-frame">
        <svg class="candlestick-svg" viewBox="0 0 920 360" role="img"
          aria-label="Static candlestick chart with synthetic OHLC values and a vertical price scale">
          @for (tick of ticks; track tick.label) {
            <line x1="12" x2="850" [attr.y1]="tick.y" [attr.y2]="tick.y" class="grid-line" />
            <text x="862" [attr.y]="tick.y + 4" class="price-label">{{ tick.label }}</text>
          }
          @for (candle of geometry; track candle.index) {
            <line [attr.x1]="candle.x" [attr.x2]="candle.x" [attr.y1]="candle.wickTop"
              [attr.y2]="candle.wickBottom" [attr.class]="candle.rising ? 'wick rising' : 'wick falling'" />
            <rect [attr.x]="candle.x - 7.5" [attr.y]="candle.bodyY" width="15"
              [attr.height]="candle.bodyHeight" [attr.class]="candle.rising ? 'body rising' : 'body falling'" />
          }
          <line x1="850" x2="850" y1="18" y2="320" class="axis-line" />
          <line x1="12" x2="850" y1="320" y2="320" class="axis-line" />
        </svg>
      </div>
    </section>
  `,
  styles: [`
    :host { display: block; min-width: 0; }
    .chart-panel { min-width: 0; padding: 16px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--text); }
    .chart-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    .chart-eyebrow { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: 1px; }
    h2 { margin: 5px 0 0; font-size: 16px; }
    .demo-label { padding: 5px 8px; border: 1px solid var(--border); border-radius: 5px; color: var(--muted); font-size: 9px; font-weight: 700; letter-spacing: .5px; white-space: nowrap; }
    .chart-note { margin: 8px 0 12px; color: var(--muted); font-size: 10px; }
    .chart-frame { width: 100%; min-width: 0; overflow: hidden; }
    .candlestick-svg { display: block; width: 100%; height: auto; min-height: 220px; overflow: visible; }
    .grid-line { stroke: var(--border); stroke-width: 1; stroke-dasharray: 3 5; }
    .axis-line { stroke: var(--muted); stroke-width: 1; opacity: .55; }
    .price-label { fill: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
    .wick { stroke-width: 1.5; }
    .body { stroke-width: 1; }
    .rising { stroke: #159b75; fill: #159b75; }
    .falling { stroke: #d65a62; fill: #d65a62; }
    @media (max-width: 640px) { .chart-panel { padding: 12px; } .candlestick-svg { min-height: 180px; } .price-label { font-size: 14px; } }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DemoCandlestickChartComponent {
  readonly geometry = buildCandleGeometry(DEMO_CANDLES)
  readonly minimum = Math.min(...DEMO_CANDLES.map((candle) => candle.low))
  readonly maximum = Math.max(...DEMO_CANDLES.map((candle) => candle.high))
  readonly padding = (this.maximum - this.minimum) * 0.08 || 1
  readonly ticks = getPriceTicks(this.minimum - this.padding, this.maximum + this.padding)
}
