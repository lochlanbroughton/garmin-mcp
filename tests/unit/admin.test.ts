import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { errorCode, handleAdmin, parseExpiry } from "../../src/admin/routes.ts";
import { hashPassword } from "../../src/auth/password.ts";
import { generateTotpSecret, totp } from "../../src/auth/totp.ts";
import type { Env } from "../../src/env.ts";
import { GarminClient } from "../../src/garmin/client.ts";
import { GarminVault } from "../../src/vault/GarminVault.ts";
import { bytesToB64, randomBytes } from "../../src/vault/crypto.ts";
import { fakeDurableObjectState } from "../helpers/do-sqlite.ts";

const ORIGIN = "https://garmin.example.com";
const PASSWORD = "admin password 123";
const TOTP_SECRET = generateTotpSecret();
const API_KEY = "secret-garmin-key-abcdef";
let PASSWORD_HASH: string;
beforeAll(async () => {
  PASSWORD_HASH = await hashPassword(PASSWORD);
});
afterEach(() => vi.useRealTimers());

class TestVault extends GarminVault {
  status401 = false;
  protected override garminClient(apiKey: string) {
    return new GarminClient({
      apiKey,
      fetch: (async () =>
        this.status401 ? new Response("no", { status: 401 }) : new Response(`h.${btoa(JSON.stringify({ exp: Date.now() / 1000 + 86400 }))}.s`)) as typeof fetch,
    });
  }
}

function setup() {
  const env = {
    OWNER_PASSWORD_HASH: PASSWORD_HASH,
    OWNER_TOTP_SECRET: TOTP_SECRET,
    COOKIE_SIGNING_KEY: bytesToB64(randomBytes(32)),
    VAULT_ENC_KEY: bytesToB64(randomBytes(32)),
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
  } as unknown as Env;
  const vault = new TestVault(fakeDurableObjectState(), env);
  const jar = new Map<string, string>();
  const absorb = (res: Response) => {
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const [k, v] = kv!.split("=");
      if (attrs.some((a) => a.trim() === "Max-Age=0")) jar.delete(k!);
      else jar.set(k!, v ?? "");
    }
    return res;
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  let csrf = "";
  const get = async (path = "/admin") => {
    const res = absorb(await handleAdmin(new Request(ORIGIN + path, { headers: { Cookie: cookie() } }), env, vault));
    const html = await res.text();
    csrf = /name="csrf" value="([^"]*)"/.exec(html)?.[1] ?? csrf;
    return { res, html };
  };
  const post = async (path: string, body: Record<string, string> = {}, headers: Record<string, string> = {}) =>
    absorb(
      await handleAdmin(
        new Request(ORIGIN + path, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie(), Origin: ORIGIN, "CF-Connecting-IP": "9.9.9.9", ...headers },
          body: new URLSearchParams({ csrf, ...body }),
        }),
        env,
        vault,
      ),
    );
  const login = async () => {
    await get();
    const r = await post("/admin/login", { password: PASSWORD, totp: await totp(TOTP_SECRET) });
    expect(r.status).toBe(303);
    return r;
  };
  return { env, vault, jar, get, post, login };
}

describe("/admin", () => {
  it("shows the login form until signed in; session cookie is __Host-, HttpOnly, Secure, Strict, 15 min", async () => {
    const s = setup();
    const { res, html } = await s.get();
    expect(html).toContain('action="/admin/login"');
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    // "no-referrer" makes browsers send `Origin: null` on the form POST, which fails the CSRF check.
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(html).toContain('<meta name="referrer" content="same-origin">');
    const r = await s.login();
    const c = r.headers.getSetCookie().find((x) => x.startsWith("__Host-admin="))!;
    expect(c).toMatch(/Max-Age=900/);
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/Secure/);
    expect(c).toMatch(/SameSite=Strict/);
    expect(c).toMatch(/Path=\//);
    const dash = await s.get();
    expect(dash.html).toContain("No API key uploaded");
  });

  it("rejects wrong credentials and locks out after 5 failures", async () => {
    const s = setup();
    await s.get();
    for (let i = 0; i < 5; i++) expect((await s.post("/admin/login", { password: "nope", totp: "123456" })).status).toBe(401);
    const r = await s.post("/admin/login", { password: PASSWORD, totp: await totp(TOTP_SECRET) });
    expect(r.status).toBe(429);
    expect(s.jar.has("__Host-admin")).toBe(false);
  });

  it("requires a session for actions", async () => {
    const s = setup();
    await s.get();
    const r = await s.post("/admin/key", { apiKey: API_KEY, expiresOn: "" });
    expect(r.status).toBe(303);
    expect(r.headers.get("Location")).toBe("/admin");
    expect((await s.vault.status()).state).toBe("unconfigured");
  });

  it("uploads a key with expiry and never echoes it back", async () => {
    const s = setup();
    await s.login();
    await s.get();
    const r = await s.post("/admin/key", { apiKey: API_KEY, expiresOn: "2027-01-01" });
    expect(r.headers.get("Location")).toBe("/admin?msg=key_saved");
    const st = await s.vault.status();
    expect(st.state).toBe("healthy");
    expect(st.keyExpiresAt).toBe(Date.parse("2027-01-01T23:59:59Z"));
    const { html } = await s.get("/admin?msg=key_saved");
    expect(html).not.toContain(API_KEY);
    expect(html).toContain("New API key saved");
    expect(html).toMatch(/\(\d+ days\)/);
  });

  it("validates key and date input", async () => {
    const s = setup();
    await s.login();
    await s.get();
    expect((await s.post("/admin/key", { apiKey: "has space", expiresOn: "" })).headers.get("Location")).toBe("/admin?msg=bad_key");
    expect((await s.post("/admin/key", { apiKey: API_KEY, expiresOn: "01/02/2027" })).headers.get("Location")).toBe("/admin?msg=bad_date");
  });

  it("tests the key and reports only an error code", async () => {
    const s = setup();
    await s.login();
    await s.get();
    await s.post("/admin/key", { apiKey: API_KEY, expiresOn: "" });
    expect((await s.post("/admin/key/test")).headers.get("Location")).toBe("/admin?msg=test_ok");
    s.vault.status401 = true;
    expect((await s.post("/admin/key/test")).headers.get("Location")).toBe("/admin?msg=test_failed&code=KEY_INVALID");
    const { html } = await s.get("/admin?msg=test_failed&code=KEY_INVALID");
    expect(html).toContain("<code>KEY_INVALID</code>");
    const evil = await s.get("/admin?msg=test_failed&code=%3Cscript%3E");
    expect(evil.html).not.toContain("<script>");
  });

  it("clears the cache and wipes the key (with confirmation)", async () => {
    const s = setup();
    await s.login();
    await s.get();
    await s.post("/admin/key", { apiKey: API_KEY, expiresOn: "" });
    await s.vault.cachePut("k", 1, 60_000);
    expect((await s.post("/admin/cache/clear")).headers.get("Location")).toBe("/admin?msg=cache_cleared");
    expect(await s.vault.cacheGet("k")).toBeNull();
    expect((await s.post("/admin/key/wipe")).headers.get("Location")).toBe("/admin?msg=confirm_wipe");
    expect((await s.vault.status()).state).toBe("healthy");
    expect((await s.post("/admin/key/wipe", { confirm: "yes" })).headers.get("Location")).toBe("/admin?msg=key_wiped");
    expect((await s.vault.status()).state).toBe("unconfigured");
  });

  it("rejects POSTs without a valid CSRF token or from another origin", async () => {
    const s = setup();
    await s.login();
    await s.get();
    expect((await s.post("/admin/cache/clear", { csrf: "forged" })).headers.get("Location")).toBe("/admin?msg=csrf");
    expect((await s.post("/admin/cache/clear", {}, { Origin: "https://evil.example" })).headers.get("Location")).toBe("/admin?msg=csrf");
  });

  it("logs out and expires sessions after 15 minutes", async () => {
    const s = setup();
    await s.login();
    expect((await s.get()).html).toContain("Upload a new Personal API key");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect((await s.get()).html).toContain('action="/admin/login"');
    vi.useRealTimers();
    const s2 = setup();
    await s2.login();
    await s2.get();
    await s2.post("/admin/logout");
    expect(s2.jar.has("__Host-admin")).toBe(false);
    expect((await s2.get()).html).toContain('action="/admin/login"');
  });

  it("a forged or tampered session cookie is ignored", async () => {
    const s = setup();
    await s.login();
    s.jar.set("__Host-admin", s.jar.get("__Host-admin")!.replace(/.$/, (c) => (c === "A" ? "B" : "A")));
    expect((await s.get()).html).toContain('action="/admin/login"');
  });

  it("helpers", () => {
    expect(parseExpiry("")).toBeNull();
    expect(parseExpiry("2027-02-30")).toBeTypeOf("number"); // Date.parse rolls over; the browser date input prevents this
    expect(parseExpiry("nope")).toBeUndefined();
    expect(errorCode(new Error("KEY_EXPIRED: gone"))).toBe("KEY_EXPIRED");
    expect(errorCode(new Error("boom"))).toBe("UNKNOWN");
  });
});
