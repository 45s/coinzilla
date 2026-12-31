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

export function normalizeCandles(candles: readonly Candle[]): ReadonlyArray<Readonly<Candle>>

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
  candles: readonly Candle[]
  viewport: ChartViewport
  pointerRatio: number
  paddingRatio?: number
}): number

export interface CandleGeometry extends Candle {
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

export function buildCandleGeometry(options: {
  candles: readonly Candle[]
  startIndex?: number
  width?: number
  height?: number
  left?: number
  right?: number
  top?: number
  bottom?: number
  candleWidth?: number
  paddingRatio?: number
}): ReadonlyArray<Readonly<CandleGeometry>>

export function getPriceTicks(options: {
  minimum: number
  maximum: number
  count?: number
  top?: number
  bottom?: number
  precision?: number
}): ReadonlyArray<Readonly<PriceTick>>
