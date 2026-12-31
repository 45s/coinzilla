# @coinzilla/charting

Framework- and renderer-neutral chart data and viewport primitives.

This package is plain JavaScript ESM with JSDoc and a small declaration file for TypeScript consumers. It has no framework, DOM, browser, or chart-vendor dependency. Its functions can be tested with native Node.js.

## Public API

- `normalizeCandles(candles)` validates finite OHLC values and returns a frozen copy.
- `createChartInteractionModel({ candles, minVisibleCount })` owns viewport state, visible-candle selection, pointer selection, crosshair price mapping, anchored zoom, horizontal panning, leave/clear and reset behavior without depending on a framework, DOM or renderer.
- `TIMEFRAMES` exposes the supported `1m`, `5m`, `15m`, `1h`, `4h` and `1d` intervals; `aggregateCandles({ candles, intervalSeconds })` combines timestamped OHLC records into larger buckets. Times are Unix seconds and input candles must be strictly ordered.
- `getPriceTicksForViewport({ candles, viewport, ... })` builds the price scale from the currently visible candles without requiring the application to calculate chart domains.
- `createViewport({ totalItems, visibleCount, startIndex })` creates a validated immutable viewport over a non-empty dataset. By default, all items are visible.
- `zoomViewport({ viewport, totalItems, delta, anchorRatio, minVisibleCount })` changes the visible range while preserving the horizontal pointer anchor as closely as possible. Negative delta zooms in; positive delta zooms out.
- `panViewport({ viewport, deltaItems })` shifts the visible range horizontally and clamps it to the available dataset. Positive movement shifts toward earlier candles.
- `selectCandleIndex({ viewport, pointerRatio })` maps a horizontal ratio to an absolute dataset index. Ratios outside 0–1 are clamped.
- `getPriceAtPointer({ candles, viewport, pointerRatio, paddingRatio })` maps a vertical ratio to a price over the visible candles' padded high/low range. A zero-width price range receives a one-unit fallback pad.

## Example

```js
import {
  createViewport,
  normalizeCandles,
  zoomViewport,
} from "@coinzilla/charting"

const candles = normalizeCandles([
  { open: 10, high: 13, low: 9, close: 12 },
  { open: 12, high: 14, low: 8, close: 10 },
  { open: 10, high: 15, low: 9, close: 14 },
  { open: 14, high: 16, low: 12, close: 13 },
  { open: 13, high: 15, low: 11, close: 12 },
  { open: 12, high: 14, low: 10, close: 13 },
  { open: 13, high: 17, low: 12, close: 16 },
  { open: 16, high: 18, low: 15, close: 17 },
])

const initial = createViewport({ totalItems: candles.length })
// { startIndex: 0, visibleCount: 8, totalItems: 8 }

const zoomed = zoomViewport({
  viewport: initial,
  totalItems: candles.length,
  delta: -1,
  anchorRatio: 0.75,
  minVisibleCount: 3,
})
// { startIndex: 2, visibleCount: 6, totalItems: 8 }
```

The package deliberately does not render charts or access browser APIs. A consuming application translates native pointer/wheel events into normalized ratios and renders the immutable interaction snapshot. The app-level renderer can be replaced without changing this package or its public contract.

## Development

```sh
pnpm --filter @coinzilla/charting test
pnpm --filter @coinzilla/charting test:coverage
```
