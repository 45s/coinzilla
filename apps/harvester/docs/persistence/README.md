# Persistence

Cross-cutting persistence architecture and integration guidance. Read only for persistence-provider, storage-boundary or migration work.

- [Persistence architecture](architecture.md) — provider profiles, capability validation, resource lifecycle and ownership boundaries.
- [Ordinary persistence and relational trading history](ordinary-persistence.md) — current schema, history synchronization, migration, observer and operational safety contract.
- [Trading-history persistence roadmap](trading-history-roadmap.md) — consult only when changing persistence delivery scope or status.

Ledger business/accounting rules remain owned by [Ledger](../ledger/README.md); Operational State facts remain owned by [Operational State](../operational-state/README.md). Persistence infrastructure does not own those domain contracts.
