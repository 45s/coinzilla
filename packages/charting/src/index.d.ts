export interface Candle {
  readonly open: number
  readonly high: number
  readonly low: number
  readonly close: number
}

export interface ChartViewport {
  readonly startIndex: number
  readonly visibleCount: number
  readonly totalItems: number
}

export function normalizeCandles(candles: Candle[]): ReadonlyArray<Readonly<Candle>>

export function createViewport(options: {
  totalItems: number
  visibleCount?: number
  startIndex?: number
}): Readonly<ChartViewport>

export function zoomViewport(options: {
  viewport: ChartViewport
  totalItems: number
  delta: number
  anchorRatio?: number
  minVisibleCount?: number
}): Readonly<ChartViewport>

export function selectCandleIndex(options: {
  viewport: ChartViewport
  pointerRatio: number
}): number

export function getPriceAtPointer(options: {
  candles: Candle[]
  viewport: ChartViewport
  pointerRatio: number
  paddingRatio?: number
}): number
