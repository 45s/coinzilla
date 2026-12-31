# Shared contracts

**Owner:** `src/shared/`.

This layer contains strategy-neutral contracts and workflows intentionally shared by multiple bounded contexts. Read it only when changing a shared contract or a cross-strategy integration. Shared code must not acquire strategy-specific policy, private infrastructure dependencies or generic abstractions without multiple concrete owners. See [financial configuration](financial-configuration.md) for shared field names, units and strategy-specific exceptions. See the [architecture overview](../architecture/overview.md) for dependency direction and the [domain glossary](../domain/glossary.md) for shared terminology.
