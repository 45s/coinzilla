# Ledger

**Owner:** `src/ledger/`. Read [accounting invariants](accounting-invariants.md) for financial rules. Read [ledger accounting](ledger-accounting.md) and [persistence contract](persistence.md) only when changing those responsibilities. Preserve exact decimal precision, accounting ownership and failure-atomicity boundaries.

History synchronization is scoped to each provider account and discovers the current market catalog through that account's broker reader; strategy execution symbols and strategy-pair configuration do not filter Ledger history.

Ledger synchronization is strategy-agnostic. Harvester's account-history use case discovers the current broker market catalog per provider account; Ledger coordinates account-scoped persistence and checkpoints without receiving configured strategy symbols. See the [persistence contract](persistence.md) for the catalog-coverage limitation and synchronization behavior.
