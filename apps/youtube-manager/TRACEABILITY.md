# YouTube Manager — Issue #2179 Traceability

| Requirement | Implementation | Verification |
|---|---|---|
| Isolated application; no Harvester/Broker/trading dependency | `apps/youtube-manager/src/index.js`, app-local domain/application/infrastructure | package dependency audit; app test suite |
| Loopback-only listener and exact origin/Host/Fetch Metadata | `src/config/resolve-server-config.js`, `src/infrastructure/http/create-youtube-manager-server.js` | `resolve-server-config.test.js`, `create-youtube-manager-server.test.js`, `pairing-session.test.js`, `server-route-failure-modes.test.js` |
| One-time local pairing and hashed, expiring, revocable sessions | `src/infrastructure/persistence/create-local-session-repository.js` | `create-local-session-repository.test.js`, `pairing-session.test.js`, `session-authentication.test.js` |
| CSRF on every mutation | HTTP mutation handlers and `hasValidCsrfToken` | `session-authentication.test.js`, `draft-submission-routes.test.js`, `server-route-failure-modes.test.js` |
| Owner-scoped account persistence and safe metadata | `create-youtube-account-repository.js`, `create-google-account-use-cases.js` | account repository/use-case tests; OAuth route tests |
| Versioned AES-256-GCM credentials and PKCE | `create-credential-cipher.js`, `create-account-credential-repository.js`, `create-oauth-transaction-repository.js` | crypto, credential repository and OAuth transaction tests |
| Startup key rotation and missing-key fail-closed behavior | `src/index.js`, credential and OAuth transaction repositories | credential rotation and OAuth transaction rotation tests |
| Shared Google OAuth transport, offline access, scope, identity and revoke | `@coinzilla/google-services`, `create-google-account-use-cases.js` | shared package tests, Google account use-case tests, full integration test |
| Multi-account, reconnect and reauthorization | `create-youtube-account-repository.js`, `create-google-account-use-cases.js` | account repository and use-case tests |
| Strict YouTube URL parsing and assigned drafts | `parse-youtube-video-id.js`, `create-comment-draft-repository.js` | parser and draft repository tests |
| One explicit comment confirmation and durable idempotency | `create-comment-submission-use-cases.js`, `create-comment-submission-repository.js`, HTTP submit route | submission use-case/repository and route tests |
| Official YouTube top-level comment API and no automatic retry | `create-youtube-data-api.js` | YouTube Data API adapter tests |
| Durable succeeded/failed/unknown outcomes and interrupted-pending recovery | submission repository and startup composition | submission repository/use-case tests; integration test |
| Dashboard pairing/account/draft/confirmation/history | `apps/dashboard/src/app/features/youtube-manager/`, app navigation/template | Dashboard API/component/navigation tests |
| WAL-aware encrypted backup, retention and restore | `create-youtube-manager-backup-service.js`, backup/restore CLI, `@coinzilla/db` | backup service tests; database package backup/restore tests |
| Schema, migrations and owner/composite constraints | `DATABASE.md`, `youtube-manager-migrations.js` | database migration/schema tests |
| Product, architecture, domain behavior and operational docs | `SPEC.md`, `ARCHITECTURE.md`, `DOMAIN_SCENARIOS.md`, `README.md`, `ROADMAP.md`, `DATABASE.md` | documentation link workflow |

## Verification status

The source and test artifacts above are included in this PR. Final acceptance still requires the complete repository CI suite to run and pass on the exact PR head, plus a deployment-side Google consent-screen check and restore drill. No live Google account or public comment is used by the offline integration tests.
