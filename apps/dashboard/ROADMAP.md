# Dashboard application roadmap

**Owner:** Dashboard application
**Last reviewed:** 2026-11-30
**Tracking:** [Issue #1623](https://github.com/45s/coinzilla/issues/1623)

## Active priorities

- **Framework-independent architecture audit:** [#2022](https://github.com/45s/coinzilla/issues/2022) / [PR #2025](https://github.com/45s/coinzilla/pull/2025) is in final verification. Keep Angular as a replaceable presentation adapter, isolate browser/runtime effects behind tested platform adapters, and preserve Harvester as the owner of trading behavior.

- **Live Harvester API connectivity:** [#1953](https://github.com/45s/coinzilla/issues/1953) / [PR #1961](https://github.com/45s/coinzilla/pull/1961) keeps runtime/operator/market/provider snapshots live when relational history persistence is unavailable. Persisted-history pages remain explicitly unavailable (HTTP 503) until the database is healthy; the database root cause remains in [#1854](https://github.com/45s/coinzilla/issues/1854).
- **Dashboard Scenario Runner (DSR):** a generic API client. Harvester owns registrations, scenario DTOs, schemas, readiness, simulation, assertions and run evidence. Dashboard consumes the flat catalogue, validates and submits schema-constrained inputs, and renders generic run results. No strategy identifiers/names, strategy-specific UI, domain rules, graphs or trading projections belong in Dashboard. See the [DSR specification](./docs/features/scenario-runner/SPEC.md) and [roadmap](./docs/features/scenario-runner/RUNNER_ROADMAP.md).
- Keep backend/API integration authoritative. Do not add UI-only pause state or call exchange APIs from the browser.

## Recently completed

- **Live Overview workspace:** [#1945](https://github.com/45s/coinzilla/issues/1945) completed in [PR #1947](https://github.com/45s/coinzilla/pull/1947). Overview shows read-only Harvester API health plus authoritative runtime, configured-market and Portfolio snapshots. Total account valuation and historical equity performance remain unavailable because the current read model does not expose them.
- **Scenario Runner foundation and evidence inspection:** [#1836](https://github.com/45s/coinzilla/issues/1836), [PR #1837](https://github.com/45s/coinzilla/pull/1837), [PR #1983](https://github.com/45s/coinzilla/pull/1983). DSR provides schema-driven scenario selection, isolated API execution controls, run history, trace/assertion inspection and complete raw DTO export. All execution and domain semantics remain backend-owned.
- **Compact workspace and navigation:** [PR #2002](https://github.com/45s/coinzilla/pull/2002) refined the DSR layout; [PR #2006](https://github.com/45s/coinzilla/pull/2006) moved primary navigation into the horizontal top bar.
- **GitHub PR link copying:** [#2035](https://github.com/45s/coinzilla/issues/2035) / [PR #2036](https://github.com/45s/coinzilla/pull/2036) adds a compact copy action immediately before PR numbers in open and merged tables; awaiting review and merge.
- **GitHub PR dashboard:** [#2010](https://github.com/45s/coinzilla/issues/2010) tracks the compact workspace and the 2026-11-30 interaction refinement in [PR #2028](https://github.com/45s/coinzilla/pull/2028): distinct selected/unselected chips, independent color selection, square swatches, persisted drag ordering and silent refresh on page re-entry. The earlier [PR #2016](https://github.com/45s/coinzilla/pull/2016) delivered full-width panels and theme-safe controls. Follow-up label-creation polish is tracked in [#2029](https://github.com/45s/coinzilla/issues/2029) / [PR #2030](https://github.com/45s/coinzilla/pull/2030): selected-chip border/text use the configured color, while new labels default to blue and are created from an inline input/Add row. GitHub remains read-only; labels remain local.

## Deferred / not currently tracked

- **Operator-console/full-record inspection:** Dashboard foundation issue [#1623](https://github.com/45s/coinzilla/issues/1623) does not track a persisted Orders/Fills/Commissions inspection feature. Do not present this as active work until it has a dedicated issue; when scoped, render persisted fields from the authoritative backend/API rather than demo-only view models.

## Canonical sources

- Dashboard behavior and setup: [README](./README.md)
- DSR behavior and API boundary: [Scenario Runner specification](./docs/features/scenario-runner/SPEC.md)
- DSR implementation progress: [Scenario Runner roadmap](./docs/features/scenario-runner/RUNNER_ROADMAP.md)
- Current task state: linked GitHub issues and PRs

Detailed prior roadmap history is preserved in [ROADMAP_HISTORY_2026-11-26.md](../../docs/archive/roadmap-history-2026-11-26.md#dashboard-roadmap).
