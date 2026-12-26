# Database roadmap

**Owner:** Database Infrastructure
**Scope:** `packages/db/`

## Current position

- Application-owned relational schema infrastructure ([#1486](https://github.com/45s/coinzilla/issues/1486), [PR #1489](https://github.com/45s/coinzilla/pull/1489)) is merged.
- SQLite infrastructure audit and hardening ([#1395](https://github.com/45s/coinzilla/issues/1395), [PR #1396](https://github.com/45s/coinzilla/pull/1396)) is merged.
- Provider-neutral CRUD and SQLite backup/restore primitives are implemented; preserve their public contracts and existing failure semantics.
- The provider-neutral DDD boundary and public-facade architecture regression suite is proposed in [PR #2246](https://github.com/45s/coinzilla/pull/2246), under repository audit [#2243](https://github.com/45s/coinzilla/issues/2243). It is not accepted until exact-head Database package tests and repository checks pass.

## Official MongoDB driver reference strategy — #1865

**Decision:** use the official MongoDB Node.js driver as a pinned source-level reference and selectively adapt only small, proven implementation units when a concrete correctness gap and regression test justify it. Do not vendor the complete driver or its public API.

- Reference: `mongodb@7.9.1`, upstream commit [`2ed780df2a57884c3fa597da9ebbb6256ae0a5ea`](https://github.com/mongodb/node-mongodb-native/commit/2ed780df2a57884c3fa597da9ebbb6256ae0a5ea), Apache-2.0.
- Its runtime dependencies include `bson`, `@mongodb-js/saslprep` and `mongodb-connection-string-url`; none may be added to this package.
- Source mapping, exact dependency/license research, adaptation workflow and attribution ledger: [official-driver reference strategy](./docs/mongodb-driver-reference-strategy.md).
- No upstream source text, modules or dependency code has been copied. The SRV and retryable-write work adapts selected algorithms; exact upstream files, pinned commit, license and local modifications are recorded in the attribution ledger.

## Dependency-free MongoDB provider — #1865

**Status: Merged and verified for the documented support envelope.** PR [#1868](https://github.com/45s/coinzilla/pull/1868) was merged into `develop` on 2026-11-26 (merge commit `5c1f44780c88199d24de44a186c436d7f81b4400`). [Issue #1865](https://github.com/45s/coinzilla/issues/1865) retains the implementation scope and acceptance evidence.

The infrastructure adapter uses Node.js built-ins only and includes native BSON encoding/decoding, OP_MSG framing and correlation, TCP/TLS transport, hello/topology negotiation, SCRAM-SHA-1/SHA-256, provider-neutral CRUD/query mapping, cursor cleanup, and replica-set transaction sessions. Standalone MongoDB supports CRUD but rejects multi-document transactions. Sharded/mongos deployments are rejected during handshake. An isolated experimental recovery-token path remains in source for protocol research but is not reachable through the supported connection path.

**Original supported topology envelope after issue #2053:** single-seed `mongodb://` and initial `mongodb+srv://` seed-list discovery for standalone and replica-set deployments. SRV uses one DNS hostname, validates returned targets, applies optional TXT `authSource`/`replicaSet`, defaults TLS on, and falls back across discovered seeds during initial connection. It does not poll DNS or run a continuous topology monitor. Replica-set multi-document transactions are verified. The original #1865 scope excluded retryable writes; the active #2058 extension adds bounded single-document retryable writes and Atlas write concern. Sharded/mongos deployments, pooling, continuous topology monitoring, multi-document retryable writes, compression, change streams, GridFS, client-side encryption and legacy wire opcodes remain outside the supported guarantees. Supported wire-version overlap is 13–25. SCRAM usernames and SHA-256 passwords are restricted to printable ASCII because full SASLprep is not implemented. The public record contract is JSON-oriented, not arbitrary BSON. Client session pooling and explicit `endSessions` cleanup remain deferred.

**Final exact-PR-head verification on `32d8fb0a5a59f57368ded7e7de80249de8965188` (2026-11-26; merged by `5c1f44780c88199d24de44a186c436d7f81b4400`):**

- DB unit suite: **402 tests, 381 passed, 0 failed, 21 skipped**.
- DB coverage: **98.74% lines, 96.76% branches, 100% functions**; package coverage thresholds passed.
- Full workspace Unit Tests and Test Coverage workflows passed.
- Repository Quality passed, including zero-warning workspace ESLint, strict changed-file ESLint, JavaScript syntax and actionlint.
- Dependency Audit, External Documentation Links and Harvester Targeted Tests passed.
- MongoDB provider integration passed against MongoDB 8.0 in both CI topologies.
- Authenticated standalone (SCRAM): **20 integration tests, 13 passed, 0 failed, 7 skipped** because standalone does not support multi-document transactions.
- Replica set: **20 integration tests, 15 passed, 0 failed, 5 skipped**. Atomic transaction rollback/commit and concurrent CRUD request correlation passed.
- A test-first transport correction now accepts a TCP data chunk containing multiple individually valid OP_MSG frames whose aggregate exceeds 48 MiB. Each individual frame remains bounded by the 48 MiB protocol limit. The regression was observed failing on the test-only commit before the transport fix.
- A test-first topology correction now rejects mongos/sharded servers during handshake. Transaction capability is explicitly limited to replica sets; standalone reports no multi-document transaction support. The mongos regression was observed failing before the handshake guard.
- README, MongoDB support guide and this roadmap describe the same topology boundary. The isolated sharded recovery-token code is experimental and unreachable through the supported handshake.
- The feature branch was synchronized with `develop` before merge. PR #1868 is **merged**; its merge commit is `5c1f44780c88199d24de44a186c436d7f81b4400`.

**Explicitly unverified follow-ups from the original provider closeout:** live TLS certificate integration and remote server-process interruption. SRV DNS behavior is covered by deterministic resolver tests; real Atlas DNS/TLS interoperability remains unverified. Connection pooling/continuous topology monitoring, general transparent failover, multi-document retryable writes, compression, arbitrary BSON APIs and sharded/mongos deployments remain outside the supported contract. Single-document retryable writes and Atlas write concern are addressed separately by issue #2058. Deterministic transport tests cover partial frames, coalesced frames, concurrent request correlation, pending-request rejection and interrupted writes. No test assertions or coverage thresholds were weakened.

All seven required exact-head workflows passed: Unit Tests, Test Coverage, Repository Quality, MongoDB provider integration, Dependency Audit, External Documentation Links and Harvester Targeted Tests. The optional Binance TESTNET integration job was skipped because credentials were not configured.

See [MongoDB support and limitations](./docs/mongodb.md) for the operational configuration, tested behavior and limitations.
## Atlas SRV/TXT discovery extension — #2053

**Implementation PR:** [#2054](https://github.com/45s/coinzilla/pull/2054), targeting `develop`.

This extension adds initial Atlas SRV/TXT discovery to the existing dependency-free provider. It uses Node built-in DNS APIs and a selective algorithm-level adaptation of the pinned official Node.js driver resolver. No MongoDB driver, BSON, URI parser or other runtime dependency is added. The provider still uses one active transport; discovered seeds are tried only during initial connection, with no DNS polling or ongoing topology monitor.

The PR's current validation state is tracked by its exact-head GitHub Actions runs. Do not mark this extension verified until DB tests/coverage, repository quality, MongoDB integration and Harvester diagnostics checks pass on the final PR head. Real Atlas DNS/TLS interoperability is a separate operational verification and is not inferred from fake DNS tests.

## Atlas write concern and retryable writes extension — #2058

**Implementation PR:** [#2059](https://github.com/45s/coinzilla/pull/2059), targeting `develop`.

This extension closes the Atlas URI incompatibility found by the Harvester-local diagnostic. It adds URI parsing and wire mapping for `w`, `journal`, and `wtimeoutMS`, advertises optional `appName` through the initial handshake's `client.application.name` metadata (truncated at a 128-byte UTF-8 boundary), and implements the standard `retryWrites` setting for supported single-document create/update/delete operations. Retryable writes require replica-set logical-session support, carry stable `lsid` and `txnNumber` fields, and retry at most once after a retryable server response or a sent transport failure. The retry reconnects through the configured/discovered seeds and reuses the existing bounded primary redirect. Standalone writes remain single-attempt and omit retry metadata. `w=0`, multi-document write retries, continuous SDAM monitoring, pooling and general transparent failover remain unsupported.

The implementation is dependency-free and adapts algorithms from the pinned official driver source. It does not copy upstream source text or add runtime dependencies. Exact source paths and provenance are recorded in [the reference strategy](./docs/mongodb-driver-reference-strategy.md).

**Verified on synchronized PR head `b4b35b8baf22c492a7e8448b675d8a9c047b9a55` (2026-11-30):**

- DB unit suite: **437 tests, 416 passed, 0 failed, 21 skipped**.
- DB coverage: **98.31% lines, 95.72% branches, 100% functions**; all package thresholds passed.
- New Atlas `appName` tests verify URI parsing, handshake `client.application.name`, explicit provider-option precedence, empty-name omission, and character-safe truncation at the 128-byte UTF-8 limit.
- Real MongoDB 8.0 standalone/SCRAM integration: **21 tests, 13 passed, 0 failed, 8 skipped**; replica-set-only cases correctly skipped.
- Real MongoDB 8.0 replica-set integration: **21 tests, 16 passed, 0 failed, 5 skipped**. Majority/journal write concern and retryable CRUD interoperability passed.
- Full workspace Unit Tests and Test Coverage passed.
- Repository Quality passed, including zero-warning workspace ESLint, strict changed-file ESLint, JavaScript syntax, agent/dependency/helper policies, maintained Markdown checks and actionlint.
- Dependency Audit, External Documentation Links and Harvester Targeted Tests passed.
- The optional Binance TESTNET integration job was skipped because credentials were not configured.

A live Atlas connection remains a separate operational verification. CI does not establish the user's Atlas credentials, DNS or network access; run the Harvester-local diagnostic after merge.

## MongoDB transport recovery — #2065

**Implementation PR:** [#2066](https://github.com/45s/coinzilla/pull/2066), targeting `develop`.

The provider fix is implemented test-first. It detects a closed native transport before the next operation, performs single-flight reconnection through existing seed/primary discovery, and retries initial reads or definitely-unsent CRUD writes at most once. Ambiguous writes, cursor continuation commands, and interrupted multi-operation transactions are not replayed. A reconnect failure is surfaced for the current operation; a later operation may attempt recovery again. The package README and MongoDB support guide describe the same boundary.

**Verification status:** awaiting DB unit/coverage and the complete required workspace CI on the final PR head. A live Atlas connection remains a separate operational verification.

## Active maintenance

- Keep schema ownership with consuming applications; this package supplies infrastructure, not application-specific schema or trading policy.
- Maintain lifecycle, transaction, concurrency, backup/restore, and filesystem error regression coverage when behavior changes.
- Add provider capabilities only for a concrete consumer contract; do not expand abstractions speculatively.

## Canonical sources

- Package contract and usage: [README](./README.md)
- Public API and implementation: package source and tests
- Task status: GitHub Issues/PRs

The previous detailed delivery record and contract notes are preserved in [ROADMAP_HISTORY_2026-11-26.md](../../docs/archive/roadmap-history-2026-11-26.md#database-roadmap).
