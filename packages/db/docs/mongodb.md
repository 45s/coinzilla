# MongoDB provider support and limitations

## Architecture

createMongoProvider(options) is an infrastructure adapter for the provider-neutral createDatabase({ provider }) API. All MongoDB-specific behavior is confined to src/infrastructure/mongodb/: connection URI parsing, TCP/TLS transport, OP_MSG framing, BSON, hello negotiation, SCRAM, commands, sessions and topology facts.

The public API remains record-oriented. It does not expose MongoDB collections, BSON values, cursors, sessions, command documents, sockets or server errors. MongoDB records are stored in provider-owned collections with an encoded collection namespace and an internal document envelope. Inserts use OP_MSG document sequences so a near-limit BSON record does not also have to fit inside the command body. User keys are encoded so user-controlled keys cannot collide with the envelope or become MongoDB operator paths.

## Support matrix

| Area | Supported behavior | Explicit limitation |
| --- | --- | --- |
| Server protocol | OP_MSG; wire-version overlap 13–25 | Legacy OP_QUERY and unsupported OP_MSG sections/flags are not implemented |
| Server generations | MongoDB 5.0–8.0 protocol generations | No compatibility claim beyond the wire-version range |
| Topology | Standalone and replica set are the supported targets; mongos/sharded topology is rejected during handshake | Initial SRV seed discovery is supported; no DNS polling, continuous topology monitoring or general transparent failover |
| Transport | TCP and TLS | One active socket per provider; request-triggered recovery after closure; no pool or general transparent failover |
| Authentication | No authentication, SCRAM-SHA-256, SCRAM-SHA-1 | No X.509, PLAIN, GSSAPI, AWS or other mechanisms |
| SCRAM-SHA-256 password preparation | Printable ASCII | Unicode SASLprep is not implemented; non-ASCII/control input is rejected |
| CRUD | Create, read one/many, shallow update, delete | Only the package's generic record contract |
| Queries | Exact scalar equality, scalar sort, offset/limit | No operators, projections, aggregation API or user-defined MongoDB queries |
| BSON | JSON contract plus internal binary/date/int64 and ObjectId decoding | Unsupported BSON types are rejected |
| Transactions | Replica-set multi-document transactions with logical sessions | Standalone and sharded/mongos transactions are rejected; no nested transactions |
| Retry behavior | Replica-set single-document create/update/delete commands use retryable-write session metadata and one bounded retry after a `RetryableWriteError` or a sent transport failure; retries reuse the same `lsid` and `txnNumber`. Standalone writes execute once without retry metadata. Ambiguous outcomes remain explicit. | No retryable multi-document writes, connection pool, continuous topology monitor or transparent failover |

The protocol implementation accepts a server when its advertised wire-version range intersects the supported range 13–25. This is a protocol compatibility gate, not a substitute for testing every server patch release. Real-server integration should cover the exact MongoDB versions used in deployment.

## Connection configuration

The provider accepts either uri or connectionString, or explicit connection fields:

- host, port (default 27017)
- databaseName (default admin)
- username, password, authSource (with a URI, defaults to its path database or admin if no path is supplied; with explicit fields and no URI, defaults to databaseName or admin)
- authMechanism (SCRAM-SHA-256 or SCRAM-SHA-1)
- appName (optional application name advertised in the initial handshake; maximum 128 UTF-8 bytes)
- replicaSet, srvServiceName (SRV URIs only; defaults to mongodb)
- directConnection (defaults to false; prevents replica-set primary redirection when true; a replica-set secondary target is rejected because only primary routing is supported)
- readPreference=primary only; other read preferences are rejected
- retryWrites (defaults to true; `false` disables retry metadata and retry attempts)
- writeConcern options `w` (positive integer or string mode), `journal` (boolean), and `wtimeoutMS` (non-negative safe integer); `w=0` is rejected because unacknowledged writes cannot be represented by the provider's request/response contract
- tls (true for Node TLS defaults, or a TLS options object)
- connectTimeoutMS (default 10,000)
- socketTimeoutMS (default 30,000)

When a URI supplies a path database, an explicit databaseName option changes the target database but does not change the URI-derived authSource; set authSource explicitly to override it. Explicit options override matching URI values. Supported URI options are authSource, tls or ssl (not both), authMechanism, appName, replicaSet, directConnection, readPreference=primary, retryWrites, w, journal, wtimeoutMS, loadBalanced=false, empty compressors, and connection/socket timeouts. The `appName` URI option is sent as `client.application.name` in the initial `hello` handshake and is not assigned a provider default. Empty values are omitted from handshake metadata; overlong values are truncated at a valid UTF-8 character boundary to 128 bytes, matching the official driver. Explicit provider options override the URI. `appName` may also be supplied as an explicit provider option, which takes precedence over the URI. Options such as `serverSelectionTimeoutMS` and `retryReads` remain rejected: this provider has no SDAM server-selection loop and does not implement retryable reads. The URI's `w`, `journal`, and `wtimeoutMS` options are translated to the MongoDB write concern document fields `w`, `j`, and `wtimeout` respectively. Write concern is sent on insert, findAndModify and delete commands, and on transaction commit/abort as applicable. Unknown or repeated options are rejected. The standard mongodb:// URI form remains restricted to one seed. mongodb+srv:// supports one DNS hostname and rejects explicit ports, IP addresses, multiple hosts and directConnection=true. Comma-separated mongodb:// hosts remain unsupported. Do not place credentials in source control; pass secrets through the runtime's secret/configuration mechanism.

## Atlas SRV discovery

For `mongodb+srv://` URIs, the provider performs initial DNS seed-list discovery during `connect()` using Node.js built-in DNS APIs:

1. Resolve `_{srvServiceName}._tcp.{hostname}`; the service name defaults to `mongodb`.
2. Resolve TXT records for the original URI hostname in parallel with SRV discovery.
3. Normalize every SRV target by removing its trailing dot, converting it to an ASCII/Punycode hostname and lowercasing it. Reject IP addresses, malformed names, invalid ports and targets outside the URI hostname's parent domain.
4. Accept zero or one TXT record. TXT options are limited to `authSource`, `replicaSet` and `loadBalanced=false`; `loadBalanced=true` is rejected because this provider does not support load-balanced topology. URI query options and explicit provider options take precedence over TXT defaults. Unknown, duplicate or empty TXT options fail connection setup.
5. Enable TLS by default for SRV URIs. An explicit URI `tls=false` (or `ssl=false`) disables it; TLS is never disabled by a TXT record.
6. Attempt the discovered seed hosts in DNS response order. If a seed cannot connect or complete handshake, close its transport and try the next seed. The existing bounded replica-set primary redirect remains in effect.

This is **initial discovery plus bounded retry-time reselection only**. The provider does not poll DNS for changed SRV records, run a continuous topology monitor or maintain a connection pool. When a retryable single-document write needs another attempt, it reconnects through the configured/discovered seed list and follows the bounded replica-set primary redirect before resending the same retryable command. This is not general-purpose topology monitoring or transparent failover, and it is not full MongoDB Node.js driver compatibility.

## Authentication behavior

SCRAM-SHA-256 and SCRAM-SHA-1 are supported. SCRAM-SHA-256 passwords must be printable ASCII because full Unicode SASLprep is not implemented. Usernames must be printable ASCII. The server-final proof is checked using strict Base64 alphabet/padding validation and a canonical round-trip before constant-time signature comparison; Node's permissive Base64 decoder must not silently ignore malformed characters.

## BSON and record mapping

The public record contract remains JSON-only. The codec supports strings, finite numbers, booleans, null, nested plain documents, dense arrays and the internal binary/date/signed-int64 forms. BSON Timestamp (type 0x11) is decoded as an unsigned 64-bit integer, returned as a Number when safe and otherwise as BigInt. Document nesting is limited to 100 levels. ObjectId values decode to their hexadecimal string representation. The provider rejects malformed lengths, truncated values, unsupported BSON element types, sparse arrays, accessors, non-plain objects, circular structures and documents above the 16 MiB BSON limit.

Database names and authentication source names are validated against portable MongoDB naming rules and limited to 63 UTF-8 bytes. The encoded database-plus-collection namespace is limited to 255 bytes. MongoDB document keys are not stored verbatim: keys are encoded with a reserved provider prefix and base64url representation. This protects user keys that begin with $ or contain dots from MongoDB field-path/operator interpretation. The collection name is encoded independently to isolate each logical collection. The provider stores the record's public id in MongoDB's internal _id and hides the storage envelope on reads.

## Query semantics

The adapter maps the shared query contract to MongoDB commands and aggregation stages:

- Equality is exact for top-level scalar fields. Explicit null matches BSON null only and does not match a missing field.
- Sort rank follows the shared order: missing/null, false, true, number, string. Direction applies to each sort key; the record identifier remains an ascending stable tie-breaker.
- Offset and limit are applied after filtering and sorting.
- Updates are shallow top-level merges. Updating the record identifier is rejected by shared validation.
- Duplicate MongoDB _id errors map to DatabaseConflictError; other server/transport failures map to DatabaseProviderError.

The adapter drains cursor batches with getMore. A failed cursor operation triggers best-effort killCursors cleanup and is surfaced; the provider does not expose the cursor to callers. Each provider read boundary accepts one logical read operation; getMore requests are internal parts of that read.

## Transaction guarantees

Standalone MongoDB servers cannot provide multi-document transactions. The provider declares multiDocument: topology-dependent; the public transaction facade delegates to the provider, which checks the connected topology and logical-session support before running the callback. On standalone deployments it throws DatabaseTransactionUnsupportedError without invoking user work. The handshake rejects mongos/sharded servers before the provider becomes usable; only replica-set topology can advertise multi-document transaction support.

On replica sets (the verified transaction-capable topology):

1. One logical session ID and monotonically increasing transaction number are created per transaction.
2. The first database command starts a snapshot transaction.
3. Every callback operation uses that session and transaction number with autocommit: false.
4. Sharded recovery-token handling remains as an isolated experimental code path for protocol research. The production handshake rejects mongos before this path can be reached; do not rely on sharded transactions.
5. A callback failure triggers a best-effort abort. Abort is retried once for retryable failures; any final abort error is ignored so it cannot replace the original callback or commit error.
6. A successful callback commits with majority write concern and a bounded 10-second write-concern timeout. A commit frame rejected before dispatch is reported as a provider failure, not an unknown outcome; if a prior attempt may have reached the server, later failures cannot erase that ambiguity.
7. Commit attempts are bounded. If the final result cannot be confirmed, DatabaseTransactionOutcomeUnknownError is thrown.

### Commit result handling

```mermaid
flowchart TD
  A[Callback completes] --> B[Send commit with majority write concern]
  B --> C{Commit result}
  C -->|Confirmed success| D[Return callback result]
  C -->|Definitely not sent| E[Return provider failure]
  C -->|Definite server rejection| E
  C -->|May have reached server| F[Retry same commit within the bound]
  F --> G{Retry result}
  G -->|Confirmed success| D
  G -->|Still ambiguous or NoSuchTransaction| H[DatabaseTransactionOutcomeUnknownError]
  G -->|Retry not sent after earlier ambiguous attempt| H
```

The experimental sharded recovery-token code follows the [MongoDB Transactions Specification at pinned commit `2f6258c99955394d05babb85e3d3599c2addb02c`](https://github.com/mongodb/specifications/blob/2f6258c99955394d05babb85e3d3599c2addb02c/source/transactions/transactions.md#recoverytoken-field) and the [official Node.js driver's transaction session implementation](https://github.com/mongodb/node-mongodb-native/blob/2ed780df2a57884c3fa597da9ebbb6256ae0a5ea/src/sessions.ts). This is a source-level design reference, not a claim of sharded support.

An unknown commit outcome is not a rollback. Application code must reconcile the affected records/state before deciding whether to retry. The provider never automatically replays a transaction callback. A non-transactional create/update/delete whose request was sent but whose response is lost raises `DatabaseOperationOutcomeUnknownError`; the provider does not replay the write. A read timeout or a write rejected before it is sent remains a `DatabaseProviderError`.

## Lifecycle and failure behavior

- The provider has a single-use lifecycle, consistent with the composed database facade. Create a new provider/database instance after closing.
- The transport bounds message size, pending requests and queued socket bytes; replies are correlated by request ID. OP_MSG response document-sequence maps use a null prototype so server-supplied identifiers such as `__proto__` remain ordinary keys.
- Malformed frames or socket errors fail the connection and reject pending commands.
- Per-command timeouts reject that command. They do not replay the command.
- Provider-neutral database shutdown waits for active transactions and in-flight CRUD operations before closing the transport.
- When an established transport is closed, the next provider operation reconnects through the configured/discovered seed list and bounded primary redirect. Concurrent operations share one recovery attempt. This is request-triggered recovery, not a heartbeat or topology monitor; DNS records are not refreshed.
- A read command (`find` or the initial `aggregate`) may be retried once after a transport closure. Internal `getMore` and `killCursors` commands are not replayed because cursor state belongs to the failed server-side cursor.
- A create/update/delete command is retried only when the transport proves it was not sent (`outcomeUnknown === false`). If the request may have reached MongoDB, the provider reconnects for future operations but surfaces the unknown outcome without replaying the write.
- Interrupted multi-operation transactions are never resumed or replayed. The transaction caller must reconcile an unknown commit/operation outcome before deciding what to do next.
- A reconnect failure is surfaced for the current operation; a later operation may make another bounded recovery attempt.
- Each transaction currently creates a fresh logical session ID. There is no client-side session pool or `endSessions` cleanup; idle sessions are reaped by MongoDB according to `logicalSessionTimeoutMinutes`. A bounded session pool and explicit shutdown cleanup are a documented follow-up for high transaction volume.

## Testing

Default unit tests are offline and deterministic. They cover BSON codec validation, OP_MSG framing and correlation, transport fragmentation/concurrency/timeouts/cleanup and interrupted-write outcome classification, URI parsing, hello/topology negotiation, SCRAM exchanges/signature verification, command mapping, provider CRUD and transaction commit/abort/unknown outcomes.

The shared provider-conformance suite is the authoritative contract for CRUD/query/lifecycle behavior. A real-server conformance suite is available in mongodb.integration.test.js and is opt-in through MONGODB_URI:

```sh
MONGODB_URI='mongodb://test-user:test-password@localhost:27017/admin?authSource=admin' pnpm --filter @coinzilla/db test
```

The integration suite creates a distinct database name for each test from the configured URI database name and an opaque test key, then drops only that generated database after the provider connection closes. The test account therefore needs permission to create and drop databases. Use a dedicated disposable MongoDB instance or test cluster, not a production database. The suite checks the shared CRUD/query/lifecycle contract, concurrent CRUD request correlation, and transaction commit/abort on replica sets. Standalone topologies skip transaction verification explicitly. The deterministic unit tests remain offline and credential-free.

The PR CI workflow `.github/workflows/mongodb-integration.yml` provisions MongoDB 8.0 in two isolated jobs: an authenticated standalone server using SCRAM and a single-node replica set. It runs the real-server conformance suite against both; the replica-set job also verifies atomic commit and abort. This workflow does not verify sharded deployments, TLS certificates or server-process interruption. Transport interruption and pending-request cleanup are covered by deterministic socket tests.

A test suite using fake transports does not prove compatibility with a live MongoDB server. Record the exact server version, topology and authentication mode whenever real-server conformance is run.

## Official driver reference

The implementation may consult and selectively adapt small, proven parts of the official MongoDB Node.js driver, but it does not vendor or recreate that driver. The pinned source baseline, component-by-component mapping, dependency analysis, mandatory porting workflow and Apache-2.0 attribution requirements are documented in [the official-driver reference and selective-port strategy](./mongodb-driver-reference-strategy.md). This package remains Node.js-built-ins-only; the official driver's `bson`, SASL preparation and connection-string dependencies must not be added as runtime dependencies.

### Automated real-server integration

The pull-request workflow `.github/workflows/mongodb-integration.yml` starts disposable MongoDB 8.0 containers and runs the real-server suite in two independent environments:

- **Authenticated standalone:** verifies URI credentials, SCRAM authentication, CRUD/query behavior and lifecycle cleanup. Multi-document transaction checks are expected to be unsupported and are skipped by the suite.
- **Replica set:** initializes a single-node replica set and verifies CRUD/query behavior plus transaction commit and abort against a real transaction-capable server.

Both jobs use isolated generated databases and remove their containers even after failure. The integration credentials are test-only values created inside the disposable container.

The provider rejects sharded/mongos servers during handshake. The isolated recovery-token implementation is not reachable through the supported connection path and is not a support guarantee. TLS certificate validation against a real server and other MongoDB server major versions are also unverified. The wire-version gate alone is not evidence of real-server compatibility.

## Local MongoDB CRUD diagnostic

The repository's `packages/db/scripts/check-mongodb.js` command performs a disposable smoke test of the public provider-neutral CRUD API against the configured MongoDB database. Run it from `apps/harvester` so the Harvester development environment file supplies the Ledger connection settings:

```sh
node --env-file=.env.development ../../packages/db/scripts/check-mongodb.js
```

The script creates one uniquely identified record in the dedicated `db_health_checks` collection, reads it, updates it, lists it with `readMany`, deletes it, and confirms it can no longer be read. It then probes the same deleted identifier again: `readOne` and `update` must return the documented `null` result. Those two expected missing-record results are logged as `EXPECTED ERROR`; they do not fail the diagnostic. If a step fails before deletion, the script attempts cleanup before closing the connection.

The MongoDB account needs create/read/update/delete permissions on `db_health_checks` and read permissions on the four Ledger collections. The first successful create may create the diagnostic collection. The record is disposable and is deleted; the empty collection may remain. The script does not modify Ledger business records or call a broker. CI tests the diagnostic against a deterministic database double; a successful run against the configured server is the live connectivity/permission verification.
