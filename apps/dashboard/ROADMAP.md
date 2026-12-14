# Dashboard application roadmap

**Owner:** Dashboard application
**Last reviewed:** 2026-12-05
**Tracking:** [Issue #1623](https://github.com/45s/coinzilla/issues/1623)

## Active priorities

- **Persisted trading-history workspace usability:** [#2134](https://github.com/45s/coinzilla/issues/2134) / [PR #2135](https://github.com/45s/coinzilla/pull/2135) keeps the horizontal workspace navigation sticky and improves persisted Fills/Commissions references and HTTP 503 diagnostics. Follow-up [#2136](https://github.com/45s/coinzilla/issues/2136) / [PR #2137](https://github.com/45s/coinzilla/pull/2137) fixes nested vertical scrollbars and sticky-navigation hit testing. Harvester persistence recovery remains independently tracked in [#1854](https://github.com/45s/coinzilla/issues/1854); Dashboard does not fabricate records or change backend persistence.

- **Framework-independent architecture audit:** [#2022](https://github.com/45s/coinzilla/issues/2022) completed in [PR #2025](https://github.com/45s/coinzilla/pull/2025), merged at `452221855b5f6535a8be0d4ca7b1ddaf4da6ac95` from exact PR head `3b059d0ea95b7a2703faf9a556e85d01fdf2d47f`; all architecture, build, test, coverage, strict lint and repository quality gates passed. Angular remains a replaceable presentation adapter; browser/runtime effects are isolated behind tested platform adapters; Harvester remains the owner of trading behavior.

- **Live Harvester API connectivity:** [#1953](https://github.com/45s/coinzilla/issues/1953) / [PR #1961](https://github.com/45s/coinzilla/pull/1961) keeps runtime/operator/market/provider snapshots live when relational history persistence is unavailable. Persisted-history pages remain explicitly unavailable (HTTP 503) until the database is healthy; the database root cause remains in [#1854](https://github.com/45s/coinzilla/issues/1854).
- **Ledger workspace:** [#2039](https://github.com/45s/coinzilla/issues/2039) / [PR #2040](https://github.com/45s/coinzilla/pull/2040). Dashboard displays Harvester-owned per-market weighted-average accounting, open positions, recent persisted executions and per-account history-sync status. Follow-up [#2047](https://github.com/45s/coinzilla/issues/2047) adds complete per-market execution/BUY/SELL counts and an independent MongoDB storage-health panel. Follow-up [#2061](https://github.com/45s/coinzilla/issues/2061) delivers the disposable CRUD probe, redacted diagnostics and truthful sync-start failures. **PR #2140** adds two strictly separated views: MongoDB Positions (persisted execution accounting) and Binance (current Spot balances from Harvester's existing read-only account snapshots). Ledger is MongoDB-only; no SQLite fallback, browser broker/database access or client-side accounting is permitted.
- **Dashboard Scenario Runner (DSR):** [#2076](https://github.com/45s/coinzilla/issues/2076) / [PR #2083](https://github.com/45s/coinzilla/pull/2083). PR #2083 is narrowed to read-only canonical scenario review: metadata/readiness, Given/When/Then/Must not, canonical graph rendering, recent runs and evidence inspection. DSR does not submit runs, edit graphs, manage sessions/profiles or execute batches. HSR remains responsible for automated production-flow scenario execution. Deferred tasks: Residual Conservative category-level duplication audit [#2086](https://github.com/45s/coinzilla/issues/2086), persistent graph sessions/profiles [#2087](https://github.com/45s/coinzilla/issues/2087), and cross-strategy graph proof [#2088](https://github.com/45s/coinzilla/issues/2088). Browser-driven E2E remains blocked until a browser automation harness is available; see the [manual acceptance guide](./docs/features/scenario-runner/MANUAL_ACCEPTANCE.md), [specification](./docs/features/scenario-runner/SPEC.md) and [roadmap](./docs/features/scenario-runner/RUNNER_ROADMAP.md).
- Keep backend/API integration authoritative. Do not add UI-only pause state or call exchange APIs from the browser.

## Recently completed

- **Live Overview workspace:** [#1945](https://github.com/45s/coinzilla/issues/1945) completed in [PR #1947](https://github.com/45s/coinzilla/pull/1947). Overview shows read-only Harvester API health plus authoritative runtime, configured-market and Portfolio snapshots. Total account valuation and historical equity performance remain unavailable because the current read model does not expose them.
- **Scenario Runner foundation and evidence inspection:** [#1836](https://github.com/45s/coinzilla/issues/1836), [PR #1837](https://github.com/45s/coinzilla/pull/1837), [PR #1983](https://github.com/45s/coinzilla/pull/1983). DSR provides schema-driven scenario selection, isolated API execution controls, run history, trace/assertion inspection and complete raw DTO export. All execution and domain semantics remain backend-owned.
- **Compact workspace and navigation:** [PR #2002](https://github.com/45s/coinzilla/pull/2002) refined the DSR layout; [PR #2006](https://github.com/45s/coinzilla/pull/2006) moved primary navigation into the horizontal top bar.
- **GitHub PR link copying:** [#2035](https://github.com/45s/coinzilla/issues/2035) completed in [PR #2036](https://github.com/45s/coinzilla/pull/2036), merged at `d663aeb902706c5f6255069fd29c5cdcde4fcfaf` from exact head `d273aff6e62a37aa002ddd2e5ca9fede021bd259`; all six required workflows passed. Open and merged PR rows copy the canonical URL with accessible success/failure feedback.
- **GitHub PR dashboard:** [#2010](https://github.com/45s/coinzilla/issues/2010) is complete through [PR #2016](https://github.com/45s/coinzilla/pull/2016), [PR #2028](https://github.com/45s/coinzilla/pull/2028) and [PR #2031](https://github.com/45s/coinzilla/pull/2031). The full-width open/merged tables, panel-anchored refresh, fresh fetch on page entry, all-label rendering, independent assignment/recolor controls, persisted drag ordering, selected-chip styling and blue-default label creation are implemented. Follow-up issue [#2029](https://github.com/45s/coinzilla/issues/2029) was completed by merged PR #2031; stale-base PR #2030 was closed unmerged. GitHub remains public read-only; labels remain browser-local.

## Deferred / not currently tracked

- **Full order/fill/commission record explorer:** the Ledger task [#2039](https://github.com/45s/coinzilla/issues/2039) adds market accounting, positions and recent executions, but does not add a full order-detail/commission explorer. Track that broader inspection separately before presenting it as active work; any future page must render authoritative backend/API records.

## Canonical sources

- Dashboard behavior and setup: [README](./README.md)
- DSR behavior and API boundary: [Scenario Runner specification](./docs/features/scenario-runner/SPEC.md)
- DSR implementation progress: [Scenario Runner roadmap](./docs/features/scenario-runner/RUNNER_ROADMAP.md)
- Current task state: linked GitHub issues and PRs

Detailed prior roadmap history is preserved in [ROADMAP_HISTORY_2026-11-26.md](../../docs/archive/roadmap-history-2026-11-26.md#dashboard-roadmap).
