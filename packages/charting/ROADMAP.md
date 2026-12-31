# Charting roadmap

**Owner:** `@coinzilla/charting`

## Current position

Vendor-neutral OHLC data, candle geometry, price ticks, timeframe aggregation and a pure-JavaScript interaction model are implemented. The package has no runtime dependencies and is independent of frameworks, DOM APIs and chart vendors.

## Active priorities

- Maintain native Node.js test and coverage verification for data validation, timeframe aggregation, viewport boundaries, anchored zoom, bounded panning, pointer mapping and interaction state transitions.
- Keep the native SVG renderer and browser lifecycle in the System UI presentation adapter; ensure it consumes only the public neutral contract so another renderer can replace it without core changes.
- Integrate the neutral public contract into System UI without moving chart behavior back into Angular components.

## Boundaries

The core owns validated chart data and renderer-independent viewport, selection, crosshair, timeframe aggregation, zoom, panning and reset behavior. Applications own DOM/browser-event translation and presentation. No chart vendor or framework is part of the package.
