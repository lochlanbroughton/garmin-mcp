import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GarminClient } from "../../src/garmin/client.ts";
import {
  applyOutcome,
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  GarminVault,
  initialHealth,
  lockoutRemaining,
  MAX_CACHE_VALUE_CHARS,
} from "../../src/vault/GarminVault.ts";
import { bytesToB64, randomBytes } from "../../src/vault/crypto.ts";
import type { Env } from "../../src/env.ts";
import { fakeDurableObjectState } from "../helpers/do-sqlite.ts";

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const jwt = (expMs: number) => `h.${btoa(JSON.stringify({ exp: Math.floor(expMs / 1000) }))}.s`;
const API_KEY = "test-personal-api-key-123";

type Responder = () => Response | Promise<Response>;

class TestVault extends GarminVault {
  exchanges = 0;
  responder: Responder = () => new Response(jwt(Date.now() + DAY));
  seenKeys: string[] = [];
  protected override garminClient(apiKey: string) {
    this.seenKeys.push(apiKey);
    return new GarminClient({
      apiKey,
      fetch: (async () => {
        this.exchanges++;
        return this.responder();
      }) as typeof fetch,
    });
  }
}

function makeEnv(over: Partial<Env> = {}): Env {
  return { VAULT_ENC_KEY: bytesToB64(randomBytes(32)), GARMIN_REGION: "com", ...over } as Env;
}

function makeVault(env = makeEnv(), ctx = fakeDurableObjectState()) {
  return { vault: new TestVault(ctx, env), ctx, env };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe("GarminVault: key storage", () => {
  it("is unconfigured until a key is set; the key is stored encrypted", async () => {
    const { vault, ctx } = makeVault();
    expect((await vault.status()).state).toBe("unconfigured");
    await expect(vault.bearer(false)).rejects.toThrow(/^KEY_INVALID:/);
    await vault.setKey(API_KEY, T0 + 365 * DAY);
    const s = await vault.status();
    expect(s.state).toBe("healthy");
    expect(s.keyUpdatedAt).toBe(T0);
    expect(s.keyExpiresInDays).toBe(365);
    expect(s.keyExpiringSoon).toBe(false);
    const row = ctx.db.prepare("SELECT * FROM credentials").get() as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(API_KEY);
    expect(row.key_version).toBe(1);
    expect(row.key_expires_at).toBe(T0 + 365 * DAY);
  });

  it("rejects malformed keys", async () => {
    const { vault } = makeVault();
    await expect(vault.setKey("", null)).rejects.toThrow();
    await expect(vault.setKey("has space", null)).rejects.toThrow();
    await expect(vault.setKey("x".repeat(9000), null)).rejects.toThrow();
  });

  it("flags expiry within 14 days and expired keys", async () => {
    const { vault } = makeVault();
    await vault.setKey(API_KEY, T0 + 10 * DAY + MIN);
    let s = await vault.status();
    expect(s.keyExpiringSoon).toBe(true);
    expect(s.keyExpiresInDays).toBe(10);
    vi.setSystemTime(T0 + 11 * DAY);
    s = await vault.status();
    expect(s.state).toBe("key_expired");
    expect(s.keyExpiringSoon).toBe(false);
    await expect(vault.bearer(false)).rejects.toThrow(/^KEY_EXPIRED:/);
    await vault.maintenance();
    expect((await vault.status()).state).toBe("key_expired");
    await vault.setKey(API_KEY, T0 + 400 * DAY);
    expect((await vault.status()).state).toBe("healthy");
  });

  it("seeds from GARMIN_KEY when nothing was uploaded, with unknown expiry", async () => {
    const { vault } = makeVault(makeEnv({ GARMIN_KEY: API_KEY }));
    const s = await vault.status();
    expect(s.state).toBe("healthy");
    expect(s.keyExpiresAt).toBeNull();
    await vault.bearer(false);
    expect(vault.seenKeys).toEqual([API_KEY]);
  });

  it("wipe deletes key, token and cache", async () => {
    const { vault, ctx } = makeVault();
    await vault.setKey(API_KEY, null);
    await vault.bearer(false);
    await vault.cachePut("k", { a: 1 }, MIN);
    await vault.wipe();
    expect((await vault.status()).state).toBe("unconfigured");
    expect(await vault.cacheGet("k")).toBeNull();
    expect(ctx.db.prepare("SELECT COUNT(*) AS n FROM token").get()).toEqual({ n: 0 });
  });
});

describe("GarminVault: bearer", () => {
  it("exchanges once, persists the token encrypted, and reuses it until exp - 10 min", async () => {
    const { vault, ctx, env } = makeVault();
    await vault.setKey(API_KEY, null);
    const exp = T0 + 60 * MIN;
    vault.responder = () => new Response(jwt(exp));
    const t1 = await vault.bearer(false);
    expect(t1.expiresAt).toBe(exp);
    expect(await vault.bearer(false)).toEqual(t1);
    expect(vault.exchanges).toBe(1);
    const row = ctx.db.prepare("SELECT * FROM token").get() as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(t1.accessToken);

    // A fresh instance (DO restart) reads the persisted token.
    const again = new TestVault(ctx, env);
    expect(await again.bearer(false)).toEqual(t1);
    expect(again.exchanges).toBe(0);

    vi.setSystemTime(exp - 9 * MIN);
    vault.responder = () => new Response(jwt(T0 + DAY));
    const t2 = await vault.bearer(false);
    expect(t2.accessToken).not.toBe(t1.accessToken);
    expect(vault.exchanges).toBe(2);
  });

  it("single-flights concurrent exchanges and honours force", async () => {
    const { vault } = makeVault();
    await vault.setKey(API_KEY, null);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vault.responder = async () => {
      await gate;
      return new Response(jwt(T0 + DAY));
    };
    const p = Promise.all([vault.bearer(false), vault.bearer(false), vault.bearer(true)]);
    release();
    const [a, b, c] = await p;
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(vault.exchanges).toBe(1);
    await vault.bearer(true);
    expect(vault.exchanges).toBe(2);
  });

  it("marks key_invalid on 401 and stops exchanging until forced or a new key", async () => {
    const { vault } = makeVault();
    await vault.setKey(API_KEY, null);
    vault.responder = () => new Response("no", { status: 401 });
    await expect(vault.bearer(false)).rejects.toThrow(/^KEY_INVALID:/);
    let s = await vault.status();
    expect(s.state).toBe("key_invalid");
    expect(s.lastErrorCode).toBe("KEY_INVALID");
    await expect(vault.bearer(false)).rejects.toThrow(/^KEY_INVALID:/);
    expect(vault.exchanges).toBe(1);
    vault.responder = () => new Response(jwt(T0 + DAY));
    await vault.bearer(true);
    expect((await vault.status()).state).toBe("healthy");
    // setKey also resets
    vault.responder = () => new Response("no", { status: 403 });
    await expect(vault.bearer(true)).rejects.toThrow(/^KEY_INVALID/);
    await vault.setKey(API_KEY + "2", null);
    s = await vault.status();
    expect(s.state).toBe("healthy");
    expect(s.lastErrorCode).toBeNull();
  });

  it("records a 429 from the exchange and refuses until it passes", async () => {
    const { vault } = makeVault();
    await vault.setKey(API_KEY, null);
    vault.responder = () => new Response("slow down", { status: 429, headers: { "Retry-After": "120" } });
    await expect(vault.bearer(false)).rejects.toThrow(/^RATE_LIMITED:/);
    expect((await vault.status()).rateLimitedUntil).toBe(T0 + 120_000);
    await expect(vault.bearer(false)).rejects.toThrow(/^RATE_LIMITED:/);
    expect(vault.exchanges).toBe(1);
    vi.setSystemTime(T0 + 121_000);
    vault.responder = () => new Response(jwt(T0 + DAY));
    await vault.bearer(false);
    expect((await vault.status()).rateLimitedUntil).toBeNull();
  });
});

describe("GarminVault: health via report()", () => {
  it("degrades after 3 backend failures in 10 minutes and recovers on success", async () => {
    const { vault } = makeVault();
    await vault.setKey(API_KEY, null);
    await vault.report({ ok: false, code: "BACKEND_UNAVAILABLE", status: 502 });
    await vault.report({ ok: false, code: "BACKEND_UNAVAILABLE", status: 502 });
    expect((await vault.status()).state).toBe("healthy");
    await vault.report({ ok: false, code: "BACKEND_UNAVAILABLE", status: 503 });
    let s = await vault.status();
    expect(s.state).toBe("degraded");
    expect(s.lastErrorAt).toBe(T0);
    expect(s.lastErrorCode).toBe("BACKEND_UNAVAILABLE");
    await vault.report({ ok: true });
    s = await vault.status();
    expect(s.state).toBe("healthy");
    expect(s.lastSuccessAt).toBe(T0);
  });

  it("does not degrade when failures are spread over more than 10 minutes", () => {
    let h = initialHealth();
    h = applyOutcome(h, { ok: false, code: "BACKEND_UNAVAILABLE" }, T0);
    h = applyOutcome(h, { ok: false, code: "BACKEND_UNAVAILABLE" }, T0 + 6 * MIN);
    h = applyOutcome(h, { ok: false, code: "BACKEND_UNAVAILABLE" }, T0 + 11 * MIN);
    expect(h.state).toBe("healthy");
  });

  it("honours retryAfterSec, otherwise backs off 15 min doubling to 6 h, reset on success", () => {
    let h = applyOutcome(initialHealth(), { ok: false, code: "RATE_LIMITED", retryAfterSec: 60 }, T0);
    expect(h.rate_limited_until).toBe(T0 + 60_000);
    h = initialHealth();
    const waits: number[] = [];
    let now = T0;
    for (let i = 0; i < 7; i++) {
      h = applyOutcome(h, { ok: false, code: "RATE_LIMITED" }, now);
      waits.push(h.rate_limited_until! - now);
      now = h.rate_limited_until!;
    }
    expect(waits).toEqual([BACKOFF_START_MS, 30 * MIN, 60 * MIN, 120 * MIN, 240 * MIN, BACKOFF_MAX_MS, BACKOFF_MAX_MS]);
    h = applyOutcome(h, { ok: true }, now + 1);
    expect(h.backoff_ms).toBe(0);
    expect(h.rate_limited_until).toBeNull();
    h = applyOutcome(h, { ok: false, code: "RATE_LIMITED" }, now + 2);
    expect(h.rate_limited_until! - (now + 2)).toBe(BACKOFF_START_MS);
  });

  it("KEY_INVALID sets key_invalid; ok clears it; NOT_FOUND changes nothing", async () => {
    const { vault } = makeVault();
    await vault.setKey(API_KEY, null);
    await vault.report({ ok: false, code: "KEY_INVALID", status: 401 });
    expect((await vault.status()).state).toBe("key_invalid");
    const before = await vault.status();
    await vault.report({ ok: false, code: "NOT_FOUND", status: 404 });
    expect(await vault.status()).toEqual(before);
    await vault.report({ ok: true });
    expect((await vault.status()).state).toBe("healthy");
  });

  it("status exposes rateLimitedUntil only while in the future", async () => {
    const { vault } = makeVault();
    await vault.setKey(API_KEY, null);
    await vault.report({ ok: false, code: "RATE_LIMITED", retryAfterSec: 30 });
    expect((await vault.status()).rateLimitedUntil).toBe(T0 + 30_000);
    vi.setSystemTime(T0 + 31_000);
    expect((await vault.status()).rateLimitedUntil).toBeNull();
  });
});

describe("GarminVault: cache", () => {
  it("stores JSON with a TTL, counts entries, clears", async () => {
    const { vault } = makeVault();
    await vault.cachePut("a", { x: [1, 2] }, 5 * MIN);
    await vault.cachePut("b", "str", 10 * MIN);
    expect(await vault.cacheGet("a")).toEqual({ value: { x: [1, 2] }, storedAt: T0 });
    expect(await vault.cacheGet("missing")).toBeNull();
    let s = await vault.status();
    expect(s.cacheEntries).toBe(2);
    expect(s.oldestCacheEntryAt).toBe(T0);
    vi.setSystemTime(T0 + 6 * MIN);
    expect(await vault.cacheGet("a")).toBeNull();
    expect((await vault.status()).cacheEntries).toBe(1);
    await vault.maintenance();
    expect(await vault.cacheClear()).toBe(1);
    s = await vault.status();
    expect(s.cacheEntries).toBe(0);
  });

  it("skips oversized values and non-positive TTLs", async () => {
    const { vault } = makeVault();
    await vault.cachePut("big", "x".repeat(MAX_CACHE_VALUE_CHARS + 1), MIN);
    await vault.cachePut("zero", 1, 0);
    expect(await vault.cacheGet("big")).toBeNull();
    expect(await vault.cacheGet("zero")).toBeNull();
  });

  it("maintenance deletes expired rows", async () => {
    const { vault, ctx } = makeVault();
    await vault.cachePut("a", 1, MIN);
    await vault.cachePut("b", 2, 60 * MIN);
    vi.setSystemTime(T0 + 2 * MIN);
    await vault.maintenance();
    expect(ctx.db.prepare("SELECT key FROM cache").all().map((r) => (r as { key: string }).key)).toEqual(["b"]);
  });
});

describe("GarminVault: auth helpers", () => {
  it("locks a bucket after the limit and unlocks when failures age out", async () => {
    const { vault } = makeVault();
    for (let i = 0; i < 4; i++) expect(await vault.lockoutFail("ip:1", 5, 10 * MIN)).toBe(0);
    expect(await vault.lockoutCheck("ip:1", 5, 10 * MIN)).toBe(0);
    expect(await vault.lockoutFail("ip:1", 5, 10 * MIN)).toBe(10 * MIN);
    expect(await vault.lockoutCheck("ip:2", 5, 10 * MIN)).toBe(0);
    vi.setSystemTime(T0 + 10 * MIN);
    expect(await vault.lockoutCheck("ip:1", 5, 10 * MIN)).toBe(0);
    await vault.lockoutClear("ip:1");
  });

  it("lockoutRemaining uses the oldest failure that keeps the count at the limit", () => {
    expect(lockoutRemaining([T0 - 9 * MIN, T0 - 5 * MIN, T0], 2, 10 * MIN, T0)).toBe(5 * MIN);
    expect(lockoutRemaining([T0 - 11 * MIN, T0], 2, 10 * MIN, T0)).toBe(0);
  });

  it("accepts each TOTP step once and never an older one", async () => {
    const { vault } = makeVault();
    expect(await vault.consumeTotpStep(100)).toBe(true);
    expect(await vault.consumeTotpStep(100)).toBe(false);
    expect(await vault.consumeTotpStep(99)).toBe(false);
    expect(await vault.consumeTotpStep(101)).toBe(true);
    expect(await vault.consumeTotpStep(0)).toBe(false);
  });
});
