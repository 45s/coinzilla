# Coinzilla Architecture

This directory records cross-cutting architecture principles and decisions for the Coinzilla workspace.

## Start here

- [ADR-0001: Clean and Hexagonal Architecture](./decisions/ADR-0001-clean-hexagonal-architecture.md) — the accepted architectural style and dependency boundaries.
- [ADR-0002: Explicit Binance trading environment](./decisions/ADR-0002-explicit-binance-trading-environment.md) — `TRADING_MODE` is the sole Binance endpoint selector; `NODE_ENV` is not used.
- [ADR-0003: Explicit multi-provider execution and market-data routing](./decisions/ADR-0003-multi-provider-routing.md) — provider instances, Harvester-owned strategy/market execution routes, independent market-data routes, provenance and account isolation.
- [ADR-0004: Complete Bitunix provider integration](./decisions/ADR-0004-complete-bitunix-provider-integration.md) — no partial observer runtime; Bitunix joins Harvester only after the complete Brokers and account-lifecycle contract is satisfied.
- [ADR-0005: Generic native-event and polling-observation delivery](./decisions/ADR-0005-generic-user-data-observation-channel.md) — distinguishes authoritative native user-data events from non-authoritative polling observations.
- [Multi-provider migration audit and implementation plan](./multi-provider-migration-plan.md) — source-verified current-state findings, provider capability matrix, provenance gaps, compatibility baseline and phased delivery plan for #1339.

## Templates

- [ADR template](./decisions/ADR_TEMPLATE.md) — use for durable architectural decisions.

## Authority and change policy

- [Harvester Conservative Domain Specification](../../apps/harvester/docs/strategies/conservative/conservative-domain-specification.md) is the sole authority for Conservative trading behavior.
- [Harvester Roadmap](../../apps/harvester/ROADMAP.md) tracks implementation status and planned improvements.
- Each application owns its strategy-specific rules, workflows, configuration, and runtime composition.
- Shared entities, broker contracts, event delivery, journal behavior, and utilities remain owned by their respective packages.
- Repository-wide engineering standards and the AI-agent workflow remain mandatory.
- This architecture guidance does not silently approve changes to trading policy, package ownership, or public APIs.
- If documents conflict, stop and identify the conflict rather than resolving it by assumption.
- Record material architectural changes as new ADRs; preserve the historical decision record for decisions that remain applicable.

## Status

- Clean/Hexagonal architecture direction: accepted as the repository-wide structural approach.
- Application-specific strategy and runtime decisions remain with their owning application.
