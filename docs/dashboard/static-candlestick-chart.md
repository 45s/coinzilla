# Static candlestick chart proof of concept

## Purpose

The Trading section exposes a dedicated **Demo** subpage beside **Live Trading**. The demo subpage includes a small static chart to validate basic chart layout and OHLC rendering in the existing Angular dashboard. This is a UI proof of concept, not a market-data feature.

## Data contract

The chart uses `DemoCandle` records with numeric `open`, `high`, `low`, and `close` values. The local `DEMO_CANDLES` constant is deliberately synthetic and deterministic. No timestamp, market symbol, interval, or timeframe is attached to the data.

The chart validates that each candle has finite OHLC values and that its high/low enclose its open/close. Candle direction is determined by `close >= open`.

## Rendering

`DemoCandlestickChartComponent` is rendered by the dashboard shell only on the `trading-demo` page, keeping it separate from live order controls. It is a standalone Angular component with an SVG viewBox. Each record becomes a wick line and a candle-body rectangle. The visible high/low range determines the vertical mapping; small vertical padding prevents extreme candles from touching the chart edges. Price ticks and horizontal grid lines share the same chart coordinates. The SVG scales with the available width and preserves the same internal chart proportions.

## Deliberate limitations

- Synthetic, hard-coded data only; it is labelled as demo data in the UI.
- No market selector, symbol, timeframe, or interval.
- No API, WebSocket, backend, or persistence.
- No indicators, drawings, annotations, crosshair, zoom, pan, or keyboard controls.
- No chart-vendor dependency or adapter.
- The existing trading controls and broker integration are unchanged.

## Local verification

Run from the repository root:

```sh
pnpm --filter @coinzilla/dashboard test
pnpm --filter @coinzilla/dashboard build
```

The focused test file `candlestick-chart.spec.ts` validates candle direction and geometry, malformed OHLC rejection, empty input, and price tick ordering/domain validation.
