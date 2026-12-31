/**
 * @typedef {object} Candle
 * @property {number} open
 * @property {number} high
 * @property {number} low
 * @property {number} close
 */

/**
 * @typedef {object} ChartViewport
 * @property {number} startIndex
 * @property {number} visibleCount
 * @property {number} totalItems
 */

/**
 * Validate and freeze a copy of OHLC candle data.
 *
 * @param {Candle[]} candles
 * @returns {ReadonlyArray<Readonly<Candle>>}
 * @throws {TypeError|RangeError} When the dataset or an OHLC record is invalid.
 */
export function normalizeCandles(candles) {
  if (!Array.isArray(candles)) {
    throw new TypeError("Candles must be an array")
  }

  return Object.freeze(candles.map((candle, index) => {
    if (candle === null || typeof candle !== "object" || Array.isArray(candle)) {
      throw new TypeError(`Candle at index ${index} must be an object`)
    }

    const { open, high, low, close } = candle
    const values = [open, high, low, close]
    if (!values.every(Number.isFinite)
      || high < Math.max(open, close)
      || low > Math.min(open, close)
      || high < low) {
      throw new RangeError(`Candle at index ${index} must contain finite, consistent OHLC values`)
    }

    return Object.freeze({ open, high, low, close })
  }))
}

/**
 * Create a validated viewport over a non-empty dataset.
 *
 * @param {object} options
 * @param {number} options.totalItems
 * @param {number} [options.visibleCount]
 * @param {number} [options.startIndex]
 * @returns {Readonly<ChartViewport>}
 */
export function createViewport(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Viewport options must be an object")
  }

  const {
    totalItems,
    visibleCount = totalItems,
    startIndex = 0,
  } = options

  if (!Number.isInteger(totalItems) || totalItems < 1) {
    throw new RangeError("Viewport totalItems must be a positive integer")
  }
  if (!Number.isInteger(visibleCount) || visibleCount < 1 || visibleCount > totalItems) {
    throw new RangeError("Viewport visibleCount must be within the dataset")
  }
  if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex + visibleCount > totalItems) {
    throw new RangeError("Viewport startIndex must select a complete range within the dataset")
  }

  return Object.freeze({ startIndex, visibleCount, totalItems })
}

/**
 * Zoom a viewport while keeping the selected horizontal anchor as stable as possible.
 * Negative delta zooms in; positive delta zooms out.
 *
 * @param {object} options
 * @param {ChartViewport} options.viewport
 * @param {number} options.totalItems
 * @param {number} options.delta
 * @param {number} [options.anchorRatio=0.5] Horizontal pointer position from 0 through 1.
 * @param {number} [options.minVisibleCount] Minimum number of visible items.
 * @returns {Readonly<ChartViewport>}
 */
export function zoomViewport(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Zoom options must be an object")
  }

  const {
    viewport,
    totalItems,
    delta,
    anchorRatio = 0.5,
    minVisibleCount = Math.min(6, totalItems),
  } = options

  const current = createViewport(viewport)
  if (current.totalItems !== totalItems) {
    throw new RangeError("Viewport totalItems must match the zoom dataset")
  }
  if (!Number.isFinite(delta)) {
    throw new RangeError("Zoom delta must be finite")
  }
  if (!Number.isFinite(anchorRatio) || anchorRatio < 0 || anchorRatio > 1) {
    throw new RangeError("Zoom anchorRatio must be between zero and one")
  }
  if (!Number.isInteger(minVisibleCount) || minVisibleCount < 1 || minVisibleCount > totalItems) {
    throw new RangeError("Zoom minVisibleCount must be within the dataset")
  }
  if (delta === 0) {
    return current
  }

  const step = Math.max(2, Math.round(current.visibleCount * 0.18))
  const visibleCount = delta < 0
    ? Math.max(minVisibleCount, current.visibleCount - step)
    : Math.min(totalItems, current.visibleCount + step)

  if (visibleCount === current.visibleCount) {
    return current
  }

  const anchorIndex = current.startIndex + anchorRatio * current.visibleCount
  const maximumStart = totalItems - visibleCount
  const startIndex = Math.max(0, Math.min(maximumStart,
    Math.round(anchorIndex - anchorRatio * visibleCount)))

  return createViewport({ totalItems, visibleCount, startIndex })
}

/**
 * Convert a horizontal pointer ratio to an absolute candle index.
 *
 * @param {object} options
 * @param {ChartViewport} options.viewport
 * @param {number} options.pointerRatio
 * @returns {number}
 */
export function selectCandleIndex(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Candle selection options must be an object")
  }

  const { viewport, pointerRatio } = options
  const current = createViewport(viewport)
  if (!Number.isFinite(pointerRatio)) {
    throw new RangeError("Pointer ratio must be finite")
  }

  const ratio = Math.max(0, Math.min(1, pointerRatio))
  const visibleIndex = Math.min(current.visibleCount - 1, Math.floor(ratio * current.visibleCount))
  return current.startIndex + visibleIndex
}

/**
 * Map a vertical pointer ratio to a linearly interpolated price in the visible range.
 *
 * @param {object} options
 * @param {Candle[]} options.candles
 * @param {ChartViewport} options.viewport
 * @param {number} options.pointerRatio
 * @param {number} [options.paddingRatio=0.08]
 * @returns {number}
 */
export function getPriceAtPointer(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Price mapping options must be an object")
  }

  const {
    candles,
    viewport,
    pointerRatio,
    paddingRatio = 0.08,
  } = options
  const current = createViewport(viewport)
  const data = normalizeCandles(candles)

  if (data.length !== current.totalItems) {
    throw new RangeError("Candle count must match viewport totalItems")
  }
  if (!Number.isFinite(pointerRatio)) {
    throw new RangeError("Pointer ratio must be finite")
  }
  if (!Number.isFinite(paddingRatio) || paddingRatio < 0) {
    throw new RangeError("Price padding ratio must be finite and non-negative")
  }

  const visibleCandles = data.slice(current.startIndex, current.startIndex + current.visibleCount)
  const minimum = Math.min(...visibleCandles.map((candle) => candle.low))
  const maximum = Math.max(...visibleCandles.map((candle) => candle.high))
  const padding = (maximum - minimum) * paddingRatio || 1
  const domainMinimum = minimum - padding
  const domainMaximum = maximum + padding
  const ratio = Math.max(0, Math.min(1, pointerRatio))

  return domainMaximum - ratio * (domainMaximum - domainMinimum)
}

/**
 * @typedef {Candle & {
 *   index: number,
 *   x: number,
 *   bodyY: number,
 *   bodyHeight: number,
 *   wickTop: number,
 *   wickBottom: number,
 *   rising: boolean
 * }} CandleGeometry
 */

/**
 * Build renderer-independent candle coordinates in a caller-supplied rectangle.
 *
 * @param {object} options
 * @param {Candle[]} options.candles Visible candles only.
 * @param {number} [options.startIndex=0] Absolute index of the first visible candle.
 * @param {number} [options.width=920]
 * @param {number} [options.height=360]
 * @param {number} [options.left=12]
 * @param {number} [options.right=850]
 * @param {number} [options.top=18]
 * @param {number} [options.bottom=320]
 * @param {number} [options.candleWidth=15]
 * @param {number} [options.paddingRatio=0.08]
 * @returns {ReadonlyArray<Readonly<CandleGeometry>>}
 */
export function buildCandleGeometry(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Candle geometry options must be an object")
  }

  const {
    candles,
    startIndex = 0,
    width = 920,
    height = 360,
    left = 12,
    right = 850,
    top = 18,
    bottom = 320,
    candleWidth = 15,
    paddingRatio = 0.08,
  } = options
  const data = normalizeCandles(candles)

  if (data.length === 0) {
    return Object.freeze([])
  }
  if (!Number.isInteger(startIndex) || startIndex < 0) {
    throw new RangeError("Candle geometry startIndex must be a non-negative integer")
  }
  if (![width, height, left, right, top, bottom, candleWidth, paddingRatio].every(Number.isFinite)
    || width <= 0 || height <= 0 || left < 0 || right > width || right <= left
    || top < 0 || bottom > height || bottom <= top || candleWidth <= 0 || paddingRatio < 0) {
    throw new RangeError("Candle geometry bounds, dimensions and padding must be finite and valid")
  }

  const minimum = Math.min(...data.map((candle) => candle.low))
  const maximum = Math.max(...data.map((candle) => candle.high))
  const padding = (maximum - minimum) * paddingRatio || 1
  const domainMinimum = minimum - padding
  const domainMaximum = maximum + padding
  const yFor = (value) => bottom
    - ((value - domainMinimum) / (domainMaximum - domainMinimum)) * (bottom - top)
  const slotWidth = (right - left) / data.length

  return Object.freeze(data.map((candle, index) => {
    const openY = yFor(candle.open)
    const closeY = yFor(candle.close)
    return Object.freeze({
      ...candle,
      index: startIndex + index,
      x: left + slotWidth * (index + 0.5),
      bodyY: Math.min(openY, closeY),
      bodyHeight: Math.max(Math.abs(closeY - openY), 1.5),
      wickTop: yFor(candle.high),
      wickBottom: yFor(candle.low),
      rising: candle.close >= candle.open,
    })
  }))
}

/**
 * Create descending price ticks and their vertical coordinates.
 *
 * @param {object} options
 * @param {number} options.minimum
 * @param {number} options.maximum
 * @param {number} [options.count=6]
 * @param {number} [options.top=18]
 * @param {number} [options.bottom=320]
 * @param {number} [options.precision=2]
 * @returns {ReadonlyArray<Readonly<{ value: number, y: number, label: string }>>}
 */
export function getPriceTicks(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Price tick options must be an object")
  }

  const {
    minimum,
    maximum,
    count = 6,
    top = 18,
    bottom = 320,
    precision = 2,
  } = options

  if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || maximum <= minimum
    || !Number.isInteger(count) || count < 2
    || !Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top
    || !Number.isInteger(precision) || precision < 0 || precision > 100) {
    throw new RangeError("Price tick domain, count, coordinates and precision must be valid")
  }

  const step = (maximum - minimum) / (count - 1)
  return Object.freeze(Array.from({ length: count }, (_, index) => {
    const value = maximum - step * index
    const y = top + (index / (count - 1)) * (bottom - top)
    return Object.freeze({ value, y, label: value.toFixed(precision) })
  }))
}
