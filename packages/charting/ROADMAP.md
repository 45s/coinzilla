# Charting roadmap

**Owner:** `@coinzilla/charting`

## Current position

Initial vendor-neutral OHLC data and viewport primitives are implemented in JavaScript. The package has no runtime dependencies and is independent of frameworks, DOM APIs and chart vendors.

## Active priorities

- Complete native Node.js test and coverage verification for data validation, viewport boundaries, anchored zoom and pointer mapping.
- Keep the native SVG renderer and browser lifecycle in the System UI presentation adapter; ensure it consumes only the public neutral contract so another renderer can replace it without core changes.
- Integrate the neutral public contract into System UI without moving chart behavior back into Angular components.

## Boundaries

The core owns validated chart data and renderer-independent viewport/interaction calculations. Renderer adapters own DOM, rendering, vendor APIs, event translation and resource cleanup. Applications own presentation and framework-specific composition.
