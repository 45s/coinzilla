# YouTube Manager service instructions

These instructions apply to all work under `apps/youtube-manager/`. Follow the repository root [AGENTS.md](../../AGENTS.md), [Engineering Standards](../../ENGINEERING_STANDARDS.md), and [AI Agent Workflow](../../AI_AGENT_WORKFLOW.md).

## Ownership and boundaries

- This application owns YouTube integration HTTP endpoints, Google OAuth lifecycle, YouTube API adapters, account-linking domain behavior, integration persistence, and its operational documentation.
- The Angular Dashboard is a client. It must not receive Google access or refresh tokens.
- Harvester, Brokers, trading strategies, exchange clients, and trading persistence are outside this application's ownership. Do not import their private source or add YouTube concerns to them.
- Use `packages/db` only as generic database infrastructure. Application schemas, records, migrations and repositories remain owned here.
- Do not assume the existing Dashboard has a general authentication/session backend. Establish and document the authenticated Coinzilla-user trust boundary before exposing account or token operations.
- The default listener is loopback-only. A networked deployment must explicitly configure its host and provide an authenticated, TLS-protected ingress; changing the bind host is not authentication.
- Never expose Google tokens to browser code, API responses, logs, traces, analytics or diagnostics. Never store them in browser storage or browser-readable cookies.
- Do not inspect local environment files or private account data during repository tasks. Use documented configuration and test-only credentials/mocks.

## Platform and user-safety constraints

- Use the public `@coinzilla/google-services` package for Google OAuth transport; do not copy or reimplement Google OAuth endpoints inside this application.
- Keep YouTube Data API v3 request policy and comment-submission semantics application-owned.
- Use official Google OAuth 2.0 and YouTube Data API v3 contracts only.
- Request the minimum scopes required for explicitly supported operations.
- Require explicit human confirmation for every comment submission.
- Do not implement account rotation, unattended bulk posting, repetitive/spam comments, engagement manipulation or policy-evasion behavior.
- Treat revoked credentials, quota exhaustion, disabled comments, moderation restrictions and ambiguous network outcomes as explicit states; never report an unknown outcome as success.

## Persistence and security

- Use the public `@coinzilla/db` entry point and `createSqliteDatabase` for application-owned relational migrations; never import `node:sqlite` directly.
- Keep schema/migrations/repositories in this app. Do not add YouTube-specific tables or policies to `packages/db`.
- Every account, draft and submission record is owner-scoped. Composite foreign keys must preserve owner boundaries.
- Never add plaintext token columns. Persist credentials only as a complete authenticated-encryption envelope after deployment-managed key management is implemented.
- Do not expose account/OAuth/comment data routes until authenticated Coinzilla-user identity, authorization, CSRF and origin policy are implemented and reviewed.
- Keep SQLite on local same-host storage; use the shared WAL-aware backup API, not live main-file copies.

## Development

From the repository root:

```sh
pnpm --filter @coinzilla/youtube-manager dev
pnpm --filter @coinzilla/youtube-manager test
pnpm --filter @coinzilla/youtube-manager test:coverage
```

Read this file and [ROADMAP.md](./ROADMAP.md) before changing the service. Read the relevant security, configuration, database and documentation standards when those boundaries are introduced.
