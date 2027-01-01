# System UI architecture

**Owner:** System UI application
**Status:** Architecture contract for current and future System UI features
**Scope:** apps/system-ui/ only

## Goal

Angular is a replaceable presentation technology, not the owner of System UI business behavior. Replacing Angular with React, Vue, or a non-framework client must not require rewriting domain rules, application use cases, framework-independent contracts, or their tests.

The System UI is a client of Harvester and public GitHub read APIs. It does not own trading decisions, exchange integration, or persistence. Backend-owned trading behavior remains behind Harvester's existing application/API boundaries.

## Dependency direction

The required direction is inward: presentation and infrastructure depend on application/domain contracts; the core does not depend on Angular, browser APIs, HTTP, WebSocket, or concrete adapters.

~~~mermaid
flowchart TD
    View[Angular components and templates] --> Presentation[Angular presentation adapters]
    Presentation --> Application[Framework-independent application use cases]
    Application --> Domain[Framework-independent domain and core]
    Application --> Ports[Application-owned ports and contracts]
    Http[Harvester HTTP adapter] --> Ports
    Socket[Harvester WebSocket adapter] --> Ports
    Browser[Browser storage and clipboard adapters] --> Ports
    GitHub[Public GitHub REST adapter] --> Ports
    Composition[Angular composition root] --> Presentation
    Composition --> Application
    Composition --> Http
    Composition --> Socket
    Composition --> Browser
    Composition --> GitHub
~~~

The diagram describes dependency direction, not a requirement to create every layer for every feature. A small feature may use a cohesive pure model and a thin Angular adapter without introducing artificial entities, repositories, or interfaces.

## Layer responsibilities

### Domain and core

Own framework-independent concepts and deterministic rules, including:

- Domain-specific value semantics and invariants owned by the System UI feature.
- Pure parsing, validation, normalization, filtering, calculations, graph transformations, and state-transition rules.
- Framework-independent data contracts where they are part of the feature's business/application boundary.

Core modules must not import Angular, RxJS, DOM types, browser globals, or concrete infrastructure/adapters. They must not call fetch, create WebSockets, access local/session storage, manipulate the DOM, schedule browser timers, or depend on framework signals.

### Application

Own use cases and orchestration that express what the System UI feature does:

- Validate and prepare a user-requested action before it reaches a transport adapter.
- Coordinate work through injected ports rather than importing HTTP clients or browser services.
- Define observable outcomes and failure contracts independently of Angular.

Application modules must be directly testable with plain TypeScript inputs and fake ports. They must not import Angular decorators, DI, signals, RxJS, or concrete infrastructure.

### Infrastructure

Own external and environment-specific mechanisms:

- Harvester HTTP and WebSocket clients.
- Public GitHub REST reads.
- Browser local storage, cookies, clipboard and file-download behavior.
- Timers, socket lifecycle, reconnect behavior, and transport error mapping.

Infrastructure adapters implement framework-independent ports or expose narrow contracts to the composition boundary. They do not own feature policy or trading decisions.

### Angular presentation and composition

Components, templates, directives and Angular-specific services are outer adapters:

- Render state and presentation models.
- Capture user interaction and translate it into application commands.
- Subscribe to presentation state and display loading, error and success feedback.
- Compose concrete adapters and framework-independent use cases.

Components must not contain business validation, calculations, filtering policies, scenario parsing/normalization, graph semantics, state-machine decisions, or workflow orchestration. Angular signals are suitable for presentation state; they are not a substitute for application/domain modules. UI-only state (for example, which tab is selected or whether a dialog is open) may remain in the presentation layer.

## Testing

- Test domain/core/model rules with colocated unit tests and no Angular TestBed.
- Test application use cases with injected fake ports; assert outcomes, side effects and failure behavior.
- Test infrastructure adapters at their boundaries with deterministic fake transports/storage.
- Use Angular component tests for rendering, input wiring, and presentation behavior—not as the only proof of business rules.
- Run pnpm --filter @coinzilla/system-ui test:architecture to enforce the framework-independent import/runtime boundary. The normal System UI test and coverage commands include this guard.

The machine-readable `architecture/ownership-registry.json` owns the System UI source roots, layer classification, framework-independent layers, runtime globals and forbidden dependency direction. The architecture guard reads that policy rather than maintaining a second hardcoded layer matrix. It enumerates production TypeScript under the registered source root (excluding tests), parses the TypeScript AST, identifies Angular components and injectable adapters from decorators, and resolves relative imports to their actual source modules. It enforces inward dependency direction for domain, application, core and contract modules; rejects Angular/RxJS and browser-runtime dependencies from framework-independent layers; and prevents infrastructure modules from depending on presentation. Targeted delegation checks cover feature policies and browser/socket/timer/storage boundaries. Static analysis cannot prove that arbitrary business behavior is absent from a component, so component review and framework-independent unit tests remain mandatory.

## Current extracted framework-independent behavior

- Scenario Runner already has a plain TypeScript application use case and core modules for input validation, run contracts, trace/presentation projection, and debug-package creation.
- Operator command selection/validation, request-error interpretation, command submission, and five-resource workspace loading are framework-independent application policies. The Angular API adapter owns RxJS-to-Promise conversion; Bots, Operator, and Overview consume Promise-based command/workspace/status boundaries. Overview service-health counts are pure view-model projections.
- Overview and the Bots realtime parser/state transition reuse the Bots view-model's complete runtime-status payload validator; invalid timestamps/counts are rejected before a snapshot can become fresh.
- Bots and Overview share a pure realtime state reducer for revision ordering, complete-snapshot application, and unavailable/stale transitions. Their Angular components delegate WebSocket connection/reconnect lifecycle to the tested platform adapter.
- Market Screener filtering, active-filter counting, movement-window state reconciliation, label identity, label assignment/removal, and preset creation/replacement are implemented in the pure features/market-screener/model.ts module. Request-error interpretation is also framework-independent; the Angular component consumes Promise-based market data.
- Market Screener local preferences, presets, and favorites are handled by a browser-only storage adapter rather than the component.
- Exchanges account filtering, balance/order mapping, event-envelope validation, and bounded reconnect policy are pure feature modules with direct unit tests. The Angular HTTP/WebSocket adapter delegates socket lifecycle to the shared reconnecting-WebSocket platform adapter; browser storage remains isolated in a platform adapter.
- Trading History DTOs live in framework-independent contracts. Resource-specific query mapping, record-load coalescing, detail routing, request-error interpretation, realtime invalidation planning, and reconnect/debounce timing policies live in framework-independent modules; the Angular API adapter exposes Promise-based gateway methods.
- Scenario Runner replay eligibility, raw evidence search, and transport-event parsing are pure core policies with direct unit tests. WebSocket reconnection and clipboard/download behavior are delegated to tested platform adapters.
- GitHub PR dashboard refresh coordination (open/merged requests, partial merged-history failure, and single-flight refresh concurrency) and GitHub API error/rate-limit mapping are framework-independent application use cases with fake-gateway tests; snapshot DTOs live in feature contracts.
- GitHub PR labels are managed by a browser-independent label store with structural persistence and ID-generation ports; browser storage and secure UUID generation are implemented by platform adapters. Label selectors and unavailable-commit counts are pure projections. GitHub PRs and the Scenario Runner JSON tree delegate clipboard effects to browser-actions, and relative-time refresh uses the platform interval-timer adapter.

## Migration rule

When a task changes a feature:

1. Identify any rule, transformation, validation, calculation, or orchestration currently embedded in an Angular component or framework-bound service.
2. Move it to the owning feature's domain/core/application module when it is feature behavior, or to an infrastructure adapter when it is an environment mechanism.
3. Write or update a framework-independent test before changing behavior.
4. Keep Angular responsible for presentation and delegation.
5. Update this document and the System UI roadmap when a meaningful boundary or contract changes.

Do not create layers, interfaces, classes, or files solely to match a template. Keep modules cohesive and follow the repository Modularity Standard.
