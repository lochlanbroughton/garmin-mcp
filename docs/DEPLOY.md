# Deploying the Garmin MCP server

A single-user Worker on your own Cloudflare account. Allow about 20 minutes.

## 1. Prerequisites

- A Cloudflare account and `npx wrangler login`.
- **Workers Paid ($5/month) is recommended.** Parsing one activity's FIT file takes about 8–10 ms of CPU (measured on short activities), and the Free plan allows 10 ms per request. Everything except FIT-derived data (laps, zones, streams, files, compare) fits on Free. Parsed activities are cached for 30 days, so each file is parsed once.
- A Garmin Personal API key: Garmin Connect → Settings → Personal API → create a key (choose the longest lifetime, 1 year). Note its expiry date.
- An authenticator app for TOTP.

## 2. Create resources

The `OAUTH_KV` namespace needs no setup: `wrangler.jsonc` leaves out its id, so the first `wrangler deploy` creates it and later deploys reuse it. If a local deploy writes the new id back into `wrangler.jsonc`, you can discard that change.

```bash
npm ci
npm run build:apps                                # MCP Apps bundles → apps/dist (npm run deploy does this too)
```

If you serve from a custom domain, add a `routes` entry to `wrangler.jsonc` (for example `{ "pattern": "garmin-mcp.example.com", "custom_domain": true }`) and set the `PUBLIC_URL` var to that origin. Without `PUBLIC_URL` the OAuth metadata uses the request's origin.

## Alternative: deploy from GitHub (Workers Builds)

Cloudflare can build and deploy straight from this repository on every push to `main`. In the dashboard: Workers & Pages → Create → Import a repository → pick this repo, then set:

- Project name: `garmin-mcp` (must match `name` in `wrangler.jsonc`)
- Build command: `npm run build:apps`
- Deploy command: `npx wrangler deploy`

The first build creates the `OAUTH_KV` namespace; its id is only shown in the dashboard and never needs to be committed. Secrets are not part of the build: set them as in step 3, or in the dashboard under the Worker's Settings → Variables and Secrets.

## 3. Secrets

```bash
npm run setup:secrets -- --put
```

This asks for an owner password, then generates and uploads `OWNER_PASSWORD_HASH`, `OWNER_TOTP_SECRET`, `VAULT_ENC_KEY` and `COOKIE_SIGNING_KEY`. It prints an `otpauth://` URI: add it to your authenticator app. Use `--dev-vars` instead to write a local `.dev.vars` for `wrangler dev`.

## 4. Deploy

```bash
npx wrangler deploy
```

Then open `https://<your-worker>/admin`, sign in with password + TOTP, and paste the Garmin Personal API key with its expiry date. "Test key" checks it against Garmin. The key is stored AES-GCM encrypted in the `GarminVault` Durable Object; it is never shown again.

## 5. Connect clients

The MCP URL is `https://<your-worker>/mcp`.

- **claude.ai / Claude Desktop:** Settings → Connectors → Add custom connector → paste the URL. You'll be sent to `/authorize`: enter password + TOTP and approve.
- **Claude Code:** `claude mcp add --transport http garmin https://<your-worker>/mcp`, then `/mcp` to authenticate.
- **Inspector:** `npx @modelcontextprotocol/inspector` with transport Streamable HTTP.

## Operations

- **Health:** the `garmin_connection_status` tool and `/admin` show state (`healthy`, `degraded`, `key_invalid`, `key_expired`, `unconfigured`), key expiry, and any rate-limit backoff. `/healthz` is a public liveness check.
- **Key rotation:** create a new key in Garmin Connect, paste it in `/admin`. Tools warn 14 days before expiry.
- **Rate limits:** the server never retries a Garmin 429. It honours `Retry-After`, otherwise backs off 15 min doubling to 6 h. Cached data keeps working.
- **Cron** (`0 6 * * *`): key-expiry check, cache GC and OAuth token purge.
- **Logs:** only correlation id, tool, endpoint, status, latency and cache hit. Never bodies, tokens or health values.
- **Revoke all sessions:** delete the KV namespace contents or rotate `COOKIE_SIGNING_KEY` (admin sessions) — OAuth grants live in `OAUTH_KV`.

## Local development

```bash
npm run setup:secrets -- --dev-vars       # writes .dev.vars
echo "GARMIN_KEY=<your key>" >> .dev.vars # optional: seeds the vault in dev
npm run dev
npm test                                  # unit tests, no network
GARMIN_KEY=… npm run smoke:live           # ~25 live calls; don't repeat within 15 min
```
