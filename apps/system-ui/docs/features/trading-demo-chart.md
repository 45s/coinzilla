# Trading Demo candlestick chart

## Purpose

The Trading Demo subpage is an isolated visual proof of concept for interactive candlestick rendering in System UI. It uses hard-coded synthetic OHLC values and a price scale. Chart data validation, geometry, viewport state, zoom, pointer selection, crosshair and pointer-to-price calculations are provided by the framework- and renderer-neutral vanilla JavaScript package `@coinzilla/charting`.

## Location and safety boundary

Open **Trading → Demo** at `/trading/demo`. The chart is not rendered in the Live Trading Console. The route does not require Harvester availability and does not connect to an exchange.

## Scope

- Interactive OHLC candlesticks with mouse-wheel zoom, a reset-zoom control, and a pointer crosshair.
- Hovering a candle updates the open, high, low, and close readout; the horizontal crosshair includes the interpolated price.
- Synthetic values only; no symbol, timeframe, or market selector.
- No API requests, order controls, drawing tools, or live trading behavior.
- Candle geometry, price ticks, OHLC validation, viewport bounds, anchored zoom and pointer mapping are tested with native Node.js tests in `packages/charting/`.
- The Angular component owns SVG presentation and translates browser events into normalized inputs only; chart state transitions and calculations are implemented in the neutral JavaScript package.
