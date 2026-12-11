# garmin-mcp

A personal, single-user remote MCP server for your Garmin Connect data, running on Cloudflare Workers. It uses only Garmin's official **Personal API** (read-only).

- 22 read-only tools: daily summary, wellness stats, heart rate, HRV, body battery, SpO2, sleep, weight, nutrition, VO2max / fitness age / HR zones, activity search, activity detail with FIT-derived laps, zones and streams, files (FIT/GPX/CSV), activity comparison, and the daily overview, training overview and trends composites.
- Resources (`garmin://profile/context`, activity files and streams), 6 prompts, and 3 MCP Apps (trends, activity viewer, sleep).
- OAuth 2.1 (`@cloudflare/workers-oauth-provider`) with a password + TOTP owner login; the Garmin key is AES-GCM encrypted in a SQLite Durable Object.

Docs: [deploy](docs/DEPLOY.md) · [plan](docs/PLAN.md) · [tools](docs/TOOLS.md)

```
src/index.ts            Worker entry (handlers + GarminVault only)
src/worker.ts           OAuthProvider wiring, /mcp handler, cron
src/server/             McpServer factory, defineTool conventions
src/tools/ resources/ prompts/ apps/
src/garmin/             typed client, service (cache, rate limits), FIT parsing, normalizers
src/vault/              GarminVault Durable Object, AES-GCM
src/auth/ src/admin/    /authorize (password + TOTP + consent), /admin
```
