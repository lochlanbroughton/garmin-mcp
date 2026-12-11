/** /admin pages. Every dynamic value is escaped; the API key is never rendered. */
import { escapeHtml, page } from "../auth/consent.html.ts";
import type { VaultStatus } from "../vault/types.ts";

const fmt = (ms: number | null) => (ms === null ? "never" : new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC"));

const MESSAGES: Record<string, { cls: "ok" | "err" | "warn"; text: string }> = {
  key_saved: { cls: "ok", text: "New API key saved. The cached token was discarded." },
  key_wiped: { cls: "ok", text: "API key, token and cache deleted." },
  cache_cleared: { cls: "ok", text: "Cache cleared." },
  test_ok: { cls: "ok", text: "Key test passed: Garmin issued a token." },
  test_failed: { cls: "err", text: "Key test failed." },
  bad_key: { cls: "err", text: "That doesn't look like an API key (empty, too long, or contains spaces)." },
  bad_date: { cls: "err", text: "Enter the key's expiry date as YYYY-MM-DD, or leave it empty." },
  confirm_wipe: { cls: "err", text: "Tick the confirmation box to wipe the key." },
  csrf: { cls: "err", text: "The form expired. Try again." },
  logged_out: { cls: "ok", text: "Signed out." },
};

export function messageBanner(msg: string | null, code?: string | null): string {
  const m = msg ? MESSAGES[msg] : undefined;
  if (!m) return "";
  const suffix = code && /^[A-Z_]{1,40}$/.test(code) ? ` Error code: <code>${escapeHtml(code)}</code>.` : "";
  return `<div class="banner ${m.cls}" role="status">${escapeHtml(m.text)}${suffix}</div>`;
}

export function loginPage(opts: { csrf: string; error?: string; msg?: string | null }): string {
  return page(
    "Garmin MCP admin",
    `<div class="card"><h1>Garmin MCP admin</h1>
${messageBanner(opts.msg ?? null)}
${opts.error ? `<div class="banner err" role="alert">${escapeHtml(opts.error)}</div>` : ""}
<form method="post" action="/admin/login" autocomplete="off">
<input type="hidden" name="csrf" value="${escapeHtml(opts.csrf)}">
<label for="password">Owner password</label>
<input id="password" name="password" type="password" autocomplete="current-password" autofocus>
<label for="totp">Authenticator code</label>
<input id="totp" name="totp" type="text" inputmode="numeric" pattern="[0-9 ]{6,7}" maxlength="7" autocomplete="one-time-code">
<div class="row"><button class="primary" type="submit">Sign in</button></div>
</form></div>`,
  );
}

const STATE_TEXT: Record<VaultStatus["state"], string> = {
  unconfigured: "No API key uploaded",
  healthy: "Healthy",
  degraded: "Degraded (recent Garmin errors)",
  key_invalid: "Key rejected by Garmin",
  key_expired: "Key expired",
};

function hidden(csrf: string) {
  return `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">`;
}

export function dashboardPage(s: VaultStatus, opts: { csrf: string; msg?: string | null; code?: string | null; sessionExp: number }): string {
  const banners: string[] = [];
  if (s.state === "key_expired" || s.state === "key_invalid" || s.state === "unconfigured")
    banners.push(`<div class="banner err">${escapeHtml(STATE_TEXT[s.state])}. Create a Personal API key in Garmin Connect and upload it below.</div>`);
  else if (s.keyExpiringSoon)
    banners.push(`<div class="banner warn"><strong>The API key expires in ${escapeHtml(s.keyExpiresInDays)} day(s)</strong> (${escapeHtml(fmt(s.keyExpiresAt))}). Create a new one and upload it below.</div>`);
  if (s.rateLimitedUntil) banners.push(`<div class="banner warn">Rate limited by Garmin until ${escapeHtml(fmt(s.rateLimitedUntil))}.</div>`);

  return page(
    "Garmin MCP admin",
    `<div class="card"><h1>Garmin MCP admin</h1>
${messageBanner(opts.msg ?? null, opts.code)}
${banners.join("\n")}
<dl>
<dt>State</dt><dd><strong>${escapeHtml(STATE_TEXT[s.state])}</strong> <code>${escapeHtml(s.state)}</code></dd>
<dt>Key uploaded</dt><dd>${escapeHtml(fmt(s.keyUpdatedAt))}</dd>
<dt>Key expires</dt><dd>${s.keyExpiresAt === null ? "unknown" : `${escapeHtml(fmt(s.keyExpiresAt))} (${escapeHtml(s.keyExpiresInDays)} days)`}</dd>
<dt>Last success</dt><dd>${escapeHtml(fmt(s.lastSuccessAt))}</dd>
<dt>Last error</dt><dd>${escapeHtml(fmt(s.lastErrorAt))}${s.lastErrorCode ? ` <code>${escapeHtml(s.lastErrorCode)}</code>` : ""}</dd>
<dt>Rate limited until</dt><dd>${s.rateLimitedUntil ? escapeHtml(fmt(s.rateLimitedUntil)) : "not limited"}</dd>
<dt>Cache</dt><dd>${escapeHtml(s.cacheEntries)} entries${s.oldestCacheEntryAt ? `, oldest ${escapeHtml(fmt(s.oldestCacheEntryAt))}` : ""}</dd>
</dl>
<div class="row">
<form class="inline" method="post" action="/admin/key/test">${hidden(opts.csrf)}<button type="submit">Test key</button></form>
<form class="inline" method="post" action="/admin/cache/clear">${hidden(opts.csrf)}<button type="submit">Clear cache</button></form>
<form class="inline" method="post" action="/admin/logout">${hidden(opts.csrf)}<button type="submit">Sign out</button></form>
</div></div>

<div class="card"><h2>Upload a new Personal API key</h2>
<p class="muted">Generate it in Garmin Connect. It is encrypted (AES-256-GCM) before it is stored and is never shown again.</p>
<form method="post" action="/admin/key" autocomplete="off">${hidden(opts.csrf)}
<label for="apiKey">API key</label>
<input id="apiKey" name="apiKey" type="password" autocomplete="off" spellcheck="false" required>
<label for="expiresOn">Expiry date (from Garmin Connect)</label>
<input id="expiresOn" name="expiresOn" type="date">
<div class="row"><button class="primary" type="submit">Save key</button></div>
</form></div>

<div class="card"><h2>Wipe</h2>
<p class="muted">Deletes the stored key, the cached token and all cached Garmin data.</p>
<form method="post" action="/admin/key/wipe">${hidden(opts.csrf)}
<label><input type="checkbox" name="confirm" value="yes"> I understand the server will stop working until a new key is uploaded</label>
<div class="row"><button class="danger" type="submit">Wipe key and cache</button></div>
</form></div>
<p class="muted">Session ends ${escapeHtml(fmt(opts.sessionExp * 1000))}.</p>`,
    true,
  );
}
