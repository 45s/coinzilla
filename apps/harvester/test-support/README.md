# Harvester test support

This directory contains reusable helpers for ordinary Harvester tests that are not canonical business scenarios.

- `trading-history-backups.js` builds isolated relational-history backup fixtures and shared assertions for the backup test suite.
- `conservative-trading-engine-harness.js` builds deterministic broker/account fakes for Conservative engine tests; it is not production composition.
- Generic scenario-runner child-process fixtures live under `test/scenarios/shared/worker-fixtures` because the existing worker-path policy explicitly allows that shared test directory.

Keep test-only helpers out of `src`. Scenario-specific definitions, executors, fixtures, financial oracles and expected outcomes remain under `test/scenarios` as defined by its [source-of-truth contract](../test/scenarios/README.md).
