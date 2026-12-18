# YouTube Manager service roadmap

**Owner:** YouTube Manager application
**Tracking:** [Issue #2179](https://github.com/45s/coinzilla/issues/2179)
**Initial server foundation (implementation on open PR; not merged):** [PR #2180](https://github.com/45s/coinzilla/pull/2180)

## Current state

- [x] Independent workspace application under `apps/youtube-manager`.
- [x] Loopback-only default HTTP listener and explicit host/port/database configuration.
- [x] Liveness/readiness endpoints, JSON error responses, safe response headers and graceful shutdown; readiness is gated on SQLite schema initialization.
- [x] Source identity banner and side-effect-free `--version`.
- [x] Unit tests, package coverage command and explicit CI matrix registration; SQLite schema and persistence tests are included.
- [x] Persistent SQLite connection, checksummed application migrations, owner-scoped account/OAuth/draft/submission schema and database-backed readiness.
- [x] Single-user local Dashboard pairing, stable installation owner, persistent opaque sessions, expiry/revocation, strict loopback origin/host policy, Fetch Metadata, credentialed allowlisted CORS and CSRF-protected logout.
- [x] Versioned deployment-managed AES-256-GCM credential encryption, owner-bound refresh-token storage/rotation and encrypted PKCE state.
- [x] Google OAuth authorization-code/PKCE, one-time state, offline refresh, identity verification through Google userinfo, multi-account listing, reconnect and revoke/disconnect API, using shared `@coinzilla/google-services` transport.
- [x] Owner-scoped draft APIs, explicit per-comment submission, durable idempotency/history and fail-closed unknown outcomes.
- [x] YouTube Data API v3 single-comment insertion, durable submission recovery and Angular Dashboard YouTube Manager page with typed API integration.
- [x] Encrypted WAL-aware backup scheduling, retention, manual backup and verified restore CLI using the shared `@coinzilla/db` APIs.
- [x] Product specification, architecture diagrams, domain scenarios, database schema guide and issue-to-code/test traceability matrix.

## Implementation sequence

1. **Server foundation — complete:** establish the independently runnable service, operational lifecycle, configuration, health contract and persistent schema. Keep Harvester and trading untouched.
2. **Local identity and trust boundary — first slice delivered:** a one-time deployment-managed pairing secret establishes one stable installation owner; server-side sessions are hashed, expiring and revocable. Exact loopback origins, Host checks, Fetch Metadata and double-submit CSRF protect the local browser boundary. Remote/multi-user identity is not invented; all current data routes require this paired local session and owner scope.
3. **Persistence and cryptography — core delivered:** AES-256-GCM envelopes, versioned deployment-managed keys, owner/account-bound associated data, refresh-token rotation, deletion and encrypted PKCE state. Encrypted WAL-aware backups, retention, restore CLI and startup credential rotation delivered; run an operational restore drill.
4. **Google OAuth lifecycle — core delivered:** one-time state/PKCE, exact callback binding, offline access, multiple-account linking, verified userinfo identity, refresh, reconnect, revoke and invalid-grant handling. Finish external integration verification and production consent configuration.
5. **YouTube API adapter — core delivered:** strict HTTPS video URL parsing, single top-level comment insertion, quota/error mapping, durable idempotency and unknown-outcome handling. Complete live Google integration verification.
6. **Dashboard integration — core delivered:** account selection, individually assigned drafts, explicit per-comment confirmation, reauthorization/disconnect states and outcome history. Complete browser-to-service end-to-end verification.
7. **Production hardening:** verify deployment configuration, monitoring and redaction, Google consent-screen verification, YouTube policy requirements and an operational restore drill. Exact-head CI remains a required PR acceptance gate.

## Completion rules

- Every behavior increment is test-first and includes security/failure-path tests.
- Keep the service independently deployable and independently testable.
- Do not add YouTube routes to Harvester or exchange/trading packages.
- Do not implement unattended multi-account posting or coordinated engagement workflows.
- The parent issue remains open until the complete reviewed feature and its acceptance criteria are delivered.
