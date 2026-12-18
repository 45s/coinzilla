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
- [ ] Authentication, OAuth execution, token encryption/key management, account/comment API routes and YouTube API operations are not implemented.

## Implementation sequence

1. **Server foundation — complete:** establish the independently runnable service, operational lifecycle, configuration, health contract and persistent schema. Keep Harvester and trading untouched.
2. **Identity and trust boundary (required before data routes):** decide how the existing single-user/local Dashboard authenticates to this service; define session ownership, CSRF protection, origin policy, local versus networked deployment and tenant identity before adding account endpoints.
3. **Persistence and cryptography (schema foundation delivered):** implement authenticated encryption with deployment-managed keys, key rotation, safe credential writes/deletion, backup/restore and retention controls.
4. **Google OAuth lifecycle:** implement authorization state, callback validation, offline access, multiple-account linking, identity verification, refresh/reconnect/revoke and failure handling.
5. **YouTube API adapter:** implement video URL parsing, comment-thread insertion, quota/error mapping and duplicate-submission safeguards.
6. **Dashboard integration:** add the YouTube Manager page, account selection, individually assigned drafts, explicit per-comment confirmation and outcome history.
7. **Production hardening:** verify deployment TLS/ingress, monitoring and redaction, retention/deletion, Google consent-screen verification and YouTube policy requirements.

## Completion rules

- Every behavior increment is test-first and includes security/failure-path tests.
- Keep the service independently deployable and independently testable.
- Do not add YouTube routes to Harvester or exchange/trading packages.
- Do not implement unattended multi-account posting or coordinated engagement workflows.
- The parent issue remains open until the complete reviewed feature and its acceptance criteria are delivered.
