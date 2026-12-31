import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, ViewChild } from "@angular/core"
import {
  CandlestickSeries,
  ColorType,
  createChart,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from "lightweight-charts"
import { aggregateCandles, TIMEFRAMES, type Candle } from "@coinzilla/charting"

export interface DemoCandle extends Candle { readonly time: number }

const DEMO_START_TIME = 1_735_689_600

function createSyntheticCandles(): readonly DemoCandle[] {
  const candles: DemoCandle[] = []
  let close = 102.4
  let seed = 0x5eed1234
  const random = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 0x1_0000_0000 }
  for (let index = 0; index < 1440; index += 1) {
    const open = close
    const drift = Math.sin(index / 47) * 0.12 + Math.cos(index / 131) * 0.055
    close = Math.max(12, open + drift + (random() - 0.49) * 1.05)
    const wick = random() * 0.55 + 0.08
    candles.push(Object.freeze({ time: DEMO_START_TIME + index * 60, open, high: Math.max(open, close) + wick * (0.5 + random()), low: Math.min(open, close) - wick * (0.5 + random()), close }))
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
            <button type="button" [class.active]="activeTimeframe === timeframe.id" [attr.aria-pressed]="activeTimeframe === timeframe.id" (click)="setTimeframe(timeframe.id)">{{ timeframe.label }}</button>
          }
        </div>
        <button type="button" (click)="resetZoom()">Reset view</button>
      </div>
      <div class="chart-frame"><div #chartCanvas class="chart-canvas" role="img" aria-label="Interactive TradingView candlestick chart. Use wheel or pinch to zoom, drag to pan, and move pointer to inspect OHLC."></div></div>
      <footer class="chart-footer"><span>{{ activeTimeframe }} · {{ activeCandles.length }} candles</span><span>{{ activeCandleTimeLabel }}</span></footer>
      <p class="hint">Scroll or pinch to zoom · Drag to pan · Hover to inspect · Resize preserves the visible range</p>
      <p class="attribution">Charting library by <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">TradingView</a></p>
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
    .toolbar{flex-wrap:wrap;margin-bottom:9px}.timeframes{display:flex;gap:4px}
    button{border:1px solid var(--border);border-radius:5px;padding:6px 9px;background:transparent;color:var(--muted);font:inherit;font-size:10px;cursor:pointer}
    button:hover{background:var(--surface-hover,var(--border));color:var(--text)}
    button.active{background:var(--surface-hover,var(--border));border-color:var(--muted);color:var(--text);font-weight:750}
    .chart-frame{width:100%;min-width:0;overflow:hidden}.chart-canvas{width:100%;height:390px;min-width:0}
    .chart-footer{margin-top:8px;color:var(--muted);font-size:10px;font-variant-numeric:tabular-nums}
    .hint,.attribution{margin:9px 0 0;color:var(--muted);font-size:10px}.attribution a{color:inherit;text-decoration:underline}
    @media(max-width:640px){.chart-panel{padding:12px}.ohlc-strip{gap:8px}.chart-canvas{height:300px}}
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DemoCandlestickChartComponent implements AfterViewInit, OnDestroy {
  @ViewChild("chartCanvas", { static: true }) private chartCanvas!: ElementRef<HTMLDivElement>
  readonly timeframeOptions = TIMEFRAMES
  activeTimeframe = "15m"
  private selectedCandles = aggregateCandles({ candles: DEMO_CANDLES, intervalSeconds: 900 })
  private chart: IChartApi | null = null
  private candleSeries: ISeriesApi<"Candlestick"> | null = null
  private resizeObserver: ResizeObserver | null = null
  private selectedIndex = this.selectedCandles.length - 1

  ngAfterViewInit(): void {
    const element = this.chartCanvas.nativeElement
    this.chart = createChart(element, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: "#8b929e", attributionLogo: true },
      grid: { vertLines: { color: "rgba(130,140,155,0.10)" }, horzLines: { color: "rgba(130,140,155,0.16)" } },
      rightPriceScale: { borderColor: "rgba(130,140,155,0.25)", scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: "rgba(130,140,155,0.25)", timeVisible: true, secondsVisible: false, rightOffset: 5, barSpacing: 9, minBarSpacing: 2 },
      crosshair: { mode: 0, vertLine: { color: "rgba(130,140,155,0.65)", width: 1, style: 2, labelBackgroundColor: "#596273" }, horzLine: { color: "rgba(130,140,155,0.65)", width: 1, style: 2, labelBackgroundColor: "#596273" } },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true },
    })
    this.candleSeries = this.chart.addSeries(CandlestickSeries, {
      upColor: "#16a078", downColor: "#e05c68", borderUpColor: "#16a078", borderDownColor: "#e05c68",
      wickUpColor: "#16a078", wickDownColor: "#e05c68", priceLineVisible: true, lastValueVisible: true,
    })
    this.setSeriesData()
    this.chart.timeScale().fitContent()
    this.chart.subscribeCrosshairMove((param) => {
      if (!this.candleSeries || !param.time) return
      const candle = param.seriesData.get(this.candleSeries) as CandlestickData<Time> | undefined
      if (!candle) return
      const index = this.selectedCandles.findIndex((item) => item.time === Number(param.time))
      if (index >= 0) { this.selectedIndex = index }
    })
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.chart?.timeScale().getVisibleLogicalRange())
      this.resizeObserver.observe(element)
    }
  }

  ngOnDestroy(): void { this.resizeObserver?.disconnect(); this.chart?.remove(); this.chart = null; this.candleSeries = null }

  get activeCandles(): readonly DemoCandle[] { return this.selectedCandles }
  get activeCandleIndex(): number { return Math.max(0, Math.min(this.selectedIndex, this.selectedCandles.length - 1)) }
  get activeCandle(): DemoCandle { return this.activeCandles[this.activeCandleIndex] }
  get activeCandleTimeLabel(): string {
    return new Date(this.activeCandle.time * 1000).toISOString().slice(0, 16).replace("T", " ")
  }

  private setSeriesData(): void {
    if (!this.candleSeries) return
    const data: CandlestickData<Time>[] = this.selectedCandles.map((candle) => ({
      time: candle.time as Time, open: candle.open, high: candle.high, low: candle.low, close: candle.close,
    }))
    this.candleSeries.setData(data)
    this.selectedIndex = this.selectedCandles.length - 1
  }

  setTimeframe(timeframeId: string): void {
    const timeframe = this.timeframeOptions.find((item) => item.id === timeframeId)
    if (!timeframe || timeframe.id === this.activeTimeframe) return
    this.activeTimeframe = timeframe.id
    this.selectedCandles = aggregateCandles({ candles: DEMO_CANDLES, intervalSeconds: timeframe.seconds })
    this.setSeriesData()
    this.chart?.timeScale().fitContent()
  }

  resetZoom(): void { this.chart?.timeScale().fitContent() }
}
