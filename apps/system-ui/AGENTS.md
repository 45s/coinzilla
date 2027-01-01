# System UI application instructions

This file adds System UI-specific constraints. Repository-wide engineering, task, documentation, module-boundary, testing and branch requirements remain defined by the canonical documents linked from the root [AGENTS.md](../../AGENTS.md).

## Ownership

Use the repository [architecture ownership registry](../../architecture/ownership-registry.json) to identify System UI source ownership, framework-independent layers, public contracts, architecture documentation and verification commands. Update the registry in the same PR when these boundaries change.

- This domain owns the Angular web application under `apps/system-ui/`, its UI state, view models, typed API client contracts, frontend tests and application documentation.
- The System UI is a client of backend application APIs. It does not own trading decisions, exchange integration, database persistence, or Harvester runtime lifecycle.
- Keep Harvester strategy and operator behavior in `apps/harvester/`; keep broker protocol behavior in `packages/brokers/`; keep persistence mechanics in `packages/db/`.
- Do not import Harvester private source files, connect directly to SQLite/database files, or call broker/exchange APIs from the browser.
- Future order and operator commands must go through authenticated backend endpoints that invoke existing application use cases and enforce the existing safety invariants. A UI affordance is never authorization to submit an order.

## Current implementation boundary

- Overview is a live, read-only Harvester workspace. It obtains API reachability and runtime status from the existing `/api/v1/trading/operator/status` endpoint and consumes validated runtime, configured-market and Portfolio snapshots from the existing `/api/v1/trading/events` WebSocket. It must not fall back to demo data or render fabricated health, runtime, market, Portfolio, valuation or performance values. Keep API reachability, runtime status, WebSocket connectivity and valid-snapshot freshness distinct; none implies exchange readiness or trading authorization. See the [System UI README](README.md#current-state) for the current user-facing contract and operational setup.
- Orders, Fills, and Commissions are read-only client pages backed by Harvester's unauthenticated, versioned, loopback-only `/api/v1` contract. They display persisted API responses only and never fall back to demo fixtures. If relational history persistence is unavailable, the API returns an explicit 503 instead of fabricated empty records.
- Do not present mock values as live account, exchange, service-health, or trading-runtime observations.
- Do not add bearer-token handling or browser-stored credentials to Harvester's deliberately unauthenticated trading-history API. Do not commit secrets, API credentials, production environment values, or user-specific configuration.
- YouTube Manager is the optional Harvester-hosted exception under `/api/v1/youtube-manager`: it provisions an HttpOnly per-browser session on the first request from an exact configured loopback System UI origin, and validates CSRF on mutations, with a dedicated YouTube-owned SQLite database independent of trading-history persistence. Keep OAuth, credentials, persistence and submission decisions in Harvester; never add bearer tokens or browser storage. Its navigation is gated by Harvester API availability.
- Display TESTNET/LIVE from Harvester API metadata. Do not infer trading readiness from HTTP connectivity.
- Browser code must not access SQLite/database files, import Harvester-private modules, or call brokers/exchanges.
- The GitHub PRs page is a public, unauthenticated, read-only GitHub REST client. It must never send credentials or mutate GitHub; System UI-local labels stay in browser storage and are not GitHub labels.

## Development

Run commands from the repository root with the pinned pnpm version:

```sh
pnpm install
pnpm --filter @coinzilla/system-ui start
pnpm --filter @coinzilla/system-ui build
pnpm --filter @coinzilla/system-ui test
pnpm --filter @coinzilla/system-ui test:coverage
```

Use standalone Angular components, strict TypeScript/template checking, feature-oriented folders and colocated tests. Prefer Angular signals for local reactive state when state is introduced; avoid adding global state infrastructure until a real cross-feature requirement exists.

## Required reading

Before System UI changes, read this roadmap, root [AGENTS.md](../../AGENTS.md), every applicable nested `AGENTS.md`, and the canonical standards for each affected owner. If scope expands into Harvester, Brokers, DB, authentication, API contracts, CI, or another owned domain, inspect that domain's instructions, roadmap, implementation, consumers and tests before proceeding.

## Framework-independent architecture and DDD — mandatory for all System UI work

- **UI-framework independence is a mandatory architectural rule.** Business logic, domain rules, use cases, application orchestration, validation, calculations, state transitions, scenario execution, graph/scenario transformation and business-facing contracts MUST NOT depend on Angular or any UI framework. This applies to every System UI task.
- Apply DDD and clean architecture for every task: isolate domain concepts/rules; use application/use-case orchestration; define ports/contracts at boundaries; implement framework, transport, persistence and UI adapters outside the domain/application core. Follow canonical repository standards.
- Angular components/directives/templates MUST be presentation adapters: render state, capture interaction and delegate. No business rules, scenario parsing/normalization, graph semantics, validation, calculations, runner logic, business state transitions, or workflow orchestration in components, templates or framework-bound stores/services.
- Keep business logic in plain TypeScript modules/classes/functions with no Angular imports, DI decorators, signals, RxJS framework bindings, DOM APIs or component types in domain/application core. Angular may adapt UI state/events at the boundary; core contracts remain framework-neutral.
- Prefer domain/application modules and ports; Angular-specific wiring belongs in adapters/composition. Unit-test domain/application behavior without Angular TestBed, rendering, browser or UI-framework dependencies wherever feasible.
- **Framework swap invariant:** replacing Angular with React, Vue, another UI framework or non-framework UI must require replacing/reworking presentation and framework adapters only. It MUST NOT require changing business/domain/application logic, scenario contracts, core tests or business behavior. Record and resolve any blocker to this invariant before implementation.
- Explicitly review dependency direction and framework leakage, and test core independently. Enforce the boundary with architecture tests/static checks where practical.

## Scenario Runner DTO boundary — mandatory

- The System UI Scenario Runner (DSR) is a generic client of Harvester's versioned Scenario Runner API. Harvester owns registrations, scenario definitions, business metadata, input schemas, execution readiness, simulation workers, assertions, trace semantics and run evidence.
- System UI may model and render only the published transport DTO contract. A generic Strategy filter is allowed only from backend-published `strategyKey` and `strategyName` metadata. Never hardcode strategy names/keys, infer scenario membership, or add strategy-specific selectors, scenario definitions, domain classifications, trading projections, business rules, graphs, source parsing or fixtures.
- The HTTP contract's `strategyId` remains an opaque routing token. Translate it to `registrationId` only inside the HTTP adapter; application/domain/presentation code must not display or interpret it. Use the separate backend-published `strategyKey` for generic filtering and `strategyName` for display.
- Present a flat scenario catalogue from backend DTOs. Use the supplied input schema and executable readiness; submit the selected DTO through the API. Treat unknown metadata and result fields as data and preserve them in raw JSON inspection.
- Generic graph visualization and manual transition selection are allowed only when a graph is published or validated by Harvester. The canonical graph embedded in a scenario is immutable from DSR. Users may create, edit, duplicate and delete separate reusable graph definitions through the Harvester workspace API; DSR must not infer graph structure or evaluate node semantics/guards, and must not expose edits to canonical expected-state/assertion oracles. Harvester rejects reusable definitions that alter or remove those oracles. Users may also author reusable input/event-path profiles and manage graph sessions only through the Harvester workspace API. All graph validation, guard evaluation, execution and durable storage remain backend-owned.
- Run presentation is generic: status, backend-provided assertions, trace entries, diagnostics and complete source payload. Do not infer trading lifecycle, accounting, safety or strategy decisions from arbitrary result fields.
- Do not add GitHub as a second scenario source. The API is authoritative for discovery and execution.

## Repository workflow

Follow the root [AGENTS.md](../../AGENTS.md) and [AI_AGENT_WORKFLOW.md](../../AI_AGENT_WORKFLOW.md) for instruction discovery, branch freshness, PR targets and review/merge ownership. This file adds System UI-specific ownership and framework-independent architecture constraints only.
