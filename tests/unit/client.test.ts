import { describe, expect, it, vi } from "vitest";
import { GarminClient, GarminError, parseTokenResponse } from "../../src/garmin/client.ts";
import type { ResponseOf } from "../../src/garmin/endpoints.ts";

const jwt = (expSec: number) => `h.${btoa(JSON.stringify({ exp: expSec }))}.s`;

function mockFetch(routes: Record<string, () => Response>) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const key = url.pathname + url.search;
    const hit = Object.entries(routes).find(([p]) => key.startsWith(p));
    if (!hit) return new Response("no route " + key, { status: 500 });
    return hit[1]();
  });
}

const tokenRoute = {
  "/personalapitoken-service": () => Response.json({ access_token: jwt(Math.floor(Date.now() / 1000) + 86_400) }),
};

describe("parseTokenResponse", () => {
  it("reads expiry from the JWT", () => {
    const t = parseTokenResponse({ access_token: jwt(2_000_000_000) });
    expect(t.expiresAt).toBe(2_000_000_000_000);
  });
  it("accepts a bare token string", () => {
    expect(parseTokenResponse(jwt(2_000_000_000)).accessToken).toContain(".");
  });
});

describe("GarminClient", () => {
  it("exchanges once and returns typed, normalised data", async () => {
    const fetch = mockFetch({
      ...tokenRoute,
      "/hrv-service/hrv/daily/2026-12-01/2026-12-07": () =>
        Response.json({ userProfilePk: 1, hrvSummaries: [{ calendarDate: "2026-12-01", lastNightAvg: 48, status: "BALANCED" }] }),
      "/activitylist-service/activities/search/activities?limit=2": () =>
        Response.json([{ activityId: 9, activityName: "Run", activityType: { typeKey: "running" }, distance: 5000 }]),
    });
    const c = new GarminClient({ apiKey: "k", fetch, strict: true });
    const hrv: ResponseOf<"hrv.range"> = await c.get("hrv.range", { fromDate: "2026-12-01", toDate: "2026-12-07" });
    expect(hrv?.hrvSummaries?.[0]?.lastNightAvg).toBe(48);
    const acts = await c.get("activities.search", { limit: 2 });
    expect(acts[0]?.activityType?.typeKey).toBe("running");
    expect(fetch.mock.calls.filter(([u]) => String(u).includes("personalapitoken")).length).toBe(1);
  });

  it("rejects ranges over the endpoint limit before calling Garmin", async () => {
    const fetch = mockFetch(tokenRoute);
    const c = new GarminClient({ apiKey: "k", fetch });
    await expect(c.get("stats.steps", { startDate: "2026-01-01", endDate: "2026-03-01" })).rejects.toMatchObject({ code: "BAD_PARAMS" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never retries a 429 and reports retry-after", async () => {
    const fetch = mockFetch({ ...tokenRoute, "/userprofile-service": () => new Response("", { status: 429, headers: { "retry-after": "120" } }) });
    const c = new GarminClient({ apiKey: "k", fetch });
    const err = await c.get("profile.settings", {}).catch((e) => e);
    expect(err).toBeInstanceOf(GarminError);
    expect(err.code).toBe("RATE_LIMITED");
    expect(err.details.retryAfterSec).toBe(120);
    expect(fetch.mock.calls.filter(([u]) => String(u).includes("userprofile")).length).toBe(1);
  });

  it("re-exchanges once on 401", async () => {
    let calls = 0;
    const fetch = mockFetch({
      ...tokenRoute,
      "/biometric-service": () => (++calls === 1 ? new Response("", { status: 401 }) : Response.json([{ sport: "DEFAULT", zone1Floor: 100 }])),
    });
    const c = new GarminClient({ apiKey: "k", fetch, strict: true });
    const zones = await c.get("zones.heartRate", {});
    expect(zones[0]?.zone1Floor).toBe(100);
  });

  it("maps a rejected key to KEY_INVALID", async () => {
    const fetch = mockFetch({ "/personalapitoken-service": () => new Response("", { status: 401 }) });
    const c = new GarminClient({ apiKey: "bad", fetch });
    await expect(c.get("profile.settings", {})).rejects.toMatchObject({ code: "KEY_INVALID" });
  });

  it("returns the body and reports a schema mismatch when not strict", async () => {
    const onSchemaMismatch = vi.fn();
    const fetch = mockFetch({ ...tokenRoute, "/hrv-service/hrv/daily": () => Response.json({ hrvSummaries: "nope" }) });
    const c = new GarminClient({ apiKey: "k", fetch, onSchemaMismatch });
    const body = await c.get("hrv.range", { fromDate: "2026-12-01", toDate: "2026-12-02" });
    expect(body).toEqual({ hrvSummaries: "nope" });
    expect(onSchemaMismatch).toHaveBeenCalledWith("hrv.range", expect.any(Array));
  });

  it("exchanges the key with Accept */* (Garmin answers 406 to application/json)", async () => {
    const fetch = mockFetch({ ...tokenRoute, "/userprofile-service": () => Response.json({ displayName: "x" }) });
    await new GarminClient({ apiKey: "k", fetch }).get("profile.settings", {});
    const call = fetch.mock.calls.find(([u]) => String(u).includes("personalapitoken")) as unknown as [string, RequestInit];
    expect(call[1].headers).toMatchObject({ Authorization: "ApiKey k", Accept: "*/*" });
  });

  it("fills path params and repeats array query params", async () => {
    const fetch = mockFetch({ ...tokenRoute, "/metrics-service": () => Response.json([]) });
    await new GarminClient({ apiKey: "k", fetch, strict: true }).get("vo2max.daily", {
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      sport: ["RUNNING", "CYCLING"],
    });
    const url = String(fetch.mock.calls.at(-1)![0]);
    expect(url).toContain("/metrics-service/metrics/maxmet/daily/2026-12-01/2026-12-07?sport=RUNNING&sport=CYCLING");
  });

  it("returns null for days without data on nullable endpoints", async () => {
    const fetch = mockFetch({ ...tokenRoute, "/hrv-service": () => new Response(null, { status: 204 }) });
    const hrv = await new GarminClient({ apiKey: "k", fetch, strict: true }).get("hrv.daily", { calendarDate: "2026-12-01" });
    expect(hrv).toBeNull();
  });
});
