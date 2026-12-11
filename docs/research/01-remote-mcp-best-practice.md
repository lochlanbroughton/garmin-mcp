# Remote MCP best practice (researched 2026-12-11)

## Spec and transport
- Latest spec: **2026-07-28** (prev 2025-11-25). Changelog: https://modelcontextprotocol.io/specification/2026-07-28/changelog
- Core is **stateless**: `initialize` handshake and `Mcp-Session-Id` removed (SEP-2567, SEP-2575). Each request carries protocol version, capabilities, clientInfo in `_meta`. Servers MUST implement `server/discover`. Cross-call state = your own handle passed as a tool arg.
- Streamable HTTP: single POST endpoint. GET stream and `resources/subscribe` replaced by `subscriptions/listen`. SSE resumability removed. New required headers `Mcp-Method`, `Mcp-Name` (SEP-2243). List results carry `ttlMs`, `cacheScope`. `tools/list` SHOULD be deterministic order.
- MRTR (`resultType:"input_required"`) replaces server-initiated elicitation/sampling/roots.
- Deprecated: Roots, Sampling, Logging, legacy HTTP+SSE (12-month offramp), DCR. Tasks moved to `io.modelcontextprotocol/tasks` extension.
- TS SDK v2: `@modelcontextprotocol/server` (+ adapters). `createMcpHandler(factory)` serves 2025-era and 2026 clients, fresh server per request. Docs: https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28
- Uncertain: which Claude surfaces negotiate 2026-07-28 yet (https://claude.com/blog/bringing-mcp-2026-07-28-to-claude). Run a dual-era stateless handler.

## Authorization
Spec: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
- Server = OAuth 2.1 resource server. MUST serve RFC 9728 PRM (`/.well-known/oauth-protected-resource`) and return `401` + `WWW-Authenticate: Bearer resource_metadata=…`.
- AS exposes RFC 8414 metadata. Client registration: CIMD (SHOULD), pre-registration, DCR (deprecated, still allowed). PKCE S256 mandatory. AS SHOULD emit `iss` (RFC 9207).
- Clients send `resource` (RFC 8707); server validates audience, never forwards tokens, 401 on invalid/expired, `403 insufficient_scope` for step-up.
- Claude specifics (https://claude.com/docs/connectors/building/authentication.md):
  - Supports `oauth_dcr`, `oauth_cimd`, `none`. Static header/API key is beta, limited orgs.
  - Callback `https://claude.ai/api/mcp/auth_callback`; Claude Code uses loopback `http://localhost/callback` / `127.0.0.1` any port.
  - CIMD used only if AS metadata has `client_id_metadata_document_supported:true` and `none` in `token_endpoint_auth_methods_supported`; else DCR.
  - Needs real 401 to start sign-in; uses first `authorization_servers` entry; `resource` must equal the entered URL.
  - Token endpoint: form-urlencoded, `invalid_grant` for dead refresh token, rotate refresh tokens. Adds `offline_access` if listed.
  - Timeouts 10 s discovery/registration/token, 30 s refresh. Egress IPs `160.79.104.0/21`. No `client_credentials`.

## Tool design
- Annotations: `title`, `readOnlyHint`, `destructiveHint` (default true), `idempotentHint`, `openWorldHint`. Claude requires `title` + read-only/destructive hints; read-only tools run without prompting (https://claude.com/docs/connectors/building/review-criteria.md).
- Names ≤64 chars, `[A-Za-z0-9_.-]`, namespaced (`garmin_activities_search`).
- Split reads from writes; no catch-all `api_request` tools.
- Descriptions: what + when, no behavioural instructions to the model, unambiguous params (`activity_id`).
- Consolidate around tasks not endpoints; prefer `search_*`; `response_format: concise|detailed` (https://anthropic.com/engineering/writing-tools-for-agents). No hard limit on tool count; ~10–20 well-scoped is a rule of thumb.
- Token efficiency: cursor/limit, date ranges, defaults, truncation hints. Claude Code caps output at 25k tokens. Downsample GPS/time series.
- `outputSchema` ⇒ MUST return `structuredContent`, SHOULD also return JSON text.
- Errors: `isError:true` with actionable message.
- Resources for large/attachable data and MCP Apps UIs; prompts as slash-command templates. Don't depend on elicitation.

## MCP Apps (SEP-1865)
Sources: https://modelcontextprotocol.io/extensions/apps/overview.md, https://github.com/modelcontextprotocol/ext-apps
- Extension `io.modelcontextprotocol/ui`, stable since 2026-01-26. Clients: Claude web/Desktop, ChatGPT, VS Code Copilot, M365 Copilot, Goose, Postman, MCPJam.
- Tool `_meta.ui.resourceUri: "ui://…"` → resource with mimeType `text/html;profile=mcp-app`. `_meta.ui.visibility: ["model","app"]`; `["app"]` = UI-only tool.
- postMessage JSON-RPC: UI can `tools/call`, `resources/read`, `ui/message`, `ui/update-model-context`, `ui/open-link`, `ui/request-display-mode`. Host sends tool-input(-partial), tool-result, tool-cancelled, host-context-changed, resource-teardown.
- Sandboxed double iframe; default CSP blocks external origins; `_meta.ui.csp` (`connectDomains`, `resourceDomains`, …).
- Library `@modelcontextprotocol/ext-apps` (`App` class); bundle single HTML (Vite singlefile).
- Tools must be useful without UI; separate data tools from render tools; feature-detect host capabilities.

## Security
https://modelcontextprotocol.io/specification/2026-07-28/basic/security_best_practices
- No token passthrough. Confused deputy: own consent screen, exact `redirect_uri`, single-use short-TTL `state`, `__Host-` cookies, `frame-ancestors 'none'`.
- Minimal scopes (read default, step up for writes).
- Prompt injection: Garmin free text (activity names, notes) returned as labelled data; writes marked destructive.
- Rate limit per user/token; back off on upstream limits; log correlation id/tool/latency, never tokens or health data.
- Validate `Origin` without being too strict.

## Testing
- MCP Inspector `npx @modelcontextprotocol/inspector` (UI or `--cli <url> --transport http`).
- claude.ai custom connector end-to-end (https://claude.com/docs/connectors/building/testing.md); `claude mcp add --transport http …` for Claude Code.
- MCPJam / Postman for MCP Apps outside Claude. Don't gate on `clientInfo.name`.
