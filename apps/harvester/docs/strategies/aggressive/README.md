# Aggressive strategy

**Owner:** `src/strategies/coin-grabber/aggressive/`.

Read [domain specification](aggressive-domain-specification.md) for policy and invariants. Read [runtime flows](aggressive-runtime-flows.md) only for lifecycle changes. Do not load Conservative or LPR documents for an Aggressive-only task.


The top-level `strategies.GC-aggressive.enabled` switch is independent from Conservative Coin Grabber. When false, retained Aggressive pair presets are inert and do not trigger execution validation or market-precision resolution. When true, startup remains fail-closed until the independent Aggressive order lifecycle and recovery runtime are accepted; do not treat configuration acceptance as evidence that this deferred strategy is executable.
