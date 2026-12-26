# Database package instructions

This file contains domain-specific instructions for this package. Follow the repository's progressive context-loading rules in [AI Task Compliance Standard](../../docs/engineering/AI_TASK_COMPLIANCE_STANDARD.md); this file adds only package-owned constraints.

## Ownership

Owned path: `packages/db/**`.

This package owns provider-neutral database lifecycle, record CRUD/query contracts, transaction boundaries, concrete provider adapters, the SQLite schema migration runner, and generic SQLite backup/restore primitives.

Roadmap: [`ROADMAP.md`](./ROADMAP.md).

Architecture decisions: [`docs/README.md`](./docs/README.md).

The package domain may model only generic database infrastructure concepts: record identity/shape, query semantics, provider capabilities, error classification, lifecycle, transactions, immutable migration identity/history, and generic backup/restore operations. Business bounded contexts own their business domain models, aggregate invariants, schemas, and repository interfaces. Never place application-specific business entities, repositories, or schemas in this package.

## Architecture rules

- Keep the public entry point thin and export only intentional contracts.
- Keep dependency direction infrastructure → application → domain (dependencies point inward); do not add folders or wrappers that do not own meaningful policy.
- Domain owns provider-independent record/query contracts, database error classification, lifecycle invariants, migration identity, and pure query/record validation.
- Application owns provider-neutral CRUD orchestration and provider composition.
- Infrastructure owns concrete provider adapters and provider-specific maintenance primitives. Keep `node:sqlite`, SQL, prepared statements, driver objects, provider-native errors, and SQLite backup/restore implementation under `src/infrastructure/sqlite/`. Keep BSON, MongoDB wire messages, sockets, TLS, SCRAM, sessions, cursors and MongoDB-native errors under `src/infrastructure/mongodb/`; none may leak into domain or application contracts.
- Keep SQLite backup/restore APIs provider-specific; do not add them to the common CRUD facade without a concrete cross-provider capability contract. Backup schedules, retention, encryption, remote storage, deployment paths, and operational runbooks remain application-owned.
- Use Node.js built-in `node:sqlite`; do not add a third-party SQLite driver or ORM.
- The MongoDB adapter must use Node.js built-in modules only. Do not add a MongoDB driver, BSON package, protocol dependency or wholesale vendored driver. Selective, reviewed, license-compliant source adaptation is permitted only under [the official-driver reference and selective-port strategy](./docs/mongodb-driver-reference-strategy.md); its provenance, dependency, TDD and attribution controls are mandatory.
- MongoDB support is a bounded adapter, not a recreation of the official driver. Document exact wire-version, topology, authentication, BSON and transaction limits; reject unsupported URI options and protocol features explicitly.
- Provider ports distinguish one atomic `execute({ operation, input })`, the read boundary `withReadTransaction(work)`, and explicit multi-operation `withTransaction(work)`. Declare `transactions.multiDocument` as `true`, `false` or `"topology-dependent"`; never claim standalone MongoDB multi-document transactions.
- Generic CRUD is an approved package responsibility. Define behavior once in provider-neutral contracts and require every provider to satisfy the same applicable conformance tests.
- Keep the public record API simple. Do not create an ORM, chainable query builder, schema generator, or application-specific repository abstraction.
- The initial record model is a JSON object with a non-empty string `id`, stored in a named collection. Query filters are exact equality on top-level scalar fields; sorting and pagination use the documented portable contract.
- Every public CRUD operation accepts one named input object; keep that shape consistent in the application facade, provider port, transaction context, tests and examples.
- Provider-specific configuration belongs at the outer composition boundary. Consumers of the composed database must not branch on provider identity.
- Declare provider capabilities explicitly. Do not silently emulate unsupported query, transaction, concurrency, or durability guarantees.
- Implement both provider-neutral transaction entry points: `withTransaction(work)` for writes/explicit transactions and `withReadTransaction(work)` for `readOne`/`readMany`. Preserve the same contract while selecting appropriate provider locking behavior.
- For server-backed conformance tests, implement `cleanupStorage({ storageKey, storageMode })` to remove the isolated test database/namespace after connections close; keep connection close separate from store deletion so reconnect-persistence tests remain meaningful.
- Keep SQL and SQLite-specific APIs out of domain and application policy.
- Use prepared statements and bound parameters for all SQL values.
- Enable foreign-key enforcement; keep file-backed journal mode and lock timeout behavior covered by tests.
- SQLite operations are synchronous. Transaction callbacks and migration functions must be synchronous; reject async callbacks rather than silently committing before awaited work.
- Keep each migration immutable after application. Add a new version instead of editing migration history.
- Fail explicitly on migration-history mismatch and transaction rollback failure.
- Keep default tests deterministic and offline. Use real in-memory SQLite, isolated temporary file databases and deterministic fake MongoDB transports. Real MongoDB integration/conformance tests are opt-in through `MONGODB_URI`, use isolated test databases and must clean them up.
- Apply strict RED → GREEN → REFACTOR to every behavior change.

## Workflow and verification

Follow [the mandatory AI-agent workflow](../../AI_AGENT_WORKFLOW.md) for task branches, PRs, synchronization, merge gates, and cleanup.

Required checks:

- `pnpm --filter @coinzilla/db test`
- `pnpm --filter @coinzilla/db test:coverage`
- `pnpm lint`
- `pnpm run check:agent-policy`
- Applicable workspace tests and repository checks.
