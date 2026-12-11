# Hosting a remote MCP on Cloudflare (researched 2026-12-11)

## Framework
- **`createMcpHandler(factory)`** (`agents/mcp/server`) + `McpServer` from `@modelcontextprotocol/server` (SDK v2) is the recommended path: stateless, no DO/session, one `/mcp` route for 2026-07-28 and older Streamable HTTP clients. Options: `route`, `allowedOriginHostnames`, `authContext`, `responseMode`.
  - https://developers.cloudflare.com/agents/model-context-protocol/apis/handler-api/
  - https://developers.cloudflare.com/changelog/post/2026-07-27-agents-sdk-v0.20.0-mcp-sdk-v2/
- **`McpAgent`** (DO per session) is deprecated / feature-frozen, SDK v1 only.
- Templates (cloudflare/ai, migrated to `createMcpHandler` in PR #680): `remote-mcp-authless`, `remote-mcp-github-oauth`, `remote-mcp-cf-access`, `remote-mcp-server-bearer-auth`, `remote-mcp-auth0`, `remote-mcp-authkit`, … https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/

## Auth
- **`@cloudflare/workers-oauth-provider` 1.x** (https://github.com/cloudflare/workers-oauth-provider):
  - `OAuthProvider` = AS + protected `/mcp` in one Worker (`apiRoute`, `apiHandler`, `defaultHandler` owns `/authorize`).
  - KV binding `OAUTH_KV`; tokens/codes stored hashed; `props` from `completeAuthorization()` encrypted, readable via `getMcpAuthContext()`.
  - Pre-registered clients, CIMD (`clientIdMetadataDocumentEnabled: true`, needs `global_fetch_strictly_public` compat flag), DCR.
  - 1.x: `resourceMetadata: { resource }`, `refreshTokenIdleTTL`, consent/upstream helpers, `purgeExpiredData()`.
- Options for single user:
  1. **Recommended**: OAuthProvider + own `/authorize` page (password or TOTP/passkey from secret, constant-time compare, Rate Limiting binding, consent screen). CIMD + DCR.
  2. Cloudflare Access Managed OAuth / MCP portal (claude.ai compatibility unconfirmed).
  3. GitHub upstream restricted to own login.
  4. Authless + secret URL: avoid (health data, no revocation).

## Storage
- Wrangler secrets for static values (password/TOTP seed, encryption key). Secrets Store is read-only, can't hold rotating tokens.
- **Single Durable Object (SQLite) `idFromName("garmin")`** for Garmin tokens: strong consistency, acts as a lock. Dedupe refresh with in-memory promise or `blockConcurrencyWhile`; persist rotated refresh token before use.
- KV: eventually consistent, 1 write/s/key, OK only with single writer. D1 unnecessary.
- Encrypt token blob with AES-GCM (key in secret) as defence in depth.

## Outbound to Garmin (highest risk)
- Since ~2026-03-17 Garmin SSO is behind Cloudflare bot checks (TLS fingerprinting, UA filtering); cloud IPs mostly blocked for login. garth deprecated (https://github.com/matin/garth/discussions/222); see https://github.com/cyberjunky/python-garminconnect/issues/332.
- Workaround: **login locally**, upload tokens. DI OAuth2 refresh via `POST https://diauth.garmin.com/di-oauth2-service/oauth/token` (`grant_type=refresh_token`) works with plain fetch from a local machine; from Cloudflare IPs **unproven** (https://github.com/isllabres/garmin-mcp-server/issues/17).
- Never log in from the Worker. Fixed mobile UA. 401/400 ⇒ mark session dead. Back off on 429.

## Cron & limits
- Cron Triggers (free: 5/account). E.g. `0 */6 * * *` refresh.
- Free: 10 ms CPU/invocation, 50 subrequests, 100k req/day. Paid $5/mo: 30M CPU-ms, up to 5 min CPU, 10k subrequests. https://developers.cloudflare.com/workers/platform/limits/

## Dev & deploy
- `wrangler dev` (`.dev.vars`, `--test-scheduled`), MCP Inspector, `claude mcp add --transport http garmin https://<worker>/mcp`.
- CI: `cloudflare/wrangler-action` with `CLOUDFLARE_API_TOKEN`.

## MCP Apps on Workers
- No Cloudflare MCP Apps doc; ChatGPT-app demo pattern: single-file HTML via `vite-plugin-singlefile`, served from `ASSETS` binding (https://developers.cloudflare.com/workers/demos/chatgpt-app/).
- Use `@modelcontextprotocol/ext-apps` server helpers (`registerAppTool`, `registerAppResource`); read HTML from a bundled string/ASSETS. Not verified on Workers + SDK v2.

## Recommended stack
TS Worker · `createMcpHandler` + `McpServer` · wrapped in `OAuthProvider` 1.x (OAUTH_KV, CIMD + DCR, own `/authorize` with password/TOTP + rate limit + consent) · one SQLite DO for Garmin credentials (AES-GCM) with deduped refresh · cron every 6 h · Garmin login done locally and uploaded · wrangler-action deploy · free plan first. **First spike**: throwaway Worker to confirm Garmin endpoints accept Cloudflare egress; fallback is a home server behind Cloudflare Tunnel.
