# Cross-context application layer

**Owners:** `src/application/` and `src/use-cases/`.

These directories contain process-level application orchestration and cross-context use cases. Read this entrypoint only when a change spans multiple bounded contexts or modifies root application contracts. Keep strategy-specific behavior inside the owning strategy; Journal, Ledger and Operational State workflows remain owned by their own contexts.

- [Architecture](../architecture/README.md) — composition and dependency direction.
- [Operator control](../operator-control/README.md) — operator application contract.
- [Testing](../testing/README.md) — scenario-runner application infrastructure.
- [Persistence](../persistence/README.md) — generic persistence composition.
