import { describe, expect, it } from "vitest";
import { FakeVault, fakeFetch, fixture, testDeps } from "../helpers/fakes.ts";
import { callTool, rpc } from "../helpers/mcp.ts";
import { statusPayload } from "../../src/tools/status.ts";

const DAY = 86_400_000;

describe("status tools: tools/list", () => {
  it("lists the three tools with read-only annotations and output schemas", async () => {
    const { tools } = await rpc(testDeps(fakeFetch([])), "tools/list");
    for (const name of ["garmin_connection_status", "garmin_profile_get", "garmin_activity_types_get"]) {
      const t = tools.find((x: { name: string }) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      expect(t.outputSchema).toBeDefined();
      expect(t.description.length).toBeGreaterThan(80);
    }
  });
});

describe("garmin_connection_status", () => {
  it("works when unconfigured and makes no Garmin call", async () => {
    const vault = new FakeVault();
    vault.statusOverride = { state: "unconfigured" };
    const fetch = fakeFetch([]);
    const res = await callTool(testDeps(fetch, vault), "garmin_connection_status");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ state: "unconfigured", healthy: false, key: { configured: false } });
    expect(res.structuredContent.next_step).toMatch(/\/admin/);
    expect(fetch.calls).toHaveLength(0);
  });

  it("reports healthy with key expiry and cache", async () => {
    const vault = new FakeVault();
    const exp = Date.now() + 200 * DAY;
    vault.statusOverride = { keyExpiresAt: exp, keyExpiresInDays: 200, lastSuccessAt: Date.now() - 1000 };
    const res = await callTool(testDeps(fakeFetch([]), vault), "garmin_connection_status");
    const s = res.structuredContent;
    expect(s).toMatchObject({ state: "healthy", healthy: true, key: { expires_in_days: 200, expiring_soon: false } });
    expect(s.key.expires_at).toBe(new Date(exp).toISOString());
    expect(s.next_step).toBeUndefined();
    expect(s.summary).toMatch(/200 day/);
    expect(s.cache.entries).toBe(0);
  });

  it("explains rate limiting and expiring keys", () => {
    const now = 1_800_000_000_000;
    const base = {
      state: "healthy" as const,
      keyExpiresAt: now + 5 * DAY,
      keyUpdatedAt: null,
      keyExpiresInDays: 5,
      keyExpiringSoon: true,
      lastSuccessAt: null,
      lastErrorAt: now - 1000,
      lastErrorCode: "RATE_LIMITED",
      rateLimitedUntil: now + 120_000,
      cacheEntries: 3,
      oldestCacheEntryAt: now - DAY,
    };
    const p = statusPayload(base, now);
    expect(p.healthy).toBe(false);
    expect(p.retry_after_sec).toBe(120);
    expect(p.next_step).toMatch(/120 s/);
    const p2 = statusPayload({ ...base, rateLimitedUntil: null }, now);
    expect(p2.healthy).toBe(true);
    expect(p2.next_step).toMatch(/before the current one expires/);
    expect(statusPayload({ ...base, state: "key_expired" }, now).next_step).toMatch(/expired/);
  });
});

describe("garmin_profile_get", () => {
  it("returns curated settings from the fixture", async () => {
    const fetch = fakeFetch([[/userprofile\/settings$/, () => fixture("profile.settings")]]);
    const res = await callTool(testDeps(fetch), "garmin_profile_get");
    expect(res.isError).toBeFalsy();
    const p = res.structuredContent.profile;
    expect(p).toMatchObject({ display_name: "x", time_zone: "x", measurement_system: "x", first_day_of_week: "x" });
    expect(p.hydration_containers).toHaveLength(2);
    expect(res.structuredContent.raw).toBeUndefined();
    expect(fetch.calls[0]!.pathname).toBe("/userprofile-service/userprofile/settings");
  });

  it("detailed adds raw", async () => {
    const fetch = fakeFetch([[/userprofile\/settings$/, () => fixture("profile.settings")]]);
    const res = await callTool(testDeps(fetch), "garmin_profile_get", { response_format: "detailed" });
    expect(res.structuredContent.raw).toMatchObject({ displayName: "x" });
  });

  it("maps 429 to RATE_LIMITED without retrying", async () => {
    const fetch = fakeFetch([[/userprofile/, () => new Response("", { status: 429, headers: { "retry-after": "60" } })]]);
    const res = await callTool(testDeps(fetch), "garmin_profile_get");
    expect(res.isError).toBe(true);
    const err = JSON.parse(res.content[0].text).error;
    expect(err).toMatchObject({ code: "RATE_LIMITED", retry_after_sec: 60 });
    expect(fetch.calls).toHaveLength(1);
  });
});

describe("garmin_activity_types_get", () => {
  const list = [{ key: "running" }, { key: "trail_running", parent: "running" }, { key: "cycling" }, { key: "road_biking", parent: "cycling" }, { key: null }];

  it("returns compact keys from the fixture", async () => {
    const fetch = fakeFetch([[/activityTypes\/simple$/, () => fixture("activityTypes.list")]]);
    const res = await callTool(testDeps(fetch), "garmin_activity_types_get");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.types[0]).toEqual({ type_key: "x", parent_type_key: null });
    expect(fetch.calls[0]!.pathname).toBe("/activity-service/activity/activityTypes/simple");
  });

  it("filters by parent", async () => {
    const fetch = fakeFetch([[/activityTypes\/simple$/, () => list]]);
    const res = await callTool(testDeps(fetch), "garmin_activity_types_get", { parent: "running" });
    expect(res.structuredContent.types).toEqual([
      { type_key: "running", parent_type_key: null },
      { type_key: "trail_running", parent_type_key: "running" },
    ]);
    const none = await callTool(testDeps(fetch), "garmin_activity_types_get", { parent: "nope" });
    expect(none.structuredContent.count).toBe(0);
    expect(none.structuredContent.notes?.[0]).toMatch(/No activity types/);
  });

  it("maps 404 to NOT_FOUND", async () => {
    const res = await callTool(testDeps(fakeFetch([])), "garmin_activity_types_get");
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).error.code).toBe("NOT_FOUND");
  });
});
