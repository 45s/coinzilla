# YouTube Manager — Domain Scenarios

These scenarios define expected business behavior independently of the Dashboard presentation. The same application use cases are composed by the HTTP service and exercised by the Node test suite.

## 1. Pair local Dashboard

**Given** the service has a configured one-time pairing-code hash and no paired installation owner,  
**When** the Dashboard posts the correct code from the exact configured loopback origin with same-site Fetch Metadata,  
**Then** the service consumes the code once, creates/reuses the stable local owner, persists hashes of a new session and CSRF token, and issues secure cookies.

**Reject when:** the code is wrong/reused, the origin/Host differs, Fetch Metadata is cross-site, or the request body is invalid. No cookie is issued on rejection.

## 2. Start Google authorization

**Given** an authenticated owner session and CSRF token,  
**When** the operator requests account authorization,  
**Then** the service creates a short-lived one-time state, encrypted PKCE verifier, S256 challenge, exact redirect URI and initiating Dashboard origin, and returns a Google authorization URL.

**Reject when:** session/CSRF/origin checks fail or Google OAuth/key configuration is absent.

## 3. Complete Google authorization

**Given** a valid unexpired OAuth state,  
**When** Google redirects with an authorization code,  
**Then** the service consumes state once, decrypts the PKCE verifier, exchanges the code through `@coinzilla/google-services`, verifies the YouTube comment scope and fetches the stable Google subject from userinfo.

The service encrypts the refresh token before upserting the owner-scoped account. It redirects only to the exact Dashboard origin captured at authorization start.

**Reject when:** state is missing/expired/replayed, redirect URI does not match, code exchange fails, the required scope is absent, or userinfo cannot verify the identity. If a refresh token was issued without the required scope, the service attempts to revoke it and never persists it.

## 4. Reconnect account

**Given** an existing owner/Google-subject account,  
**When** the operator completes OAuth again,  
**Then** the same account is updated. If Google omits a replacement refresh token, the previous encrypted credential is retained. If no usable refresh token exists, the account remains in `reauthorization_required`.

## 5. Create and assign draft

**Given** a connected account owned by the current installation owner,  
**When** the operator creates a draft with one supported HTTPS YouTube video URL and non-empty comment body,  
**Then** the repository stores the parsed video ID, trimmed body and explicit account assignment with status `draft`.

**Reject when:** the account is missing, belongs to another owner, is not connected, the video URL is unsupported, or the comment body is empty/over the limit.

## 6. Prepare draft

**Given** an editable draft assigned to a currently connected account,  
**When** the operator selects Prepare,  
**Then** status changes from `draft` to `ready`. No external API call occurs.

Editing a ready draft returns it to `draft`; it must be prepared again. Drafts with pending, unknown or successful submission history cannot be edited.

## 7. Confirm and submit one comment

**Given** a ready draft and connected assigned account,  
**When** the operator confirms that individual comment in the Dashboard and the service receives `confirmed: true` with a new idempotency key,  
**Then** the service durably inserts a pending submission record before refreshing the access token and calling YouTube once.

The API request uses only the assigned account, parsed video ID and stored comment body. The API response must include both thread and top-level comment IDs before the result is recorded as succeeded.

## 8. Duplicate confirmation

**Given** a submission record already exists for an idempotency key,  
**When** the same key is received again for the same owner/draft,  
**Then** the existing outcome is returned and the YouTube API is not called again.

Reusing a key for another owner or draft is rejected as an idempotency conflict.

## 9. Definite failure and explicit retry

**Given** YouTube definitively rejects a request (for example, comments disabled or quota exceeded),  
**When** the service records a failed outcome,  
**Then** the operator can review the failure and, if appropriate, initiate a new attempt with a new explicit confirmation key.

No retry is automatic.

## 10. Unknown external outcome

**Given** a network failure, server error or incomplete success response after a YouTube mutation request may have been sent,  
**When** the service cannot prove whether YouTube accepted the comment,  
**Then** it records `unknown`, returns no success claim, and locks the draft against another submission.

The Dashboard tells the operator not to retry and exposes the durable history.

## 11. Interrupted process

**Given** a process restart finds a durable submission still in `pending`,  
**When** startup recovery runs,  
**Then** that record becomes `unknown`. The service does not replay the request.

## 12. Reauthorization and disconnect

- A refresh-token `invalid_grant` clears the unusable credential and marks the account `reauthorization_required`.
- A YouTube access-token rejection also marks the assigned account as requiring reauthorization.
- Disconnect first revokes the refresh token at Google, then clears the encrypted local envelope and marks the account revoked.
- No access or refresh token is included in any API response.

## 13. Backup and restore

- Backup uses the shared WAL-aware online backup API and encrypts the snapshot with the active key version.
- Retention removes only old files matching the YouTube Manager backup naming convention.
- Restore authenticates/decrypts the envelope, validates the SQLite snapshot through the shared restore API, refuses to overwrite an existing destination and rotates stored credential envelopes to the active key.
- If a required historical key is missing, restore fails closed.
