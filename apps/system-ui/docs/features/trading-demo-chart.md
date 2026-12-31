# Trading Demo candlestick chart

## Purpose

The Trading Demo subpage is an isolated visual proof of concept for static candlestick rendering in System UI. It uses hard-coded synthetic OHLC values and a price scale.

## Location and safety boundary

Open **Trading → Demo** at `/trading/demo`. The chart is not rendered in the Live Trading Console. The route does not require Harvester availability and does not connect to an exchange.

## Scope

- Static OHLC candlesticks and a vertical price scale.
- Synthetic values only; no symbol, timeframe, or market selector.
- No API requests, order controls, drawing tools, or live trading behavior.
- Geometry and price-scale validation are covered by unit tests.
