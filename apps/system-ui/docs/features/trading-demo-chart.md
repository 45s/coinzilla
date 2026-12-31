# Trading Demo candlestick chart

## Purpose

The Trading Demo subpage is an isolated visual proof of concept for interactive candlestick rendering in System UI. It uses hard-coded synthetic OHLC values and a price scale. Chart data validation, geometry, viewport state, zoom, pointer selection, crosshair and pointer-to-price calculations are provided by the framework- and renderer-neutral vanilla JavaScript package `@coinzilla/charting`.

## Location and safety boundary

Open **Trading → Demo** at `/trading/demo`. The chart is not rendered in the Live Trading Console. The route does not require Harvester availability and does not connect to an exchange.

## Scope

- Candlesticks only, with `1m`, `5m`, `15m`, `1h`, `4h` and `1D` timeframe selectors. The demo creates a deterministic synthetic one-minute OHLC series and aggregates it in the neutral chart package.
- Mouse-wheel and +/- controls zoom around the pointer/center; left-button dragging pans candle history; Reset restores the selected timeframe's full range.
- Hovering a candle updates the open, high, low, and close readout; the crosshair includes the interpolated price and selected candle time.
- The chart keeps a minimum visible-candle count where the selected timeframe has enough data; the daily demo interval has one aggregated candle.
- No API requests, order controls, drawing tools, or live trading behavior.
- Candle geometry, price ticks, OHLC validation, timeframe aggregation, viewport bounds, anchored zoom, bounded panning and pointer mapping are tested with native Node.js tests in `packages/charting/`.
- The Angular component owns SVG presentation and translates browser events into normalized inputs only; chart state transitions and calculations are implemented in the neutral JavaScript package.
