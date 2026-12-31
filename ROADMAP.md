# Repository roadmap

**Scope:** cross-workspace priorities only. App/package implementation backlogs belong in their owning roadmap and GitHub issues.
**Last reviewed:** 2026-12-30
**Target branch:** `develop`

> This page is an index, not a second task tracker. The full pre-cleanup roadmap was preserved at [ROOT_ROADMAP_HISTORY_2026-11-26](docs/archive/roadmap-history-2026-11-26.md#root-roadmap).

> **Harvester priority override (2026-11-27):** When Harvester trading is broken, its only active P0 is restoring correct current-process trading. Recovery/restart restoration, durable facts/Journal, SQLite/relational history, projections, and account-wide history reconstruction are secondary and must not delay that fix. See [Harvester TRADING_FIRST](apps/harvester/docs/operations/trading-first.md), [Harvester roadmap](apps/harvester/ROADMAP.md), and incident [#1962](https://github.com/45s/coinzilla/issues/1962). The cross-workspace backlog below does not override this app-level P0.

## Active cross-workspace priorities

1. **Repository-wide scenario catalog** — continue source-grounded behavior mapping and named-test traceability in [#1783](https://github.com/45s/coinzilla/issues/1783) and the [Scenario Catalog](docs/testing/SCENARIO_CATALOG.md).
2. **Legacy Position Reducer (historical RS) scenario coverage** — Harvester-owned matrix and evidence remain active in [#1780](https://github.com/45s/coinzilla/issues/1780). Production BUY-fill durability and fail-closed persistence APPLICATION scenarios RS-002-022/023 are merged in [PR #2019](https://github.com/45s/coinzilla/pull/2019) (merge commit `f679eceda59942c1aede96341c09ca14c60e8083`); exact final PR head `a481ec848e50e4ec12d3d82b96e5a149b4ecfbd9` passed all six required workflows. The cases remain TEST-MAPPED, not VERIFIED, pending assertion-level review in the broader RS matrix. Restart/replay restoration and third-asset commission quote valuation remain deferred/unsupported. Use the completed, canonical [Domain Scenario Testing methodology](docs/testing/DOMAIN_SCENARIO_TESTING.md) rather than redefining it.
3. **Executable CLI source identity** — continue the source-identity contract and acceptance work in [#1631](https://github.com/45s/coinzilla/issues/1631).
4. **Multi-provider Harvester execution and market-data routing** — owned by Harvester; canonical backlog [#1339](https://github.com/45s/coinzilla/issues/1339) and [Harvester roadmap](apps/harvester/ROADMAP.md).
5. **Harvester pre-launch component selection** — [#1964](https://github.com/45s/coinzilla/issues/1964), [Harvester roadmap](apps/harvester/ROADMAP.md), and the [source-audited configuration matrix](apps/harvester/docs/architecture/COMPONENT_CONFIGURATION_MATRIX.md); the shipped master recovery switch disables historical recovery work while preserving current-session trading/accounting, initial PREFLIGHT, Journal durability and process ownership.
6. **Harvester-hosted YouTube integration** — the complete System UI + Harvester workflow shipped in [PR #2179](https://github.com/45s/coinzilla/pull/2179) (merged 2026-12-20): multi-account Google OAuth, encrypted credentials, explicitly assigned comments, individually confirmed YouTube submissions and durable history. [PR #2316](https://github.com/45s/coinzilla/pull/2316) removes the unnecessary local pairing secret; the first request from an exact allowlisted loopback System UI origin provisions an independent browser session while loopback binding, Host/Origin/Fetch Metadata validation, HttpOnly cookies and CSRF protection remain. [PR #2315](https://github.com/45s/coinzilla/pull/2315) improves safe provider-specific rejection diagnostics and the video workspace, and adds pinned Gitleaks scanning of complete Git history on pull requests, pushes to `main` and `develop`, scheduled runs and manual dispatch. Follow-up [PR #2279](https://github.com/45s/coinzilla/pull/2279) tightens the Harvester DDD boundary and diagnostics, preserves the initiating System UI origin across OAuth failures, and binds the shared Harvester API on separate IPv4/IPv6 loopback sockets. YouTube remains optional and independent of trading-history persistence. Deployment-owned OAuth consent verification remains a deployment acceptance task; shared Google OAuth transport stays in [Google Services](packages/google-services/ROADMAP.md).
7. **Compact dual-store broker history** — [#2207](https://github.com/45s/coinzilla/issues/2207) / [PR #2207](https://github.com/45s/coinzilla/pull/2207) unifies broker-authoritative compact position/pending-order projections across independent SQLite and MongoDB stores, with startup/manual/live synchronization, rebuild recovery, explicit coverage and per-store health. See the [Harvester persistence contract](apps/harvester/docs/persistence/ledger.md) and [System UI Ledger specification](apps/system-ui/docs/features/ledger/SPEC.md).
8. **Release readiness** — [PR #1662](https://github.com/45s/coinzilla/pull/1662) was closed without merge on 2026-11-27. No active release PR exists; reconcile the `main`/`develop` divergence (7,371 commits ahead / 1 behind at this review) before the next promotion. CodeQL was disabled by the repository owner and is no longer an automated release check; this does not clear historical alerts.

**Completed governance:** initiative [#1568](https://github.com/45s/coinzilla/issues/1568) (S-0 through S-10) and recurring review [#1633](https://github.com/45s/coinzilla/issues/1633) are closed/merged. The [engineering standards matrix](docs/engineering/ENGINEERING_STANDARDS_MATRIX.md) remains the canonical standards index; the owner-confirmed CodeQL disablement, ruleset verification limits, and deferred JSDoc pilot are recorded in the [governance review](docs/engineering/REPOSITORY_GOVERNANCE_REVIEW.md), not as active roadmap tasks. The exchange-neutral Broker API initiative [#1446](https://github.com/45s/coinzilla/issues/1446) is complete; its contract remains in [BROKER_API.md](packages/brokers/BROKER_API.md), while Bitunix safety blockers remain tracked separately.

## Ownership map

| Area | Canonical roadmap / contract |
| --- | --- |
| Harvester | [apps/harvester/ROADMAP.md](apps/harvester/ROADMAP.md) |
| System UI | [apps/system-ui/ROADMAP.md](apps/system-ui/ROADMAP.md) |
| Google Services | [packages/google-services/ROADMAP.md](packages/google-services/ROADMAP.md) |
| Brokers | [packages/brokers/ROADMAP.md](packages/brokers/ROADMAP.md) |
| Other shared packages | Each package's `ROADMAP.md`, `README.md`, and `AGENTS.md` |
| Cross-workspace engineering | [Engineering standards](ENGINEERING_STANDARDS.md), [standards matrix](docs/engineering/ENGINEERING_STANDARDS_MATRIX.md) |
| Agent collaboration | [AI agent workflow](AI_AGENT_WORKFLOW.md) |
| Documentation policy | [Documentation governance](docs/DOCUMENTATION_GOVERNANCE.md) |

## Roadmap maintenance

- Keep only current priorities, blockers, owner, and links here.
- Do not copy detailed task plans, implementation history, test logs, or completed issue narratives into this file.
- GitHub Issues are the task/status source of truth; accepted specifications and ADRs are the behavior/decision source of truth.
- When work completes, update the owning issue/roadmap and remove it from active priorities. Preserve significant historical evidence in its existing audit or history record.
- Review this index monthly and verify every linked priority is still open and relevant.
