# Google Services package instructions

These instructions apply to all work under `packages/google-services/`. Follow the repository root [AGENTS.md](../../AGENTS.md), [Engineering Standards](../../ENGINEERING_STANDARDS.md), and [AI Agent Workflow](../../AI_AGENT_WORKFLOW.md).

## Ownership

- Own reusable, provider-specific Google integration adapters: Google OAuth 2.0 web-server flows and Google Sheets API clients.
- Do not own application identity, account ownership, authorization policy, credential persistence/encryption, business workflows, or deployment configuration. Those remain with consuming applications.
- Keep Google API scopes selected by the consuming application. Never silently request additional scopes.
- Keep access/refresh tokens in the caller's trusted server-side boundary. Never log tokens, include them in errors, place them in URLs, or persist them in this package.
- Do not add Google SDK dependencies when the official HTTPS APIs can be used with Node.js built-ins and injected `fetch`.

## Structure and API

- `src/index.js` is the stable public export facade.
- Provider-specific code belongs in `src/oauth/` and `src/sheets/`; do not place provider implementations directly under `src/`.
- Keep OAuth transport mechanics separate from application-owned state, PKCE persistence, token encryption and user/account lifecycle.
- Sheets methods accept explicit access tokens and spreadsheet/range inputs. The caller owns scope grants and refresh-token lifecycle.
- Validate all inputs and provider responses at the boundary. Keep errors typed and redacted; classify ambiguous write outcomes as unknown.
- Inject `fetch` for deterministic offline tests.

## Required checks

```sh
pnpm --filter @coinzilla/google-services test
pnpm --filter @coinzilla/google-services test:coverage
pnpm lint:changed
pnpm lint
```

Use strict RED → GREEN → REFACTOR. Update this package's README and ROADMAP when public behavior or supported APIs change.
