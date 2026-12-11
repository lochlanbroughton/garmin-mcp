import { describe, expect, it } from "vitest";
import { GarminService, ttlFor, vaultErrorCode } from "../../src/garmin/service.ts";
import { FakeVault, fakeFetch, fixture } from "../helpers/fakes.ts";

describe("GarminService", () => {
  it("caches responses and counts hits", async () => {
    const f = fakeFetch([[/userprofile\/settings/, () => fixture("profile.settings")]]);
    const s = new GarminService(new FakeVault(), { fetch: f });
    await s.get("profile.settings", {});
    await s.get("profile.settings", {});
    expect(f.calls).toHaveLength(1);
    expect(s.cacheHits).toBe(1);
  });

  it("never retries a 429 and reports it to the vault", async () => {
    const f = fakeFetch([[/userprofile\/settings/, () => new Response("", { status: 429, headers: { "retry-after": "120" } })]]);
    const v = new FakeVault();
    const s = new GarminService(v, { fetch: f });
    await expect(s.get("profile.settings", {})).rejects.toMatchObject({ code: "RATE_LIMITED", details: { retryAfterSec: 120 } });
    expect(f.calls).toHaveLength(1);
    expect(v.outcomes).toEqual([{ ok: false, code: "RATE_LIMITED", status: 429, retryAfterSec: 120 }]);
  });

  it("fails fast while the vault says rate limited", async () => {
    const f = fakeFetch([]);
    const v = new FakeVault();
    v.statusOverride = { rateLimitedUntil: Date.now() + 60_000 };
    await expect(new GarminService(v, { fetch: f }).get("profile.settings", {})).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(f.calls).toHaveLength(0);
  });

  it("retries a 5xx once", async () => {
    let n = 0;
    const f = fakeFetch([[/userprofile\/settings/, () => (n++ ? fixture("profile.settings") : new Response("", { status: 503 }))]]);
    await new GarminService(new FakeVault(), { fetch: f }).get("profile.settings", {});
    expect(f.calls).toHaveLength(2);
  });

  it("restores error codes that crossed the Durable Object boundary as message prefixes", async () => {
    const v = new FakeVault();
    v.bearer = async () => {
      throw new Error("KEY_INVALID: Garmin rejected the key");
    };
    await expect(new GarminService(v, { fetch: fakeFetch([]) }).get("profile.settings", {})).rejects.toMatchObject({ code: "KEY_INVALID" });
    expect(vaultErrorCode(new Error("nope"))).toBeNull();
  });

  it("picks TTLs per PLAN §2", () => {
    expect(ttlFor("profile.settings", {}, "2026-12-11")).toBe(86_400_000);
    expect(ttlFor("sleep.daily", { date: "2026-12-11" }, "2026-12-11")).toBe(300_000);
    expect(ttlFor("sleep.daily", { date: "2026-12-01" }, "2026-12-11")).toBe(7 * 86_400_000);
  });
});

describe("GarminService defaults", () => {
  it("uses global fetch when no fetch is given", async () => {
    const orig = globalThis.fetch;
    const f = fakeFetch([[/userprofile\/settings/, () => fixture("profile.settings")]]);
    globalThis.fetch = f;
    try {
      await new GarminService(new FakeVault(), { fetch: undefined, region: undefined }).get("profile.settings", {});
      expect(f.calls[0]!.origin).toBe("https://personal.connectapi.garmin.com");
    } finally {
      globalThis.fetch = orig;
    }
  });
});
