# YouTube Manager service

An isolated Node.js application for YouTube account integrations. It is intentionally separate from Harvester and the trading/broker domains.

## Current delivery

The initial server foundation provides:

- A dedicated workspace package, `@coinzilla/youtube-manager`.
- A loopback-only default listener at `127.0.0.1:4300`.
- Explicit host/port configuration through `YOUTUBE_MANAGER_HOST` and `YOUTUBE_MANAGER_PORT`.
- Liveness and readiness endpoints: `GET /health/live` and `GET /health/ready`.
- JSON 404/405 responses, no permissive CORS headers, and no-store health responses.
- Graceful shutdown on SIGINT/SIGTERM and a source identity banner / side-effect-free `--version`.

This foundation does not yet implement authentication, OAuth, database persistence, token encryption, or YouTube API operations. Health readiness currently means only that the HTTP process is listening; it does not claim that external dependencies are configured.

## Run

From the repository root:

```sh
pnpm --filter @coinzilla/youtube-manager dev
```

Production-style start:

```sh
pnpm --filter @coinzilla/youtube-manager start
```

Configuration:

| Variable | Default | Meaning |
| --- | --- | --- |
| `YOUTUBE_MANAGER_HOST` | `127.0.0.1` | Listener host. Set explicitly for a networked deployment. |
| `YOUTUBE_MANAGER_PORT` | `4300` | Listener port, integer 0–65535. Port 0 asks the OS for an ephemeral port. |

No local environment file is required or read by this application.

## Verification

```sh
pnpm --filter @coinzilla/youtube-manager test
pnpm --filter @coinzilla/youtube-manager test:coverage
```

## Next server increments

1. Define authenticated Coinzilla-user identity and the service-to-Dashboard trust boundary before exposing account data.
2. Add persistent account and OAuth transaction records using an explicitly selected database provider and application-owned migrations/schema.
3. Add OAuth state/CSRF validation, authorization-code exchange, refresh-token encryption and revocation lifecycle.
4. Add the minimum YouTube Data API client and individually confirmed comment operations.

Do not add YouTube routes to Harvester, browser token storage, account rotation, unattended bulk posting, or automated engagement workflows.
