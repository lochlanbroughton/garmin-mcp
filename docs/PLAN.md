# Garmin MCP: implementation plan

A personal, single-user remote MCP server on Cloudflare Workers that exposes all reachable Garmin Connect data, for claude.ai, Claude Desktop and Claude Code.

- Tool surface and MCP Apps candidates: [TOOLS.md](TOOLS.md)
- Research behind this plan (Dec 2026): [research/](research/)

## TL;DR

- **Backends.** The core is Garmin's official **Personal API** (Oct 2026). It needs only a self-serve key, works from Workers and is read-only (~26 GETs). An optional **extended** backend uses the unofficial connectapi with a DI OAuth2 refresh token from a *local* login. It unlocks writes, training status/readiness, devices, gear, workouts, calendar, courses and more.
- **Stack.**
  - TypeScript Worker, `createMcpHandler` plus `@modelcontextprotocol/server` v2. `McpAgent` is deprecated.
  - `@cloudflare/workers-oauth-provider` 1.x with your own password + TOTP login page.
  - One SQLite Durable Object as the credential vault, refresh lock and cache. A cron job runs every 6 h.
- **Biggest risk.** It is untested whether Garmin accepts connectapi/diauth calls from Cloudflare egress. **M0 is a spike that decides this** before we build extended mode.
- **Tools.** 54 core tools: 29 read, 4 composite, 21 write. About 22 tools work in Personal-only mode.
- **MCP Apps.** 10 candidates, all TBC. Recommended top 3: the trends dashboard, the activity viewer and the sleep hypnogram.

## 1. Architecture

| Component | Role |
|---|---|
| Worker `src/index.ts` | `OAuthProvider` wraps everything. `apiRoute: "/mcp"` goes to the `createMcpHandler(factory)` handler. `defaultHandler` serves `/authorize`, `/admin/*` and `/healthz`. |
| MCP server factory | Builds a fresh `McpServer` for each request (stateless, works with 2025-era and 2026-07-28 clients). It registers tools by capability and scope. |
| `GarminVault` DO (SQLite, `idFromName("garmin")`) | Encrypted credentials, single-flight token refresh, health state, response cache, idempotency keys, audit log |
| `OAUTH_KV` | OAuthProvider clients, grants and tokens (hashed) |
| `RATE_LIMITER` binding | Rate limits for `/authorize`, `/admin` and `/mcp` |
| Cron `0 */6 * * *` | Proactive refresh, health probe, key-expiry check, `purgeExpiredData()`, cache GC |
| `ASSETS` | Single-file MCP Apps HTML |

```
Claude (web/Desktop/Code)
   │ 401 → PRM → CIMD/DCR → /authorize (pw+TOTP+consent) → token
   ▼
Worker: OAuthProvider ──/mcp──▶ createMcpHandler(factory(scopes, caps))
                                    │ tool handler
                                    ▼
                              GarminClient (router)
                         ┌──────────┴───────────┐
                 PersonalProvider        ExtendedProvider
                         └──── GarminVault DO ──┘  getAccessToken() / cache / health
                                    │ fetch (fixed UA)
             personal.connectapi.garmin.com   connectapi.garmin.com + diauth
```

The DO only issues tokens and holds the cache. Garmin calls go out directly from the Worker, so the DO never becomes a throughput bottleneck.

## 2. Garmin backend strategy

**Interface.** `GarminClient.get(endpointKey, params, opts)` and `.write(endpointKey, body)`. `src/garmin/routes.ts` maps each `endpointKey` (e.g. `sleep.daily`) to `{ personal?, extended?, ttl, maxRangeDays, normalize }`.

**Providers**
- **Personal (core)**
  - The key (encrypted) and its expiry are uploaded through `/admin`.
  - The key is exchanged for a 24 h JWT, cached until `exp − 10 min`.
  - A 401 triggers one re-exchange. If the exchange itself returns 401/403, the state becomes `key_invalid`.
- **Extended (optional, off by default)**
  - A local CLI uploads the DI access and refresh tokens. Refresh goes through `diauth` with `grant_type=refresh_token`.
  - The rotated refresh token is **persisted before use**.
  - Requests carry fixed mobile headers.
  - It **never logs in from the Worker**.

**Routing**
- Use Personal when the endpoint exists there and the backend is healthy.
- Otherwise use extended, if it is enabled and healthy or degraded.
- Fall back only on `unsupported`, never on data errors.

**Capability flags.** `caps = {personal, extended, writes}` is read from the DO and cached for 60 s. A tool is registered only if its backends are available. `garmin_connection_status` is always registered. Tool ordering is deterministic.

**Health states.** `unconfigured → healthy ⇄ degraded → auth_failed | key_expired | blocked`.

| Upstream | Action |
|---|---|
| 401 | Refresh or re-exchange once, then `auth_failed` with an actionable error |
| 403 (CF challenge / HTML) | `blocked`, provider disabled for 6 h |
| 429 | **Never retry.** Honour `Retry-After`, else back off 15 min doubling to 6 h, and fail fast meanwhile |
| 5xx / timeout | One jittered retry. Three failures in 10 min → `degraded` |

**Call limits.** Calls run sequentially. Ranges are chunked by `maxRangeDays` (28, 31 or 365 days). Each tool call is capped at 40 subrequests, under the free plan's 50.

**Cache (DO SQLite)**

| Data | TTL |
|---|---|
| Profile, zones, types | 24 h |
| Today / intraday | 5 min |
| Days D-2 and older | 7 d |
| Activity details | 30 d |
| Lists | 10 min |

Writes invalidate cache entries by prefix. `fresh=true` bypasses the cache. FIT files are parsed on demand and not cached.

## 3. Auth & secrets

**MCP client auth**
- `OAuthProvider` serves PRM with `resource` and supports **CIMD** (`global_fetch_strictly_public` flag) and DCR.
- Access tokens last 1 h. Refresh tokens rotate, with a 30-day idle TTL.
- `/authorize` is a server-rendered page:
  - PBKDF2 password check plus TOTP (±1 step), using constant-time comparison.
  - Rate limit of 5 attempts per 10 min per IP.
  - Consent screen showing client name, redirect URI and scopes.
  - `__Host-` CSRF cookie, single-use 5-minute `state`, `frame-ancestors 'none'`.
- **Scopes**
  - `garmin:read` is the default.
  - `garmin:write` must be ticked explicitly at consent and also needs `WRITES_ENABLED=true`.
  - Write tools are registered only for tokens that carry the write scope.
- Callbacks: `https://claude.ai/api/mcp/auth_callback` and loopback for Claude Code.

**Secrets**

| Secret | Purpose |
|---|---|
| `OWNER_PASSWORD_HASH` | PBKDF2 hash with salt |
| `OWNER_TOTP_SECRET` | Base32 TOTP seed |
| `VAULT_ENC_KEY` | AES-256-GCM key for DO blobs |
| `COOKIE_SIGNING_KEY` | CSRF and admin session cookies |
| `ADMIN_API_TOKEN` | Used by the login CLI to upload DI tokens |

Vars: `EXTENDED_ENABLED`, `WRITES_ENABLED`, `RAW_GET_ENABLED`, `GARMIN_REGION` (`com` or `cn`), `ALLOWED_ORIGINS`.

**Vault.** DO table `credentials(provider, ciphertext, iv, key_version, expires_at, updated_at)`. Encryption is AES-GCM with a random IV and AAD set to the provider. `key_version` allows key rotation.

**Admin**
- `/admin` is a page behind password + TOTP with a 15-minute session. It shows status, key expiry and backend health. From there you can paste the Personal API key and its expiry, toggle extended mode, and wipe the cache or credentials.
- `POST /admin/api/extended-tokens` takes `ADMIN_API_TOKEN` plus an HMAC timestamp, and is used by the CLI.

**Key expiry.** Cron flags the key 14 days before it expires. The warning appears in `garmin_connection_status`, as a one-line footer on tool results, and as a banner in `/admin`.

## 4. Repo layout

```
src/
  index.ts                  OAuthProvider wiring, scheduled handler
  server/factory.ts         McpServer per request; capability/scope registration
  server/register.ts        defineTool(): annotations, zod in/out schemas, error mapping
  auth/{authorize,totp,password,ratelimit}.ts  auth/consent.html.ts
  admin/{routes.ts,ui.html.ts}
  vault/GarminVault.ts      DO: credentials, single-flight refresh, health, cache, audit
  vault/crypto.ts
  garmin/client.ts          router + chunking + cache
  garmin/routes.ts          endpointKey → {personal, extended, ttl, maxRangeDays}
  garmin/personal/{auth,provider}.ts
  garmin/extended/{auth,provider,headers}.ts
  garmin/normalize/{units,time,activity,sleep,...}.ts
  garmin/fit.ts             @garmin/fitsdk parse, summarise, downsample (LTTB)
  tools/<domain>.ts         one file per TOOLS.md domain
  resources/  prompts/
  apps/<app>/{index.html,main.ts}   Vite + vite-plugin-singlefile → dist/apps → ASSETS
  lib/{errors,log,dates,untrusted}.ts
scripts/garmin-login/       Python (uv), pins garminconnect==0.3.x; login → upload → delete local copy
scripts/record-fixtures/    local-only, redacting recorder
tests/{unit,contract,fixtures,smoke}/
wrangler.jsonc  vitest.config.ts  .dev.vars.example
.github/workflows/{ci.yml,deploy.yml}
docs/{PLAN.md,TOOLS.md,research/,runbook.md,spike.md}
```

The login CLI is written in Python because python-garminconnect is the only maintained login implementation, and it handles TLS impersonation and MFA. The CLI deletes its local token copy after uploading, because refresh tokens rotate.

## 5. Conventions

- **Names.** `garmin_<domain>_<action>`, at most 64 characters.
- **Annotations.** Every tool sets `title`, `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint: true`. Deletes and setting or zone changes are `destructiveHint: true`.
- **`response_format`.** `concise` (default) or `detailed`. Time series are downsampled with `max_points`, default 200.
- **Dates**
  - Inputs are `YYYY-MM-DD` or the presets `today`, `yesterday`, `last_7_days` and `last_30_days`, resolved in the profile's timezone.
  - Outputs are ISO 8601 with an offset, plus the local `date`.
  - Clamping is always reported.
- **Lists.** `limit` (default 20, max 100) plus an opaque `cursor`. Responses include `next_cursor`.
- **Units.** Metric with units in field names (`weight_kg`), converted from Garmin's units (g → kg, m/s → pace). Imperial is used only if the profile's `measurementSystem` asks for it, and the raw values are kept.
- **Output.** Every tool has an `outputSchema` (zod) and returns `structuredContent` plus the same JSON as text.
- **Errors.** `isError: true` with an error code and the fix, e.g. `AUTH_EXPIRED` (upload a new key at /admin), `RATE_LIMITED` (with retry_after), `BACKEND_UNAVAILABLE`, `UNSUPPORTED_ON_BACKEND`, `RANGE_TOO_LARGE` or `NOT_FOUND`.
- **Untrusted text.** Activity, workout and course names, plus notes, go in a `user_text` field labelled as user data, truncated to 500 characters.
- **Logging.** Logs contain `cid`, `tool`, `endpointKey`, `backend`, `status`, `latency_ms` and `cache_hit`, and **never** bodies, tokens or health values.

## 6. Testing & CI

- **Unit tests** use vitest and `@cloudflare/vitest-pool-workers`, with a real DO/KV in Miniflare and `fetchMock` fixtures. They cover normalizers, routing, chunking, cache TTLs, health transitions, the never-retry-429 rule, crypto, TOTP and the authorize flow.
- **Contract tests**
  - Recorded locally, with redacted fixtures.
  - Validated with zod.
  - Re-recorded monthly to catch drift.
- **Smoke tests** run `npx @modelcontextprotocol/inspector --cli <url>/mcp --transport http`. They check `tools/list`, which must be deterministic and fully annotated, plus `garmin_connection_status` and one read.
- **CI** runs typecheck, lint, unit tests, the apps build and `wrangler deploy --dry-run`.
- **Deploy**
  - `cloudflare/wrangler-action` deploys a preview env for each PR, with separate DO/KV/secrets and Personal API only.
  - Prod deploys on tags from `main`, followed by a smoke test.

## 7. Milestones

| M | Deliverables | Exit criteria |
|---|---|---|
| **M0 Spike** | A throwaway Worker that does the Personal key exchange plus 3 GETs, plus a DI refresh and connectapi GETs using tokens from a CLI prototype. It also measures CPU ms per call and for FIT parsing. | **Decision gate**, written up in `docs/spike.md`: (1) the Personal API works from CF (required); (2) extended works from CF, otherwise use a local refresh relay or drop it; (3) choose the Free or Paid plan. |
| **M1 Skeleton + auth** | OAuthProvider, `/authorize` (pw + TOTP + consent + rate limit), CIMD + DCR, GarminVault + crypto, `/admin` key upload, cron, `garmin_connection_status`, CI + preview | The server connects from claude.ai, Desktop and Claude Code. Inspector passes. A bad TOTP gets rate-limited. |
| **M2 Personal reads** | `GarminClient` + PersonalProvider, normalizers, cache, every Personal-mode tool (about 22) including the composites and FIT-derived streams | Every Personal endpoint is covered and has fixtures. The expiry warning works. |
| **M3 Extended reads** | Login CLI, token upload, ExtendedProvider, health and backoff, all E-only read tools | Token rotation survives 7 days unattended. Tools disappear cleanly when extended mode is off or blocked. |
| **M4 Writes** | `garmin:write` scope and consent checkbox, `WRITES_ENABLED`, 21 write tools, dry runs, idempotency keys, audit log, cache invalidation | Every write has the right hints and an audit row. A read-only token never sees write tools. |
| **M5 MCP Apps** | Vite single-file pipeline into ASSETS, `registerAppResource`/`registerAppTool`, CSP, the chosen top 3 apps | Apps render in claude.ai, Desktop and MCPJam. The tools stay useful without the UI. |
| **M6 Hardening** | Abuse tests, a key-rotation runbook, alerting on `blocked` and `auth_failed`, README and setup guide, a fixture re-record job | A fresh deploy from the README takes under 30 min. A grep test shows no health data in logs. |

## 8. Risks

| Risk | Mitigation |
|---|---|
| Garmin rejects CF egress for connectapi/diauth | The M0 gate. Fallbacks are a local refresh relay, a home relay behind Cloudflare Tunnel, or Personal-only. |
| Garmin account blocked | No logins from the Worker, sequential calls, aggressive caching, never retry 429. |
| Refresh token rotation race | Single-flight refresh in the DO, persisting before use. The CLI deletes its local copy. |
| Personal key expires silently | Store the expiry, warn at 14 days, use 1-year keys. |
| Unofficial API ToS or breakage | Extended mode is off by default and isolated. Contract tests catch drift. The core uses the sanctioned API. |
| Garmin's Oct 2026 terms may restrict AI use (unconfirmed) | Read the Personal API key terms when creating the key. |
| SDK v2 or ext-apps immaturity on Workers | Pin versions. M5 is isolated. |
| Free-plan CPU and subrequest limits (FIT parsing) | Measure in M0. Downsample. Upgrade to the $5 plan if needed. |
| Prompt injection via free text | `user_text` labelling. Writes are gated by scope, flag and hints. |
| Credential theft | Password + TOTP, AES-GCM vault, hashed OAuth tokens, rate limits, no token passthrough. |

## 9. Open decisions (defaults in bold)

1. **MCP Apps.** Which apps to build: **A2 trends dashboard, A1 activity viewer, A3 sleep hypnogram** (see TOOLS.md §5).
2. **Extended (unofficial) backend.** **Build it, off by default, and enable it only if M0 passes.**
3. **Writes.** **Ship them in M4, with `WRITES_ENABLED=false` in prod until you opt in.**
4. **`garmin_raw_get` escape hatch.** **Build it behind `RAW_GET_ENABLED`, off by default.**
5. **Workers plan.** **Start on Free and decide at M0.**
6. **Login factor.** **Password + TOTP, with passkeys later.**
7. **Domain.** **A custom domain `garmin-mcp.<your-domain>` from M1**, so the connector URL stays stable.
8. **Personal API key lifetime.** **1 year.**
9. **Units.** **Follow the profile's `measurementSystem`, keeping raw metric values in `structuredContent`.**
