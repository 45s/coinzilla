# Google Services

Reusable, dependency-free server-side Google API adapters for Coinzilla applications.

## Included clients

### Google OAuth 2.0

`createGoogleOAuthProvider({ clientId, clientSecret, redirectUri, scopes, fetchImpl? })` provides:

- Offline authorization URL creation with caller-supplied scopes, one-time state and PKCE S256.
- Authorization-code exchange and refresh-token grants.
- OpenID Connect userinfo lookup.
- Token revocation.
- Typed, redacted errors and bounded requests.

The package does not choose scopes, create application sessions, persist OAuth state, encrypt tokens, own Google accounts, or decide when a token may be refreshed. Those responsibilities stay in the consuming application. A consumer should request only the scopes required by its feature.

### Google Sheets

`createGoogleSheetsClient({ fetchImpl? })` provides:

- `getValues({ accessToken, spreadsheetId, range })`
- `updateValues({ accessToken, spreadsheetId, range, values, valueInputOption? })`
- `appendValues({ accessToken, spreadsheetId, range, values, valueInputOption?, insertDataOption? })`

The client validates value matrices, encodes spreadsheet/range path segments, sends OAuth credentials only in the Authorization header, validates responses, and distinguishes definite failures from ambiguous write outcomes.

## Example

```js
import {
  createGoogleOAuthProvider,
  createGoogleSheetsClient,
} from "@coinzilla/google-services"

const oauth = createGoogleOAuthProvider({
  clientId,
  clientSecret,
  redirectUri,
  scopes: [
    "openid",
    "email",
    "https://www.googleapis.com/auth/spreadsheets",
  ],
})

const authorizationUrl = oauth.createAuthorizationUrl({ state, codeChallenge })
const tokens = await oauth.exchangeAuthorizationCode({ code, codeVerifier })

const sheets = createGoogleSheetsClient()
const rows = await sheets.getValues({
  accessToken: tokens.accessToken,
  spreadsheetId,
  range: "Sheet1!A1:C20",
})
```

## Security boundary

This is infrastructure, not an identity or credential store. Never expose Google tokens to browser code, logs, traces, analytics, diagnostics, or error messages. Consumers must securely store refresh tokens, validate OAuth state/PKCE, bind callbacks to their own redirect URI and user/session, and handle token rotation/revocation.

The package uses official Google HTTPS endpoints and Node.js built-ins. All tests inject `fetch`; no real Google credentials or network calls are required.

## Commands

```sh
pnpm --filter @coinzilla/google-services test
pnpm --filter @coinzilla/google-services test:coverage
```
