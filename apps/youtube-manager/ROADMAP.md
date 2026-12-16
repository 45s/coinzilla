# YouTube Manager service roadmap

**Owner:** YouTube Manager application  
**Tracking:** [Issue #2179](https://github.com/45s/coinzilla/issues/2179)  
**Initial server foundation (implementation on open PR; not merged):** [PR #2180](https://github.com/45s/coinzilla/pull/2180)

## Current state

- [~] Independent workspace application under `apps/youtube-manager`.
- [~] Loopback-only default HTTP listener and explicit host/port configuration.
- [~] Liveness/readiness endpoints, JSON error responses, safe response headers and graceful shutdown.
- [~] Source identity banner and side-effect-free `--version`.
- [~] Unit tests, package coverage command and explicit CI matrix registration.
- [ ] No authentication, OAuth, persistence, encrypted token storage or YouTube API operations are implemented yet.

## Implementation sequence

1. **Server foundation — in progress:** establish the independently runnable service, operational lifecycle, configuration and health contract. Keep Harvester and trading untouched.
2. **Identity and trust boundary:** decide how the existing single-user/local Dashboard authenticates to this service; define session ownership, CSRF protection, origin policy, local versus networked deployment and tenant identity before adding account endpoints.
3. **Persistence and cryptography:** select a database provider at the application composition boundary, define application-owned schema/migrations, encrypt refresh tokens with deployment-managed keys, and test key rotation, backup/restore and deletion.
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
