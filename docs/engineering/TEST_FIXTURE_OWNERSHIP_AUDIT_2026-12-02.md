# Test-fixture ownership audit — 2026-12-02

**Scope:** the five test-support/fixture candidates left unresolved by Phase 4.
**Audited base:** `develop` at `690a622948da30a621d19f7366c02c0e464a8a49`.
**Task:** [#2084](https://github.com/45s/coinzilla/issues/2084), Phase 6 of [#2071](https://github.com/45s/coinzilla/issues/2071).

## Result

All five candidates are active test support with concrete test consumers. The table records the import or worker-path reference lines at the audited base commit. None is orphaned and none was deleted. They were relocated out of production `src` trees so the production source inventory no longer mixes test-only worker processes and fixture builders with runtime modules.

No test, assertion, scenario, package export, dependency, lockfile entry, worker allowlist, sandbox policy, broker behavior, trading behavior, or runtime implementation was removed or changed. Test imports and worker paths were updated only.

## Candidate dispositions

| Previous production-source path | New test-support path | Verified consumers (base-commit import/path reference) |
| --- | --- | --- |
| `apps/harvester/src/infrastructure/scenario-runner/scenario-worker-guard-fixture.js` | `apps/harvester/test/scenarios/shared/worker-fixtures/scenario-worker-guard-fixture.js` | `create-process-scenario-adapter.test.js:420` |
| `apps/harvester/src/infrastructure/scenario-runner/scenario-worker-lifecycle-fixture.js` | `apps/harvester/test/scenarios/shared/worker-fixtures/scenario-worker-lifecycle-fixture.js` | `create-process-scenario-adapter.test.js:123` |
| `apps/harvester/src/infrastructure/scenario-runner/sandbox-isolation-probe-worker.js` | `apps/harvester/test/scenarios/shared/worker-fixtures/sandbox-isolation-probe-worker.js` | `linux-sandbox-e2e.test.js:161` |
| `apps/harvester/src/infrastructure/persistence/trading-history-backups/test-support.js` | `apps/harvester/test-support/trading-history-backups.js` | `backup-sqlite.test.js:13`, `create-backup.test.js:13`, `rotate-backups.test.js:7`, `verify-backup.test.js:8` |
| `packages/brokers/src/infrastructure/bitunix/futures/futures-mutation-fixtures.js` | `packages/brokers/test-support/bitunix/futures/mutation-fixtures.js` | `broker.futures-order-cancellation.test.js:8`, `broker.futures-order-modification.test.js:4`, `broker.futures-orders.test.js:4`, `broker.orders.test.js:9`, `broker.private-websocket.test.js:5` |

### Scenario-runner worker fixtures

The three child-process fixtures are launched by tests through explicit `new URL(..., import.meta.url)` paths, not static imports. Their test consumers were inspected directly.

The new location under `apps/harvester/test/scenarios/shared/worker-fixtures/` remains inside the existing `WORKER_DIRECTORIES` allowlist, which already includes the complete `test/scenarios/shared/` subtree. The allowlist and production worker resolution code were not changed. The Linux sandbox probe remains a test-only process exercising the real OS isolation boundary; it was not weakened or replaced with a simulated result.

The Harvester scenario source contract now distinguishes these generic runner-infrastructure test workers from business scenario definitions and scenario-specific fixtures.

### Harvester backup test support

The helper is imported by four backup test suites. It creates isolated SQLite source databases, deterministic backup service dependencies, and shared assertions. It is not production behavior and is now located in the existing application-level `test-support/` area. Its imports now point explicitly to the production migration, filename resolver, and backup service under `src`.

### Brokers Futures mutation test support

The fixture exports a fake private WebSocket client and a helper that connects, subscribes and acknowledges user-data reconciliation. It is used by six Futures order, position, cancellation, modification and private-WebSocket test suites, including `broker.positions.test.js`. It now lives under package-owned `test-support/`; it is not part of the public package exports and no production module imports it.

## Phase 4 disposition update

The five original candidate records in `docs/engineering/source-reachability-disposition.json` retain their original source paths and now have disposition `relocated-active-test-support`, their new paths, and concrete consumer evidence. This preserves the Phase 4 report's original candidate provenance and counts while resolving these five cases.

The remaining 35 module candidates and all 77 named-export candidates are not changed by this phase. They remain unresolved; no production candidate was removed based on static reachability alone.

## Documentation impact

- Added Harvester test-support ownership guidance and documented the generic worker-fixture location in the canonical scenario contract.
- Documented the package-level Brokers `test-support/` boundary in its README.
- Updated the repository docs indexes and documentation inventory.
- Updated the Phase 4 candidate disposition records without rewriting the historical Phase 4 analyzer report.

## Verification

The first exact-head coverage run exposed one missed consumer import in `broker.positions.test.js`; the import was corrected to the new package `test-support/` path. The updated head is undergoing CI again. No local test execution is claimed.

No trading, broker, order-submission, persistence, runtime or public API behavior changed.
