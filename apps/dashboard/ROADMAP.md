# Dashboard application roadmap

**Owner:** Dashboard application
**Last reviewed:** 2026-11-29
**Tracking:** [Issue #1623](https://github.com/45s/coinzilla/issues/1623)

## Active dashboard priorities

- **Live Harvester API connectivity:** [#1953](https://github.com/45s/coinzilla/issues/1953) / [PR #1961](https://github.com/45s/coinzilla/pull/1961) addresses dynamic local Dashboard origins and keeps runtime/operator/market/provider snapshots live when relational history persistence is unavailable. Persisted-history pages remain explicitly unavailable (HTTP 503) until the database is healthy; the database root cause remains in [#1854](https://github.com/45s/coinzilla/issues/1854).
- **Scenario Runner / GC Strategy Lab:** active production-flow work is tracked in [#1836](https://github.com/45s/coinzilla/issues/1836) and the [dedicated feature roadmap](./docs/features/gc-strategy-lab/RUNNER_ROADMAP.md). Foundation [PR #1837](https://github.com/45s/coinzilla/pull/1837) is merged into `develop`; the full production adapter/catalogue and trusted OS-level sandbox launcher remain incomplete. Keep execution fail-closed.
- Keep backend/API integration authoritative. Do not add UI-only pause state or call exchange APIs from the browser.

## Scenario graph visualization — 2026-11-28

Issue [#1992](https://github.com/45s/coinzilla/issues/1992) introduced the framework-independent graph model and native SVG rendering. PR [#1996](https://github.com/45s/coinzilla/pull/1996) keeps the graph representation and replaces its editor UI with a read-only graph generated from the currently selected scenario's reviewed guide. Ordered guide steps are connected; no unsupported branch topology or execution progress is invented. The actual run trace remains separate evidence.

## Framework-independent DDD architecture audit — implementation complete, final CI pending

Issue [#2022](https://github.com/45s/coinzilla/issues/2022) / draft [PR #2023](https://github.com/45s/coinzilla/pull/2023) audits Dashboard-owned behavior so Angular remains a replaceable presentation adapter. The architecture contract is documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Completed in the current task branch:

- Shared Operator command selection/validation is owned by a plain TypeScript application module and used by both Bots and Operator.
- Overview and the Bots realtime parser/state transition reuse the framework-independent runtime-status payload validator from the Bots view model; malformed negative timestamps/counts are rejected before a snapshot can become fresh.
- Bots and Overview share a pure realtime state reducer for revision ordering, complete-snapshot application, and unavailable/stale transitions. Bots, Overview, Scenario Runner and Trading History delegate socket lifecycle to a tested reconnecting-WebSocket adapter.
- Market Screener filtering, label rules and preset operations are pure TypeScript model functions with direct unit tests; browser preferences/cookies are handled by a browser adapter.
- Exchanges account filtering and balance/order mapping, plus Open Orders grouping/filtering, are pure view models with direct unit tests.
- Trading History contracts are separated from the Angular API adapter; resource filters, event parsing and record/detail projections are pure modules. Metadata refresh debouncing is isolated in a platform timer adapter.
- Scenario Runner replay eligibility, raw evidence search and transport-event parsing are pure core policies with direct unit tests. Clipboard and download effects use a browser-actions adapter.
- GitHub PR refresh coordination (open/merged requests and partial merged-history failure) and GitHub API rate-limit/error mapping are framework-independent application use cases; snapshot DTOs live in feature contracts. GitHub PRs and the Scenario Runner JSON tree delegate clipboard, browser storage and relative-time timer effects to platform adapters.
- A package architecture guard is included in the Dashboard test and coverage commands; it checks domain/application/core/model modules for Angular/RxJS, browser-runtime and inward-infrastructure dependencies.

The audit has extracted the identified component-owned browser/socket/timer/storage effects from Bots, Overview, Scenario Runner, Trading History, GitHub PRs and the Scenario Runner JSON tree into tested platform adapters. GitHub PR refresh coordination and rate-limit/error mapping are application use cases. The final component-by-component inventory and exact-head verification remain open; do not mark the audit complete until every feature/component boundary, documentation update and required check is reconciled. A prior Repository Quality run failed on checkpoint c787 due strict-lint errors in the architecture guard; those errors were fixed in 5eeb, but the continuation branch has not yet completed final exact-head CI. Keep backend trading policy and safety gates in Harvester; this Dashboard task does not change them.

## Recently completed

- **Live Overview workspace:** [#1945](https://github.com/45s/coinzilla/issues/1945) completed in [PR #1947](https://github.com/45s/coinzilla/pull/1947). Overview now shows read-only Harvester API health plus authoritative runtime, configured-market and Portfolio snapshots. Total account valuation and historical equity performance remain unavailable because the current read model does not expose them.

## Deferred / not currently tracked

- **Operator-console/full-record inspection:** Dashboard foundation issue [#1623](https://github.com/45s/coinzilla/issues/1623) is closed by [PR #1627](https://github.com/45s/coinzilla/pull/1627) and does not track a persisted Orders/Fills/Commissions inspection feature. No matching open Dashboard issue was found. Do not present this as active work until it has a dedicated issue; when scoped, render persisted fields from the authoritative backend/API rather than demo-only view models.

## Canonical sources

- Dashboard behavior and setup: [README](./README.md)
- **Scenario Runner implementation progress:** PR #1887 adds under-target FILLED SELL reconciliation, STOP-persistence failure handling, and BUY-only STOP admission coverage. The full production RS adapter and trusted OS-level sandbox launcher remain incomplete; execution stays fail-closed.
- Feature-specific Scenario Runner implementation and decisions: [Scenario Runner roadmap](./docs/features/gc-strategy-lab/RUNNER_ROADMAP.md)
- Current task state: linked GitHub issues and PRs

Detailed prior roadmap, including completed design decisions and historical runner notes, is preserved in [ROADMAP_HISTORY_2026-11-26.md](../../docs/archive/roadmap-history-2026-11-26.md#dashboard-roadmap).

## Scenario Runner GitHub catalogue refresh — 2026-11-28

Issue [#1986](https://github.com/45s/coinzilla/issues/1986) adds an explicit checkbox to load a read-only Recovery Seller scenario metadata snapshot from the current `develop` commit without restarting Harvester. The snapshot is pinned to one immutable commit SHA and cannot authorize execution; unchecking restores the live Harvester catalogue. GitHub source text is parsed as metadata only and is never evaluated. See the Scenario Runner roadmap for the trust boundary.

## Scenario Runner run-detail presentation — 2026-11-28

The Dashboard Scenario Runner now has an evidence-linked visual run story in PR [#1983](https://github.com/45s/coinzilla/pull/1983), tracked by [issue #1982](https://github.com/45s/coinzilla/issues/1982). The implementation extends the existing framework-independent Scenario Runner application and Angular presentation rather than adding a second runner.

The view keeps execution, assertions, trading lifecycle, accounting/cycle, safety and provenance separate. It exposes individual assertion expected/actual values, source-linked order/decision/cycle evidence, multiple order lifecycles and repeated cycle states. It provides a selectable ordered trace, explicit source-declared branches, per-step source evidence, a recursive JSON tree, search, copy and export. The supplied RS partial-CANCELED fixture is a regression test; the view must not imply a completed cycle, blocked SELL admission, real exchange execution or verified provenance.

PR #1983 was merged into develop (merge commit `719260822dbde2a3be88fc7a264ad945c6b0fba7`). See the feature [Scenario Runner roadmap](./docs/features/gc-strategy-lab/RUNNER_ROADMAP.md) for implementation decisions and exact-head verification evidence.

## Scenario Runner pre-run intent diagrams — 2026-11-28

Issue [#1984](https://github.com/45s/coinzilla/issues/1984) / PR [#1988](https://github.com/45s/coinzilla/pull/1988) adds a source-reviewed explanation for every currently published RS runtime scenario and the preliminary RS-004-011 candidate. The selected scenario now shows its purpose, seeded starting state, deliberate condition/failure, expected flow, expected outcome and limitations before the user runs it. Unknown scenarios remain explicitly unmapped. These intent diagrams are separate from the post-run evidence-linked Run Story and do not change Harvester execution behavior.

## Scenario Runner compact workspace — 2026-11-28

Issue [#2001](https://github.com/45s/coinzilla/issues/2001) / PR [#2002](https://github.com/45s/coinzilla/pull/2002) refines the Scenario Runner presentation after the vertical graph readability work. The page-level title and subtitle are removed because the topbar breadcrumb already identifies the active page. Scenario Runner uses the full Dashboard content width, a compact two-column guide layout on desktop, and smaller graph typography/node geometry. Readiness, source mapping, execution status, intent-vs-evidence labeling, limitations and actual run evidence remain visible. Narrow viewports fall back to a single column. This is a presentation-only change; no execution or trading behavior changes.

## CG-conservative scenario inspection — 2026-11-28

Issue [#2007](https://github.com/45s/coinzilla/issues/2007) / PR [#2008](https://github.com/45s/coinzilla/pull/2008) exposes all eighteen Conservative domain scenarios under the strategy ID `CG-conservative`. Every selected scenario shows its source-declared contract, coverage status and mapped-test evidence. The diagram is a dedicated branched CG strategy flow derived from §9 of the canonical Conservative specification, rather than a flat chain generated from metadata event labels. It shows recovery-SELL admission, late BUY-fill cancellation/reconciliation, exchange-filter/dust decisions, terminal-fill reconciliation, profit validation and retained-inventory completion. The per-scenario contract remains separately inspectable; the graph is visual-only, not an execution trace. All CG entries remain non-executable until an isolated production-flow adapter exists. `GC-aggressive` is reserved for the future aggressive strategy.

## Dashboard horizontal navigation and Scenario Runner workspace — 2026-11-28

Issue [#2005](https://github.com/45s/coinzilla/issues/2005) / PR [#2006](https://github.com/45s/coinzilla/pull/2006) moves the primary workspace navigation into a horizontal top bar while preserving the breadcrumb and existing section/secondary tabs. The fixed sidebar is removed so all pages reclaim its width. Scenario Runner uses a compact Strategy selector, a flexible Scenario selector, and an inline GitHub snapshot revision row. Redundant availability/readiness UI is removed without hiding source mapping, execution status, scenario-specific limitations or actual run evidence. The SVG graph contributes its full calculated height to the document; long scenarios use normal page scrolling rather than a nested graph scrollbar.

## Recovery Seller scenario readability — 2026-11-28

Issue [#1836](https://github.com/45s/coinzilla/issues/1836) / PR [#2009](https://github.com/45s/coinzilla/pull/2009) replaces technical catalogue labels in the Scenario Runner selector with concise business titles. Stable scenario IDs remain visible separately for test/issue traceability. Every currently published RS scenario has a source-reviewed title; unknown scenarios keep their original catalogue name and receive no invented guide. The selected guide continues to distinguish the documented scenario intent from actual run evidence and preserves simulation-only/readiness limitations. No Harvester trading behavior or scenario execution contract changes.

## GitHub PR dashboard layout refinement — 2026-11-28

Issue [#2010](https://github.com/45s/coinzilla/issues/2010) tracks the compact workspace: heading and metadata removed, active PR list prioritized, muted merged history, and a full-height labels panel with refresh anchored bottom-right. PR number links out; title/branch copy text. GitHub remains read-only and custom labels remain local. Follow-up visual refinements are tracked in [PR #2016](https://github.com/45s/coinzilla/pull/2016): full-width panels, left-aligned primary navigation, redundant copy removal, theme-safe label swatches, and polished Labels/Reset controls.
