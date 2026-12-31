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

function requireRecord(options) {
  const { value, label } = options
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`)
  }
}

/**
 * Validate and freeze a copy of OHLC candle data.
 *
 * @param {readonly Candle[]} candles
 * @returns {ReadonlyArray<Readonly<Candle>>}
 */
export function normalizeCandles(candles) {
  if (!Array.isArray(candles)) {
    throw new TypeError("Candles must be an array")
  }

  const normalized = []
  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index]
    requireRecord({
      value: candle,
      label: `Candle at index ${index}`,
    })

    const { open, high, low, close } = candle
    const values = [open, high, low, close]
    if (!values.every(Number.isFinite)
      || high < Math.max(open, close)
      || low > Math.min(open, close)
      || high < low) {
      throw new RangeError(`Candle at index ${index} must contain finite, consistent OHLC values`)
    }

    normalized.push(Object.freeze({
      open,
      high,
      low,
      close,
    }))
  }

  return Object.freeze(normalized)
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
  requireRecord({
    value: options,
    label: "Viewport options",
  })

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

  return Object.freeze({
    startIndex,
    visibleCount,
    totalItems,
  })
}

function validateZoomOptions(options) {
  requireRecord({
    value: options,
    label: "Zoom options",
  })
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

  return {
    current,
    totalItems,
    delta,
    anchorRatio,
    minVisibleCount,
  }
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
  const {
    current,
    totalItems,
    delta,
    anchorRatio,
    minVisibleCount,
  } = validateZoomOptions(options)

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

  return createViewport({
    totalItems,
    visibleCount,
    startIndex,
  })
}

/**
 * Convert a horizontal pointer ratio to an absolute candle index.
 *
 * @param {object} options
 * @param {ChartViewport} options.viewport
 * @param {number} options.pointerRatio
 * @returns {number}
 */
/**
 * Shift a viewport horizontally. Positive deltaItems moves toward earlier candles.
 *
 * @param {object} options
 * @param {ChartViewport} options.viewport
 * @param {number} options.deltaItems
 * @returns {Readonly<ChartViewport>}
 */
export function panViewport(options) {
  requireRecord({
    value: options,
    label: "Pan options",
  })
  const { viewport, deltaItems } = options
  const current = createViewport(viewport)
  if (!Number.isFinite(deltaItems)) {
    throw new RangeError("Pan deltaItems must be finite")
  }
  const maximumStart = current.totalItems - current.visibleCount
  const startIndex = Math.max(0, Math.min(maximumStart,
    current.startIndex - Math.round(deltaItems)))
  if (startIndex === current.startIndex) {
    return current
  }
  return createViewport({
    totalItems: current.totalItems,
    visibleCount: current.visibleCount,
    startIndex,
  })
}

export function selectCandleIndex(options) {
  requireRecord({
    value: options,
    label: "Candle selection options",
  })
  const { viewport, pointerRatio } = options
  const current = createViewport(viewport)

  if (!Number.isFinite(pointerRatio)) {
    throw new RangeError("Pointer ratio must be finite")
  }

  const ratio = Math.max(0, Math.min(1, pointerRatio))
  const visibleIndex = Math.min(current.visibleCount - 1, Math.floor(ratio * current.visibleCount))
  return current.startIndex + visibleIndex
}

function getVisiblePriceDomain(options) {
  const {
    candles,
    viewport,
    paddingRatio,
  } = options

  if (candles.length !== viewport.totalItems) {
    throw new RangeError("Candle count must match viewport totalItems")
  }
  if (!Number.isFinite(paddingRatio) || paddingRatio < 0) {
    throw new RangeError("Price padding ratio must be finite and non-negative")
  }

  const visibleCandles = candles.slice(
    viewport.startIndex,
    viewport.startIndex + viewport.visibleCount,
  )
  const minimum = Math.min(...visibleCandles.map((candle) => candle.low))
  const maximum = Math.max(...visibleCandles.map((candle) => candle.high))
  const padding = (maximum - minimum) * paddingRatio || 1

  return {
    minimum: minimum - padding,
    maximum: maximum + padding,
  }
}

/**
 * Map a vertical pointer ratio to a linearly interpolated price in the visible range.
 *
 * @param {object} options
 * @param {readonly Candle[]} options.candles
 * @param {ChartViewport} options.viewport
 * @param {number} options.pointerRatio
 * @param {number} [options.paddingRatio=0.08]
 * @returns {number}
 */
export function getPriceAtPointer(options) {
  requireRecord({
    value: options,
    label: "Price mapping options",
  })
  const {
    candles,
    viewport,
    pointerRatio,
    paddingRatio = 0.08,
  } = options
  const current = createViewport(viewport)
  const data = normalizeCandles(candles)

  if (!Number.isFinite(pointerRatio)) {
    throw new RangeError("Pointer ratio must be finite")
  }

  const domain = getVisiblePriceDomain({
    candles: data,
    viewport: current,
    paddingRatio,
  })
  const ratio = Math.max(0, Math.min(1, pointerRatio))

  return domain.maximum - ratio * (domain.maximum - domain.minimum)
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

function hasValidGeometryDimensions(options) {
  const {
    width,
    height,
    left,
    right,
    top,
    bottom,
    paddingRatio,
  } = options
  const dimensions = [width, height, left, right, top, bottom, paddingRatio]

  return dimensions.every(Number.isFinite)
    && width > 0
    && height > 0
    && left >= 0
    && right <= width
    && right > left
    && top >= 0
    && bottom <= height
    && bottom > top
    && paddingRatio >= 0
}

function validateGeometryOptions(options) {
  requireRecord({
    value: options,
    label: "Candle geometry options",
  })
  const {
    candles,
    startIndex = 0,
    width = 920,
    height = 360,
    left = 12,
    right = 850,
    top = 18,
    bottom = 320,
    paddingRatio = 0.08,
  } = options

  if (!Number.isInteger(startIndex) || startIndex < 0) {
    throw new RangeError("Candle geometry startIndex must be a non-negative integer")
  }

  if (!hasValidGeometryDimensions({
    width,
    height,
    left,
    right,
    top,
    bottom,
    paddingRatio,
  })) {
    throw new RangeError("Candle geometry bounds, dimensions and padding must be finite and valid")
  }

  return {
    candles: normalizeCandles(candles),
    startIndex,
    left,
    right,
    top,
    bottom,
    paddingRatio,
  }
}

/**
 * Build renderer-independent candle coordinates in a caller-supplied rectangle.
 *
 * @param {object} options
 * @param {readonly Candle[]} options.candles Visible candles only.
 * @param {number} [options.startIndex=0] Absolute index of the first visible candle.
 * @param {number} [options.width=920]
 * @param {number} [options.height=360]
 * @param {number} [options.left=12]
 * @param {number} [options.right=850]
 * @param {number} [options.top=18]
 * @param {number} [options.bottom=320]
 * @param {number} [options.paddingRatio=0.08]
 * @returns {ReadonlyArray<Readonly<CandleGeometry>>}
 */
export function buildCandleGeometry(options) {
  const {
    candles,
    startIndex,
    left,
    right,
    top,
    bottom,
    paddingRatio,
  } = validateGeometryOptions(options)

  if (candles.length === 0) {
    return Object.freeze([])
  }

  const minimum = Math.min(...candles.map((candle) => candle.low))
  const maximum = Math.max(...candles.map((candle) => candle.high))
  const padding = (maximum - minimum) * paddingRatio || 1
  const domainMinimum = minimum - padding
  const domainMaximum = maximum + padding
  const yFor = (value) => bottom
    - ((value - domainMinimum) / (domainMaximum - domainMinimum)) * (bottom - top)
  const slotWidth = (right - left) / candles.length
  const geometry = []

  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index]
    const openY = yFor(candle.open)
    const closeY = yFor(candle.close)
    geometry.push(Object.freeze({
      ...candle,
      index: startIndex + index,
      x: left + slotWidth * (index + 0.5),
      bodyY: Math.min(openY, closeY),
      bodyHeight: Math.max(Math.abs(closeY - openY), 1.5),
      wickTop: yFor(candle.high),
      wickBottom: yFor(candle.low),
      rising: candle.close >= candle.open,
    }))
  }

  return Object.freeze(geometry)
}

function hasValidPriceDomain(options) {
  const { minimum, maximum } = options
  return Number.isFinite(minimum) && Number.isFinite(maximum) && maximum > minimum
}

function hasValidTickCount(options) {
  return Number.isInteger(options.count) && options.count >= 2
}

function hasValidTickCoordinates(options) {
  const { top, bottom } = options
  return Number.isFinite(top) && Number.isFinite(bottom) && bottom > top
}

function hasValidTickPrecision(options) {
  const { precision } = options
  return Number.isInteger(precision) && precision >= 0 && precision <= 100
}

function validatePriceTickOptions(options) {
  requireRecord({
    value: options,
    label: "Price tick options",
  })
  const {
    minimum,
    maximum,
    count = 6,
    top = 18,
    bottom = 320,
    precision = 2,
  } = options
  const validOptions = {
    minimum,
    maximum,
    count,
    top,
    bottom,
    precision,
  }

  if (!hasValidPriceDomain(validOptions)
    || !hasValidTickCount(validOptions)
    || !hasValidTickCoordinates(validOptions)
    || !hasValidTickPrecision(validOptions)) {
    throw new RangeError("Price tick domain, count, coordinates and precision must be valid")
  }

  return validOptions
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
  const {
    minimum,
    maximum,
    count,
    top,
    bottom,
    precision,
  } = validatePriceTickOptions(options)

  const step = (maximum - minimum) / (count - 1)
  const ticks = []

  for (let index = 0; index < count; index += 1) {
    const value = maximum - step * index
    const y = top + (index / (count - 1)) * (bottom - top)
    ticks.push(Object.freeze({
      value,
      y,
      label: value.toFixed(precision),
    }))
  }

  return Object.freeze(ticks)
}

function getInteractionSnapshot(state) {
  return Object.freeze({
    viewport: state.viewport,
    visibleCandles: Object.freeze(state.candles.slice(
      state.viewport.startIndex,
      state.viewport.startIndex + state.viewport.visibleCount,
    )),
    selectedIndex: state.selectedIndex,
    crosshair: state.crosshair,
  })
}

function createZoomHandler({ state, totalItems, minVisibleCount }) {
  return function zoom(options) {
    requireRecord({
      value: options,
      label: "Chart zoom options",
    })
    const {
      delta,
      anchorRatio = 0.5,
    } = options
    const boundedAnchorRatio = Math.max(0, Math.min(1, anchorRatio))

    state.viewport = zoomViewport({
      viewport: state.viewport,
      totalItems,
      delta,
      anchorRatio: boundedAnchorRatio,
      minVisibleCount,
    })
    state.selectedIndex = selectCandleIndex({
      viewport: state.viewport,
      pointerRatio: boundedAnchorRatio,
    })
    state.crosshair = null
    return getInteractionSnapshot(state)
  }
}

function createPanHandler({ state }) {
  return function pan(options) {
    requireRecord({
      value: options,
      label: "Chart pan options",
    })
    state.viewport = panViewport({
      viewport: state.viewport,
      deltaItems: options.deltaItems,
    })
    state.crosshair = null
    state.selectedIndex = Math.min(
      state.viewport.startIndex + state.viewport.visibleCount - 1,
      Math.max(state.viewport.startIndex, state.selectedIndex),
    )
    return getInteractionSnapshot(state)
  }
}

function createInspectHandler({ state, candles }) {
  return function inspect(pointer) {
    requireRecord({
      value: pointer,
      label: "Chart pointer options",
    })
    const {
      horizontalRatio,
      verticalRatio,
    } = pointer

    if (!Number.isFinite(horizontalRatio) || !Number.isFinite(verticalRatio)) {
      throw new RangeError("Chart pointer ratios must be finite")
    }

    if (horizontalRatio < 0 || horizontalRatio > 1 || verticalRatio < 0 || verticalRatio > 1) {
      state.crosshair = null
      return getInteractionSnapshot(state)
    }

    state.selectedIndex = selectCandleIndex({
      viewport: state.viewport,
      pointerRatio: horizontalRatio,
    })
    const visibleIndex = state.selectedIndex - state.viewport.startIndex
    const candleCenterRatio = (visibleIndex + 0.5) / state.viewport.visibleCount
    state.crosshair = Object.freeze({
      candleIndex: state.selectedIndex,
      horizontalRatio: candleCenterRatio,
      verticalRatio,
      price: getPriceAtPointer({
        candles,
        viewport: state.viewport,
        pointerRatio: verticalRatio,
      }),
    })
    return getInteractionSnapshot(state)
  }
}

function createResetHandler({ state, totalItems }) {
  return function reset() {
    state.viewport = createViewport({ totalItems })
    state.selectedIndex = totalItems - 1
    state.crosshair = null
    return getInteractionSnapshot(state)
  }
}

/**
 * Create a framework- and renderer-neutral interaction model for a candle chart.
 * DOM coordinates must be normalized by the renderer before calling this API.
 *
 * @param {object} options
 * @param {readonly Candle[]} options.candles
 * @param {number} [options.minVisibleCount=6]
 * @returns {ChartInteractionModel}
 */
export function createChartInteractionModel(options) {
  requireRecord({
    value: options,
    label: "Chart interaction model options",
  })
  const {
    candles,
    minVisibleCount = 6,
  } = options
  const data = normalizeCandles(candles)
  const totalItems = data.length

  if (totalItems === 0) {
    throw new RangeError("Chart interaction model requires at least one candle")
  }
  if (!Number.isInteger(minVisibleCount) || minVisibleCount < 1 || minVisibleCount > totalItems) {
    throw new RangeError("Chart interaction minimum visible count must fit the dataset")
  }

  const state = {
    viewport: createViewport({ totalItems }),
    selectedIndex: totalItems - 1,
    crosshair: null,
    candles: data,
  }

  return Object.freeze({
    getSnapshot: () => getInteractionSnapshot(state),
    zoom: createZoomHandler({
      state,
      totalItems,
      minVisibleCount,
    }),
    pan: createPanHandler({ state }),
    inspect: createInspectHandler({
      state,
      candles: data,
    }),
    clearInspection: () => {
      state.crosshair = null
      return getInteractionSnapshot(state)
    },
    reset: createResetHandler({
      state,
      totalItems,
    }),
  })
}

/**
 * Build price ticks for the visible candles in a validated viewport.
 *
 * @param {object} options
 * @param {readonly Candle[]} options.candles
 * @param {ChartViewport} options.viewport
 * @param {number} [options.count=6]
 * @param {number} [options.top=18]
 * @param {number} [options.bottom=320]
 * @param {number} [options.precision=2]
 * @param {number} [options.paddingRatio=0.08]
 * @returns {ReadonlyArray<Readonly<PriceTick>>}
 */
export function getPriceTicksForViewport(options) {
  requireRecord({
    value: options,
    label: "Viewport price tick options",
  })
  const {
    candles,
    viewport,
    count = 6,
    top = 18,
    bottom = 320,
    precision = 2,
    paddingRatio = 0.08,
  } = options
  const current = createViewport(viewport)
  const data = normalizeCandles(candles)
  const domain = getVisiblePriceDomain({
    candles: data,
    viewport: current,
    paddingRatio,
  })

  return getPriceTicks({
    minimum: domain.minimum,
    maximum: domain.maximum,
    count,
    top,
    bottom,
    precision,
  })
}
