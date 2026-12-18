# YouTube Manager — Product Specification

**Status:** implementation baseline for Issue #2179  
**Deployment model:** local-only service paired to the Coinzilla Dashboard  
**Default endpoints:** Dashboard `127.0.0.1:4200`, service `127.0.0.1:4300`

## 1. Purpose

YouTube Manager is an isolated application for manually preparing and publishing individual YouTube top-level comments from one of the operator's explicitly connected Google accounts. It is not part of the Harvester trading process and has no trading, broker, exchange or Harvester dependency.

The operator writes each comment, selects the destination video and assigns exactly one connected account. A separate human confirmation is required for every public YouTube mutation.

## 2. Actors and identity

- **Local operator:** the person controlling the local Dashboard and the deployment-managed pairing secret.
- **Local installation owner:** one stable owner identifier created by the service on first successful pairing.
- **Google account:** an independently linked YouTube identity, scoped to the local installation owner.

The Dashboard does not provide an authenticated Coinzilla identity. This release deliberately does not invent a remote identity provider or treat localhost access as authentication. A deployment-managed, one-time pairing secret establishes the single local owner session.

Multiple Google accounts may be linked to that owner. The service never rotates accounts automatically and never selects an account on the operator's behalf during submission.

## 3. In-scope capabilities

1. Loopback-only service startup, health/readiness and graceful close.
2. One-time local pairing, persistent hashed sessions, expiry, revocation, exact origin/host checks, Fetch Metadata and CSRF protection.
3. Owner-scoped account, draft and submission application/repository boundaries.
4. Deployment-managed versioned AES-256-GCM encryption for Google refresh credentials, OAuth PKCE verifiers and database backup envelopes.
5. Google OAuth authorization-code flow with state, PKCE S256, offline access, account identity lookup, refresh/reconnect and explicit revoke/disconnect. OAuth transport uses the shared `@coinzilla/google-services` package.
6. Strict HTTPS YouTube video URL parsing and assigned comment drafts.
7. Draft preparation followed by one explicit confirmation per individual top-level comment.
8. Official YouTube Data API v3 submission, durable idempotency and outcome history.
9. Dashboard pairing, account management, assigned draft lifecycle, per-comment confirmation and history.
10. WAL-aware encrypted backup scheduling, retention and verified restore procedures using `@coinzilla/db`.

## 4. Explicit non-goals

- Unattended or scheduled comment posting.
- Bulk posting, batch submission or multi-comment requests.
- Automatic account rotation or automatic account selection.
- Automated comment generation, engagement manipulation, spam or moderation evasion.
- Replying to existing comment threads; this release submits top-level comments only.
- Remote/multi-user identity, networked deployment or public internet exposure.
- Any change to Harvester, Brokers, trading strategies or exchange execution.

## 5. Account lifecycle

1. The operator starts Google authorization from the paired Dashboard.
2. The service creates a short-lived, one-time state and PKCE transaction, bound to the exact Dashboard origin and configured redirect URI.
3. The browser visits Google's authorization endpoint. The service exchanges the callback code server-side through `@coinzilla/google-services`.
4. The service requires the YouTube comment scope and obtains the Google subject from the authenticated userinfo endpoint.
5. The refresh token is encrypted before persistence. Access tokens remain in process memory only.
6. Reconnect updates the existing owner/Google-subject account. If Google omits a replacement refresh token, an existing refresh credential is retained; a new account without one remains in `reauthorization_required`.
7. Disconnect revokes the refresh credential at Google before clearing the encrypted local credential and marking the account revoked.

Only safe account metadata is returned to the Dashboard. Google access and refresh tokens, PKCE verifiers, client secrets and raw OAuth state are never returned.

## 6. Draft lifecycle

A draft contains:
- one owner,
- one explicitly assigned connected account,
- one parsed YouTube video ID,
- one human-written comment body,
- a lifecycle status.

The operator can create, edit, prepare and cancel a draft. Preparing a draft does not publish it. The account must still be connected when the draft is prepared and again when submission begins.

## 7. Submission contract

A submission request contains only:
- the draft identifier,
- `confirmed: true`,
- a unique idempotency key generated for that human confirmation.

The server loads the assigned account, video ID and comment body from the owner-scoped draft. The client cannot override these values in the submission request.

A durable `pending` record is committed before the YouTube API mutation. The outcome is one of:

- `succeeded`: YouTube returned a complete response containing the comment identifier.
- `failed`: the service has a definite rejection or failed before the YouTube mutation was sent.
- `unknown`: a network/server/response ambiguity means the service cannot prove whether YouTube accepted the comment.

A duplicate idempotency key returns the existing record and never repeats the external mutation. Pending, unknown and succeeded attempts lock the draft against another attempt. Only a definite failed outcome permits a new, separately confirmed attempt. Pending records found after process restart become unknown; they are never replayed automatically.

## 8. Security requirements

- Bind the service to `127.0.0.1`; reject non-loopback listener configuration.
- Allow only exact configured loopback Dashboard origins.
- Validate Host, Origin and Fetch Metadata on mutations.
- Use an HttpOnly, Secure, SameSite=Strict session cookie and a separate readable CSRF cookie echoed in `X-CSRF-Token`.
- Persist hashes of pairing/session/CSRF secrets, never their raw values.
- Require CSRF validation for every state-changing API route.
- Use short-lived one-time OAuth state and PKCE S256.
- Encrypt refresh tokens and PKCE verifiers with deployment-managed, versioned AES-256-GCM keys and owner/state-bound associated data.
- Never expose Google tokens or client secrets to browser code, local storage, API responses or logs.
- Fail closed on unknown external mutation outcomes.

## 9. Persistence, backup and restore

SQLite remains on local same-host storage. Online backups use the shared `@coinzilla/db` WAL-aware backup API, not a copy of the live main database file. Backup files are encrypted with the active deployment-managed key version, restricted by local file permissions and pruned to the configured retention count.

Restore uses the shared `restoreSqliteDatabase` API, validates the restored schema, refuses to overwrite an existing target and rotates restored credential envelopes to the active key version. Every key version needed by retained backup files must remain available until those files expire or are re-encrypted.

## 10. Acceptance

The implementation is considered ready for review when:
- the Dashboard and server use the same isolated application contracts;
- all data routes are authenticated and owner-scoped;
- every mutation is CSRF-protected;
- Google tokens never leave the service;
- every public comment requires one explicit human confirmation;
- duplicate requests cannot duplicate a YouTube mutation;
- unknown outcomes are durable and never treated as success or retried;
- the complete offline test suite, coverage, repository quality and all CI workflows pass on the exact PR head;
- deployment and restore-drill evidence is recorded before production use.
