# Google Services roadmap

**Owner:** Google Services package
**Initial consumer:** Harvester-hosted YouTube Manager ([integration contract](../../apps/harvester/docs/integrations/youtube-manager.md))
**Tracking:** [YouTube Manager #2179](https://github.com/45s/coinzilla/issues/2179), [PR #2180](https://github.com/45s/coinzilla/pull/2180)

## Delivered in this PR

- [x] Dependency-free Google OAuth 2.0 web-server provider with consumer-selected scopes, offline authorization, PKCE challenge, code exchange, refresh, OpenID identity and token revocation.
- [x] Google Sheets values client for read, update and append operations.
- [x] Typed redacted provider errors, input/response validation, request timeouts and unknown outcomes for ambiguous writes.
- [x] Public package facade, package tests/coverage, workspace CI registration and YouTube Manager consumer migration.

## Deliberately application-owned

- OAuth state generation/storage and callback/session validation.
- PKCE verifier persistence and encryption.
- Google account ownership, authorization policy and scope selection.
- Refresh-token storage, encryption, rotation, reconnect and deletion.
- Business workflows and retry/idempotency decisions.

## Future work

- Add further Sheets operations only when a real consumer requires them.
- Add other Google APIs as focused provider modules with their own request/response contracts and tests; do not create a speculative generic Google API framework.
- Keep the public API minimal and backward-compatible for existing consumers.
