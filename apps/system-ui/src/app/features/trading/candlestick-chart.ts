import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, OnDestroy, ViewChild } from "@angular/core"

import {
  aggregateCandles,
  buildCandleGeometry,
  createChartInteractionModel,
  getPriceTicksForViewport,
  TIMEFRAMES,
  type Candle,
  type CandleGeometry,
  type PriceTick,
} from "@coinzilla/charting"

export interface DemoCandle extends Candle {
  readonly time: number
}

const PLOT = Object.freeze({ height: 360, left: 12, top: 18, bottom: 320, axisWidth: 72, minSlot: 6, maxBody: 12 })
const DEMO_START_TIME = 1_735_689_600

// Deterministic random-walk demo series: varied candle bodies/wicks without repeating a short seed pattern.
function createSyntheticCandles(): readonly DemoCandle[] {
  const candles: DemoCandle[] = []
  let close = 102.4
  let seed = 0x5eed1234
  const random = () => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 0x1_0000_0000
  }
  for (let index = 0; index < 1440; index += 1) {
    const open = close
    const drift = Math.sin(index / 47) * 0.12 + Math.cos(index / 131) * 0.055
    close = Math.max(12, open + drift + (random() - 0.49) * 1.05)
    const wick = random() * 0.55 + 0.08
    candles.push(Object.freeze({
      time: DEMO_START_TIME + index * 60,
      open,
      high: Math.max(open, close) + wick * (0.5 + random()),
      low: Math.min(open, close) - wick * (0.5 + random()),
      close,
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
        <div><span class="eyebrow">MARKET OVERVIEW</span><h2 id="demo-chart-title">Candlesticks</h2></div>
        <span class="demo-label">SYNTHETIC DATA</span>
      </header>
      <div class="ohlc-strip" aria-live="polite">
        <span class="bar-index">BAR {{ activeCandleIndex + 1 }} / {{ activeCandles.length }}</span>
        <span>O <b>{{ activeCandle.open.toFixed(2) }}</b></span>
        <span>H <b class="up">{{ activeCandle.high.toFixed(2) }}</b></span>
        <span>L <b class="down">{{ activeCandle.low.toFixed(2) }}</b></span>
        <span>C <b [class.up]="activeCandle.close >= activeCandle.open" [class.down]="activeCandle.close < activeCandle.open">{{ activeCandle.close.toFixed(2) }}</b></span>
      </div>
      <div class="toolbar">
        <div class="timeframes" aria-label="Chart timeframe">
          @for (timeframe of timeframeOptions; track timeframe.id) {
            <button type="button" [class.active]="activeTimeframe === timeframe.id"
              [attr.aria-pressed]="activeTimeframe === timeframe.id" (click)="setTimeframe(timeframe.id)">{{ timeframe.label }}</button>
          }
        </div>
        <div class="zoom">
          <button type="button" aria-label="Zoom in" (click)="zoomIn()">+</button>
          <button type="button" aria-label="Zoom out" (click)="zoomOut()">−</button>
          <button type="button" (click)="resetZoom()">Reset</button>
        </div>
      </div>
      <div class="chart-frame" #chartFrame>
        <svg class="chart" [attr.viewBox]="'0 0 ' + chartWidth + ' ' + chartHeight"
          [attr.width]="chartWidth" [attr.height]="chartHeight" role="img"
          aria-label="Interactive candlestick chart. Scroll to zoom, drag to pan, move pointer to inspect OHLC."
          (wheel)="onWheel($event)" (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)"
          (pointerup)="onPointerUp($event)" (pointercancel)="onPointerUp($event)" (pointerleave)="onPointerLeave()">
          <defs><clipPath id="candle-plot-clip"><rect [attr.x]="plotLeft" [attr.y]="plotTop" [attr.width]="plotWidth" [attr.height]="plotHeight"/></clipPath></defs>
          @for (tick of ticks; track tick.label) {
            <line [attr.x1]="plotLeft" [attr.x2]="plotRight" [attr.y1]="tick.y" [attr.y2]="tick.y" class="grid"/>
            <text [attr.x]="plotRight + 9" [attr.y]="tick.y + 4" class="price-label">{{ tick.label }}</text>
          }
          <g clip-path="url(#candle-plot-clip)">
            @for (candle of geometry; track candle.index) {
              <line [attr.x1]="candle.x" [attr.x2]="candle.x" [attr.y1]="candle.wickTop" [attr.y2]="candle.wickBottom"
                [class.up]="candle.rising" [class.down]="!candle.rising" class="wick"/>
              <rect [attr.x]="candle.x - candleBodyWidth / 2" [attr.y]="candle.bodyY"
                [attr.width]="candleBodyWidth" [attr.height]="candle.bodyHeight"
                [class.up]="candle.rising" [class.down]="!candle.rising" class="body"/>
            }
            @if (crosshairVisible) {
              <line [attr.x1]="crosshairX" [attr.x2]="crosshairX" [attr.y1]="plotTop" [attr.y2]="plotBottom" class="crosshair"/>
              <line [attr.x1]="plotLeft" [attr.x2]="plotRight" [attr.y1]="crosshairY" [attr.y2]="crosshairY" class="crosshair"/>
              <circle [attr.cx]="crosshairX" [attr.cy]="crosshairY" r="3" class="crosshair-dot"/>
            }
          </g>
          <line [attr.x1]="plotRight" [attr.x2]="plotRight" [attr.y1]="plotTop" [attr.y2]="plotBottom" class="axis"/>
          <line [attr.x1]="plotLeft" [attr.x2]="plotRight" [attr.y1]="plotBottom" [attr.y2]="plotBottom" class="axis"/>
          @if (crosshairVisible) {
            <rect [attr.x]="plotRight + 2" [attr.y]="crosshairY - 10" [attr.width]="axisWidth - 4" height="20" rx="3" class="price-tag"/>
            <text [attr.x]="plotRight + axisWidth / 2" [attr.y]="crosshairY + 4" text-anchor="middle" class="price-tag-text">{{ crosshairPrice.toFixed(2) }}</text>
          }
        </svg>
      </div>
      <footer class="chart-footer"><span>{{ activeTimeframe }} · {{ visibleCount }} candles visible</span><span>{{ activeCandleTimeLabel }}</span></footer>
      <p class="hint">Scroll to zoom around pointer · Drag to pan · Resize preserves your current view</p>
    </section>
  `,
  styles: [`
    :host{display:block;min-width:0;color:var(--text)}
    .chart-panel{min-width:0;padding:18px;border:1px solid var(--border);border-radius:12px;background:var(--panel);box-shadow:0 8px 28px #0000000a}
    .chart-heading,.toolbar,.chart-footer{display:flex;align-items:center;justify-content:space-between;gap:12px}
    .eyebrow{font-size:9px;font-weight:800;letter-spacing:1.1px;color:var(--muted)}
    h2{margin:5px 0 0;font-size:17px;font-weight:650;letter-spacing:-.2px}
    .demo-label{padding:5px 8px;border:1px solid var(--border);border-radius:5px;color:var(--muted);font-size:9px;font-weight:700;letter-spacing:.5px}
    .ohlc-strip{display:flex;align-items:center;flex-wrap:wrap;gap:14px;margin:16px 0 13px;color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
    .ohlc-strip b{color:var(--text);font-weight:650}.ohlc-strip b.up,.up{color:#16a078}.ohlc-strip b.down,.down{color:#e05c68}
    .bar-index{font-size:9px;font-weight:750;letter-spacing:.5px}
    .toolbar{flex-wrap:wrap;margin-bottom:9px}
    .timeframes,.zoom{display:flex;gap:4px}
    button{border:1px solid var(--border);border-radius:5px;padding:6px 9px;background:transparent;color:var(--muted);font:inherit;font-size:10px;cursor:pointer}
    button:hover{background:var(--surface-hover,var(--border));color:var(--text)}
    button.active{background:var(--surface-hover,var(--border));border-color:var(--muted);color:var(--text);font-weight:750}
    .chart-frame{width:100%;min-width:0;overflow:hidden}
    .chart{display:block;width:100%;height:auto;min-height:220px;overflow:visible;touch-action:none;user-select:none;cursor:crosshair}
    .grid{stroke:var(--border);stroke-width:1;stroke-dasharray:2 5}
    .axis{stroke:var(--muted);stroke-width:1;opacity:.45}
    .price-label{fill:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
    .wick{stroke:currentColor;stroke-width:1.25}.body{fill:currentColor;stroke:currentColor;stroke-width:.7}
    .crosshair{stroke:var(--muted);stroke-width:1;stroke-dasharray:4 4;opacity:.8;pointer-events:none}
    .crosshair-dot{fill:var(--text);stroke:var(--panel);stroke-width:1.5}
    .price-tag{fill:var(--text)}.price-tag-text{fill:var(--panel);font-size:10px;font-weight:700;font-variant-numeric:tabular-nums}
    .chart-footer{margin-top:8px;color:var(--muted);font-size:10px;font-variant-numeric:tabular-nums}
    .hint{margin:9px 0 0;color:var(--muted);font-size:10px}
    @media(max-width:640px){.chart-panel{padding:12px}.ohlc-strip{gap:8px}.chart{min-height:190px}}
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DemoCandlestickChartComponent implements AfterViewInit, OnDestroy {
  @ViewChild("chartFrame", { static: true }) private chartFrame!: ElementRef<HTMLDivElement>
  readonly timeframeOptions = TIMEFRAMES
  readonly chartHeight = PLOT.height
  readonly axisWidth = PLOT.axisWidth
  activeTimeframe = "15m"
  chartWidth = 920
  private selectedCandles = aggregateCandles({ candles: DEMO_CANDLES, intervalSeconds: 900 })
  private chartModel = createChartInteractionModel({ candles: this.selectedCandles, minVisibleCount: 1 })
  private resizeObserver: ResizeObserver | null = null
  private dragLastX: number | null = null
  private dragRemainder = 0
  private userHasZoomed = false

  constructor(private readonly changeDetector?: ChangeDetectorRef) {}

  ngAfterViewInit(): void {
    const initialWidth = this.chartFrame.nativeElement.getBoundingClientRect().width
    if (typeof ResizeObserver === "undefined") {
      if (initialWidth > 0) this.resizeChart(initialWidth)
      return
    }
    this.resizeObserver = new ResizeObserver(([entry]) => {
      const nextWidth = Math.max(280, Math.floor(entry.contentRect.width))
      if (nextWidth === this.chartWidth) return
      this.resizeChart(nextWidth)
      this.changeDetector?.markForCheck()
    })
    this.resizeObserver.observe(this.chartFrame.nativeElement)
    if (initialWidth > 0) this.resizeChart(initialWidth)
    else this.fitViewportToWidth()
  }

  ngOnDestroy(): void { this.resizeObserver?.disconnect() }

  get plotLeft(): number { return PLOT.left }
  get plotRight(): number { return this.chartWidth - PLOT.axisWidth }
  get plotTop(): number { return PLOT.top }
  get plotBottom(): number { return PLOT.bottom }
  get plotWidth(): number { return Math.max(1, this.plotRight - this.plotLeft) }
  get plotHeight(): number { return this.plotBottom - this.plotTop }
  get candleBodyWidth(): number {
    const slot = this.plotWidth / Math.max(1, this.visibleCount)
    return Math.max(1, Math.min(PLOT.maxBody, slot * 0.68))
  }
  get snapshot() { return this.chartModel.getSnapshot() }
  get visibleCount(): number { return this.snapshot.viewport.visibleCount }
  get startIndex(): number { return this.snapshot.viewport.startIndex }
  get crosshairVisible(): boolean { return this.snapshot.crosshair !== null }
  get crosshairX(): number { return this.plotLeft + (this.snapshot.crosshair?.horizontalRatio ?? 0) * this.plotWidth }
  get crosshairY(): number { return this.plotTop + (this.snapshot.crosshair?.verticalRatio ?? 0) * this.plotHeight }
  get crosshairPrice(): number { return this.snapshot.crosshair?.price ?? 0 }
  get activeCandles(): readonly DemoCandle[] { return this.selectedCandles }
  get activeCandleIndex(): number { return this.snapshot.selectedIndex }
  get activeCandle(): DemoCandle { return this.activeCandles[this.activeCandleIndex] }
  get activeCandleTimeLabel(): string {
    return new Date(this.activeCandle.time * 1000).toISOString().slice(0, 16).replace("T", " ")
  }
  get geometry(): readonly CandleGeometry[] {
    return buildCandleGeometry({
      candles: this.snapshot.visibleCandles,
      startIndex: this.startIndex,
      width: this.chartWidth,
      height: this.chartHeight,
      left: this.plotLeft,
      right: this.plotRight,
      top: this.plotTop,
      bottom: this.plotBottom,
    })
  }
  get ticks(): readonly PriceTick[] {
    return getPriceTicksForViewport({
      candles: this.selectedCandles,
      viewport: this.snapshot.viewport,
      top: this.plotTop,
      bottom: this.plotBottom,
      count: Math.max(3, Math.min(7, Math.floor(this.plotHeight / 48))),
    })
  }

  resizeChart(width: number): void {
    this.chartWidth = Math.max(280, Math.floor(width))
    this.fitViewportToWidth()
  }

  private fitViewportToWidth(): void {
    if (!this.activeCandles.length) return
    const target = Math.max(1, Math.min(this.activeCandles.length, Math.floor(this.plotWidth / PLOT.minSlot)))

    // A pristine chart should fit the available width exactly. Give the interaction
    // model the responsive lower bound so its final zoom step clamps to the target
    // instead of stopping one discrete 18% zoom step above the candle-density limit.
    if (!this.userHasZoomed) {
      this.chartModel = createChartInteractionModel({
        candles: this.selectedCandles,
        minVisibleCount: target,
      })
      while (this.visibleCount > target) this.chartModel.zoom({ delta: -1, anchorRatio: 1 })
      return
    }

    // Preserve a user-controlled viewport. Only reduce its range when the container
    // becomes too narrow; keep the newest visible candle anchored at the right edge.
    let previousCount = this.visibleCount
    while (this.visibleCount > target) {
      this.chartModel.zoom({ delta: -1, anchorRatio: 1 })
      if (this.visibleCount >= previousCount) break
      previousCount = this.visibleCount
    }
  }

  setTimeframe(timeframeId: string): void {
    const timeframe = this.timeframeOptions.find((item) => item.id === timeframeId)
    if (!timeframe) return
    this.activeTimeframe = timeframe.id
    this.selectedCandles = aggregateCandles({ candles: DEMO_CANDLES, intervalSeconds: timeframe.seconds })
    this.chartModel = createChartInteractionModel({ candles: this.selectedCandles, minVisibleCount: 1 })
    this.userHasZoomed = false
    this.dragLastX = null
    this.dragRemainder = 0
    this.fitViewportToWidth()
  }

  onWheel(event: WheelEvent): void {
    event.preventDefault()
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
    if (rect.width <= 0) return
    const x = (event.clientX - rect.left) / rect.width * this.chartWidth
    const anchorRatio = Math.max(0, Math.min(1, (x - this.plotLeft) / this.plotWidth))
    this.chartModel.zoom({ delta: Math.sign(event.deltaY), anchorRatio })
    this.userHasZoomed = true
  }

  onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return
    this.dragLastX = event.clientX
    ;(event.currentTarget as SVGSVGElement).setPointerCapture(event.pointerId)
  }

  onPointerMove(event: PointerEvent): void {
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    if (this.dragLastX !== null) {
      const deltaX = event.clientX - this.dragLastX
      this.dragLastX = event.clientX
      const deltaItems = deltaX / this.plotWidth * this.visibleCount + this.dragRemainder
      const wholeItems = Math.round(deltaItems)
      this.dragRemainder = deltaItems - wholeItems
      if (wholeItems) {
        this.chartModel.pan({ deltaItems: wholeItems })
        this.userHasZoomed = true
      }
      return
    }
    const x = (event.clientX - rect.left) / rect.width * this.chartWidth
    const y = (event.clientY - rect.top) / rect.height * this.chartHeight
    this.chartModel.inspect({
      horizontalRatio: (x - this.plotLeft) / this.plotWidth,
      verticalRatio: (y - this.plotTop) / this.plotHeight,
    })
  }

  onPointerUp(event: PointerEvent): void {
    this.dragLastX = null
    this.dragRemainder = 0
    const target = event.currentTarget as SVGSVGElement
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId)
  }

  onPointerLeave(): void { if (this.dragLastX === null) this.chartModel.clearInspection() }
  zoomIn(): void { this.chartModel.zoom({ delta: -1, anchorRatio: 1 }); this.userHasZoomed = true }
  zoomOut(): void { this.chartModel.zoom({ delta: 1, anchorRatio: 1 }); this.userHasZoomed = true }
  resetZoom(): void {
    this.userHasZoomed = false
    this.dragLastX = null
    this.dragRemainder = 0
    this.chartModel.reset()
    this.fitViewportToWidth()
  }
}
