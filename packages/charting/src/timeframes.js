/**
 * Supported synthetic chart intervals, expressed in seconds.
 * The chart core stays independent of UI frameworks and data vendors.
 */
export const TIMEFRAMES = Object.freeze([
  Object.freeze({
    id: "1m",
    label: "1m",
    seconds: 60,
  }),
  Object.freeze({
    id: "5m",
    label: "5m",
    seconds: 300,
  }),
  Object.freeze({
    id: "15m",
    label: "15m",
    seconds: 900,
  }),
  Object.freeze({
    id: "1h",
    label: "1h",
    seconds: 3600,
  }),
  Object.freeze({
    id: "4h",
    label: "4h",
    seconds: 14400,
  }),
  Object.freeze({
    id: "1d",
    label: "1D",
    seconds: 86400,
  }),
])

function validateTimedCandle(options) {
  const {
    candle,
    index,
    previousTime,
  } = options
  if (candle === null || typeof candle !== "object" || Array.isArray(candle)) {
    throw new TypeError(`Candle at index ${index} must be an object`)
  }

  const {
    time,
    open,
    high,
    low,
    close,
  } = candle
  if (!Number.isFinite(time) || time <= previousTime) {
    throw new RangeError("Candle times must be finite and strictly increasing")
  }
  if (![open, high, low, close].every(Number.isFinite)
    || high < Math.max(open, close)
    || low > Math.min(open, close)
    || high < low) {
    throw new RangeError(`Candle at index ${index} must contain consistent OHLC values`)
  }

  return time
}

/**
 * Aggregate timestamped OHLC candles into a larger interval.
 * Input times are Unix timestamps in seconds and must be strictly increasing.
 *
 * @param {object} options
 * @param {readonly (object & { time: number })[]} options.candles
 * @param {number} options.intervalSeconds
 * @returns {ReadonlyArray<Readonly<{ time: number, open: number, high: number, low: number, close: number }>>}
 */
export function aggregateCandles(options) {
  if (options === null || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("Timeframe aggregation options must be an object")
  }
  const {
    candles,
    intervalSeconds,
  } = options
  if (!Array.isArray(candles)) {
    throw new TypeError("Candles must be an array")
  }
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 1) {
    throw new RangeError("Candle interval must be a positive integer number of seconds")
  }

  const buckets = []
  let current = null
  let previousTime = -Infinity

  for (let index = 0; index < candles.length; index += 1) {
    const candle = candles[index]
    const time = validateTimedCandle({
      candle,
      index,
      previousTime,
    })
    previousTime = time
    const bucketTime = Math.floor(time / intervalSeconds) * intervalSeconds

    if (current === null || current.time !== bucketTime) {
      current = {
        time: bucketTime,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      }
      buckets.push(current)
    } else {
      current.high = Math.max(current.high, candle.high)
      current.low = Math.min(current.low, candle.low)
      current.close = candle.close
    }
  }

  return Object.freeze(buckets.map((candle) => Object.freeze(candle)))
}
