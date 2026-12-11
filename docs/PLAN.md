# Garmin MCP: implementation plan

A personal, single-user remote MCP server on Cloudflare Workers. It exposes all of Garmin's **official Personal API** to claude.ai, Claude Desktop and Claude Code.

- Tool surface and MCP Apps: [TOOLS.md](TOOLS.md)
- Research (Dec 2026): [research/](research/)

## TL;DR

- **Garmin access:** the official **Personal API** only (Lochlan, 2026-12-11).
  - You generate a key in Garmin Connect, and the server exchanges it for a 24 h bearer token.
  - It is read-only, has about 26 GET endpoints, and works over plain HTTPS from Workers.
  - The unofficial connectapi is out of scope. That means no writes, and no training readiness/status, devices, gear, workouts, calendar or courses.
- **Stack**
  - A TypeScript Worker using `createMcpHandler` and `@modelcontextprotocol/server` v2.
  - `@cloudflare/workers-oauth-provider` 1.x, with your own password + TOTP login page.
  - One SQLite Durable Object as the key vault and cache.
  - A daily cron job.
- **Tools:** 23 read-only tools (19 data tools, including status, and 4 composites), plus resources and prompts.
- **MCP Apps (decided):**
  - The three apps are the trends dashboard, the activity viewer and the sleep hypnogram.
  - The UI is built with Vercel's **UI SDK** for Web Components ([ui-sdk.dev](https://ui-sdk.dev/docs), `@ui-sdk/web`), bundled into single-file `ui://` resources.
  - The repo skill is in `.claude/skills/ui-sdk`, and agent notes are in `AGENTS.md`.

## 1. Architecture

| Component | Role |
|---|---|
| Worker `src/index.ts` | `OAuthProvider` wraps everything. `apiRoute: "/mcp"` goes to the `createMcpHandler(factory)` handler. `defaultHandler` handles `/authorize`, `/admin/*` and `/healthz`. |
| MCP server factory | Creates a fresh `McpServer` for each request, so it is stateless and works with both 2025-era and 2026-07-28 clients. |
| `GarminVault` DO (SQLite, `idFromName("garmin")`) | Holds the encrypted Personal API key and its expiry, the cached bearer token with single-flight re-exchange, health state, and the response cache. |
| `OAUTH_KV` | OAuthProvider clients, grants and tokens (stored hashed) |
| `RATE_LIMITER` binding | Rate limits for `/authorize`, `/admin` and `/mcp` |
| Cron `0 6 * * *` | Key-expiry check, health probe, `purgeExpiredData()` and cache GC |
| `ASSETS` | MCP Apps single-file HTML bundles |

```
Claude (web/Desktop/Code)
   │ 401 → PRM → CIMD/DCR → /authorize (pw+TOTP+consent) → token
   ▼
Worker: OAuthProvider ──/mcp──▶ createMcpHandler(factory)
                                   │ tool handler
                                   ▼
                             GarminClient ──getBearer()/cache──▶ GarminVault DO
                                   │ fetch
                                   ▼
                 personal.connectapi.garmin.com (.cn if GARMIN_REGION=cn)
```

## 2. Garmin client

- **Auth**
  - Exchange the key with `POST /personalapitoken-service/personal-api/personal-api-key/token` and the header `Authorization: ApiKey <key>`. The result is a JWT.
  - Cache the JWT until `exp − 10 min`, with single-flight re-exchange in the DO.
  - On a 401, re-exchange once. If the exchange itself returns 401/403, set the state to `key_invalid`.
- **Routes:** `src/garmin/routes.ts` maps each `endpointKey` to `{ path, ttl, maxRangeDays, normalize }`.
- **Range chunking:** dailysummaries 365 d; steps and stress 28 d; sleep, HRV, body battery and hydration 31 d. Calls run in sequence, with at most 40 subrequests per tool call (the free plan allows 50).
- **Health states:** `unconfigured → healthy ⇄ degraded → key_invalid | key_expired`.

| Upstream | Action |
|---|---|
| 401 | Re-exchange once, then `key_invalid`, with an actionable error |
| 429 | **Never retry.** Honour `Retry-After`. If there is none, back off for 15 min, doubling up to 6 h. |
| 5xx / timeout | One retry with jitter. After 3 failures in 10 min, set `degraded`. |

**Cache TTLs (DO SQLite)**

| Data | TTL |
|---|---|
| Profile, zones, activity types | 24 h |
| Today | 5 min |
| D-2 and older | 7 d |
| Activity detail / FIT-derived | 30 d |
| Lists | 10 min |

`fresh=true` bypasses the cache.

- **FIT:** `/download-service/files/activity/{id}` returns a ZIP. The server unzips it, then parses it with `@garmin/fitsdk`. It derives laps, zones and streams, and downsamples them with LTTB. Proprietary fields may have been stripped; this gets verified in M0.

## 3. Auth & secrets

- **OAuthProvider**
  - Protected resource metadata (PRM) with `resource`.
  - Client registration through CIMD (needs the `global_fetch_strictly_public` flag) and DCR.
  - 1 h access tokens. Refresh tokens rotate and expire after 30 days idle.
  - Callbacks: `https://claude.ai/api/mcp/auth_callback` and loopback for Claude Code.
- **`/authorize`**
  - PBKDF2 password + TOTP (±1 step), compared in constant time.
  - At most 5 attempts per 10 min per IP.
  - A consent screen showing the client and its redirect.
  - `__Host-` CSRF cookie, single-use `state`, `frame-ancestors 'none'`.
- **Scope:** a single scope, `garmin:read`.

**Secrets**

| Secret | Purpose |
|---|---|
| `OWNER_PASSWORD_HASH` | PBKDF2 hash and salt |
| `OWNER_TOTP_SECRET` | Base32 TOTP seed |
| `VAULT_ENC_KEY` | AES-256-GCM key for the DO |
| `COOKIE_SIGNING_KEY` | CSRF and admin session cookies |

Vars: `GARMIN_REGION` (`com` or `cn`), `ALLOWED_ORIGINS`.

- **Vault:** `credentials(ciphertext, iv, key_version, key_expires_at, updated_at)`, encrypted with AES-GCM using a random IV.
- **`/admin`** (password + TOTP, 15 min session)
  - Shows status, key expiry and health.
  - Lets you paste a new Personal API key with its expiry date, and wipe the cache or the key.
- **Key expiry:** the cron flags the key 14 days before it expires. The warning shows in `garmin_connection_status`, as a one-line footer on tool results, and as an `/admin` banner.

## 4. Repo layout

```
.claude/skills/ui-sdk/      Vercel UI SDK skill (skills-lock.json pins it)
src/
  index.ts                  OAuthProvider wiring, scheduled handler
  server/factory.ts         McpServer per request
  server/register.ts        defineTool(): annotations, zod in/out schemas, error mapping
  auth/{authorize,totp,password,ratelimit}.ts  auth/consent.html.ts
  admin/{routes.ts,ui.html.ts}
  vault/{GarminVault.ts,crypto.ts}
  garmin/{client.ts,routes.ts,auth.ts,fit.ts}
  garmin/normalize/{units,time,activity,sleep,...}.ts
  tools/<domain>.ts  resources/  prompts/
  lib/{errors,log,dates,untrusted}.ts
apps/                       MCP Apps UI (Web Components + Vite)
  components/               custom elements composed from @ui-sdk/web components (+ uPlot chart wrappers)
  styles.css                @ui-sdk/core/layer.css, then Tailwind; theme from host CSS vars
  src/{trends,activity,sleep}/main.ts
  vite.config.ts            vite-plugin-singlefile → dist/*.html → Worker ASSETS
scripts/record-fixtures/    local-only, redacting recorder
tests/{unit,contract,fixtures,smoke}/
wrangler.jsonc  vitest.config.ts  .dev.vars.example
.github/workflows/{ci.yml,deploy.yml}
```

## 5. MCP Apps UI stack

The UI uses Vercel's **UI SDK** ([docs](https://ui-sdk.dev/docs), source vercel-labs/ui, currently in beta). It provides unstyled, accessible behaviors and components: popups, lists, tabs, selects, sliders, keyboard, focus, ARIA. You compose them into your own components. Its official skill, `ui-sdk`, is installed at `.claude/skills/ui-sdk`.

- **Packages:** `@ui-sdk/web` and `@ui-sdk/core`, pinned to `0.1.0-beta.25` in the root `package.json`. They are Web Components with no framework. Importing an entry registers its tags, e.g. `import "@ui-sdk/web/tabs"`.
- **Styling**
  - Tailwind, with `@ui-sdk/core/layer.css` imported first.
  - Style from `data-slot` and state attributes (`data-open`, `data-pressed`).
  - Map host theme variables from `host-context-changed` onto CSS variables.
  - `@ui-sdk/core/web.css` gives a default look while prototyping.
- **Charts:** use **[uPlot](https://github.com/leeoniya/uPlot)** (decided 2026-12-11). UI SDK ships no charts.
  - uPlot is MIT-licensed, about 45 KB minified, has no dependencies and no framework, and renders to canvas.
  - It has built-in cursor sync across charts (`cursor.sync`), drag-to-zoom, bands, multiple axes and stepped paths.
  - Wrap it in one `<garmin-chart>` custom element that takes the theme from host CSS variables and resizes with a `ResizeObserver`.
  - UI SDK handles the controls around the charts: Tabs or Segmented control for range, Tooltip or Popover for points, Select for the metric.
  - The route map stays a plain SVG track.
- **Map:** an SVG route track with no tile host, so the default CSP holds.
- **Agent-ready:** UI SDK's agent tools/WebMCP layer (`createAgent`) is optional. In Claude, the MCP Apps bridge handles the agent side.
- **Bridge:** `App` from `@modelcontextprotocol/ext-apps` covers `tools/call`, `ui/update-model-context`, `ui/message` and host context.
- **Build**
  - Vite with `vite-plugin-singlefile` produces one HTML file per app.
  - The Worker serves them from ASSETS as `ui://garmin/{trends,activity,sleep}` with `text/html;profile=mcp-app`.
  - Each app stays under about 300 KB gzipped.
- **Testing:** follow the skill's testing guide (keyboard, focus, ARIA, plus an agent test), and add a Playwright screenshot of each bundle in a local MCP Apps host such as MCPJam.
- **Caveat:** UI SDK is in beta and its APIs may change. Pin exact versions, and verify it builds and renders inside Claude's sandboxed iframe in M0.

## 6. Conventions

- **Names:** `garmin_<domain>_<action>`, 64 characters or fewer.
- **Annotations:** every tool sets `title`, `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true` and `openWorldHint: true`.
- **Output format**
  - `response_format`: `concise` (default) or `detailed`.
  - `max_points` defaults to 200.
  - Each tool has a zod `outputSchema` and returns `structuredContent`, plus the same JSON as text.
- **Dates**
  - Inputs are `YYYY-MM-DD` or the presets `today`, `yesterday`, `last_7_days` and `last_30_days`, in the profile's timezone.
  - Outputs are ISO 8601 with an offset, plus a local `date`.
  - When a range is clamped, the response says so.
- **Lists:** `limit` (default 20, max 100), with an opaque `cursor` and `next_cursor`.
- **Units:** metric, with the unit in the field name (`weight_kg`; Garmin sends grams). Imperial only if the profile's `measurementSystem` asks for it, and the raw values are kept.
- **Errors:** `isError` with a code and a fix: `KEY_INVALID`, `KEY_EXPIRED`, `RATE_LIMITED`, `BACKEND_UNAVAILABLE`, `RANGE_TOO_LARGE` or `NOT_FOUND`.
- **Untrusted text:** activity names and notes go in `user_text`, labelled as data and capped at 500 characters.
- **Logging:** `cid`, `tool`, `endpointKey`, `status`, `latency_ms` and `cache_hit`. **Never** bodies, tokens or health values.

## 7. Testing & CI

- **Unit:** vitest with `@cloudflare/vitest-pool-workers` and `fetchMock` fixtures. Covers normalizers, chunking, caching, health states, the never-retry-429 rule, crypto, TOTP, authorize and FIT parsing.
- **Contract:** redacted fixtures recorded locally, validated with zod and re-recorded monthly.
- **Apps:** keyboard, focus and ARIA tests following the ui-sdk skill's testing guide, plus a Playwright screenshot of each bundle in MCPJam.
- **Smoke:** `npx @modelcontextprotocol/inspector --cli <url>/mcp --transport http`. `tools/list` must be deterministic and fully annotated.
- **CI:** typecheck, lint, unit tests, the apps build and `wrangler deploy --dry-run`. `cloudflare/wrangler-action` deploys a preview environment per PR, and production on tags.

## 8. Milestones

| M | Deliverables | Exit criteria |
|---|---|---|
| **M0 Spike** | A throwaway Worker that exchanges the key and calls 3 GETs and a FIT download+parse, measuring CPU ms. A Vite + UI SDK + uPlot single-file bundle with one chart, rendered in Claude as a `ui://` resource. | Personal API works from Cloudflare. Free plan is enough (or Paid is chosen). FIT field completeness is known. UI SDK bundle renders and works with the keyboard inside Claude. Results go in `docs/spike.md`. |
| **M1 Skeleton + auth** | OAuthProvider, `/authorize` (password, TOTP, consent, rate limit), CIMD + DCR, the vault, `/admin` key upload, cron, `garmin_connection_status`, CI + preview | Connects from claude.ai, Desktop and Claude Code. Inspector passes. |
| **M2 Data tools** | `GarminClient`, normalizers, cache, all 19 data tools, FIT-derived streams | Every Personal API endpoint is covered and has fixtures. The expiry warning works. |
| **M3 Composites, resources, prompts** | The 4 composites, `garmin://` resources, 6 prompts | The weekly review and recovery check prompts work end to end in Claude. |
| **M4 MCP Apps** | Apps workspace, `<garmin-chart>` uPlot wrapper, and A2 trends dashboard, A1 activity viewer and A3 sleep hypnogram | All three render in claude.ai and Desktop. The tools still work without the UI. |
| **M5 Hardening** | Abuse tests, a key-rotation runbook, alerts on `key_invalid`, the README and setup guide, a fixture re-record job | A fresh deploy from the README takes under 30 min. A grep test finds no health data in logs. |

## 9. Risks

| Risk | Mitigation |
|---|---|
| Personal API key expires without warning | Store the expiry, warn at 14 days, use 1-year keys |
| The API is new and may change | Contract tests and a monthly re-record |
| Personal API rate limits are unpublished | Sequential calls, aggressive caching, never retry 429 |
| FIT files have proprietary fields stripped | Check in M0. Document which fields are missing. Activity viewer falls back to summary data. |
| Garmin's Oct 2026 terms may restrict AI use (unconfirmed) | Read the key's terms when creating it |
| UI SDK is in beta; APIs may change | Pin exact versions. Prove it in M0. Apps are isolated in M4. |
| SDK v2 or ext-apps immaturity on Workers | Pin versions. Apps are isolated in M4. |
| Free-plan CPU limits on FIT parsing | Measure in M0. Downsample. Paid plan ($5) if needed. |
| Prompt injection via free text | `user_text` labelling. All tools are read-only. |
| Credential theft | Password + TOTP, AES-GCM vault, hashed OAuth tokens, rate limits, no token passthrough |

## 10. Decisions

**Decided (2026-12-11)**
- Personal API only.
- MCP Apps: A2 trends, A1 activity viewer and A3 sleep.
- UI built with Vercel's UI SDK (ui-sdk.dev) Web Components.
- Charts: uPlot.

**Open (defaults in bold)**
1. Workers plan: **start Free, decide at M0**.
2. Login factor: **password + TOTP**, passkeys later.
3. Domain: **custom domain `garmin-mcp.<your-domain>` from M1**.
4. Key lifetime: **1 year**.
5. Units: **follow the profile's `measurementSystem`**.
