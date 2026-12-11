import { describe, expect, it, vi } from "vitest";
import { fakeFetch, fixture, testDeps } from "../helpers/fakes.ts";
import { rpc } from "../helpers/mcp.ts";

const { readActivityFile } = vi.hoisted(() => ({
  readActivityFile: vi.fn(async (_g: unknown, id: number, format: string) =>
    format === "fit" ? { mimeType: "application/vnd.ant.fit", blob: "AAEC" } : { mimeType: format === "gpx" ? "application/gpx+xml" : "application/json", text: `${format}:${id}` },
  ),
}));
vi.mock("../../src/garmin/fit.ts", async (orig) => ({ ...(await orig<object>()), readActivityFile }));

describe("resources", () => {
  it("lists the static resources and the activity templates", async () => {
    const deps = testDeps(fakeFetch([]));
    const { resources } = await rpc(deps, "resources/list");
    const uris = resources.map((r: any) => r.uri);
    expect(uris).toEqual(expect.arrayContaining(["garmin://profile/context", "garmin://reference/activity-types"]));
    const { resourceTemplates } = await rpc(deps, "resources/templates/list");
    expect(resourceTemplates.map((t: any) => t.uriTemplate)).toEqual(
      expect.arrayContaining(["garmin://activity/{id}/file.{format}", "garmin://activity/{id}/streams.json"]),
    );
  });

  it("profile/context combines settings and HR zones", async () => {
    const f = fakeFetch([
      [/userprofile\/settings$/, () => ({ timeZone: "Europe/London", measurementSystem: "metric", preferredLocale: "en" })],
      [/heartRateZones\/v2$/, () => [{ sport: "DEFAULT", trainingMethod: "HR_MAX", maxHeartRateUsed: 190, zone1Floor: 95, zone2Floor: 114, zone3Floor: 133, zone4Floor: 152, zone5Floor: 171 }]],
    ]);
    const r = await rpc(testDeps(f), "resources/read", { uri: "garmin://profile/context" });
    const c = r.contents[0];
    expect(c.mimeType).toBe("application/json");
    const v = JSON.parse(c.text);
    expect(v).toMatchObject({ units: "metric", timezone: "Europe/London", max_hr_bpm: 190 });
    expect(v.hr_zones[0].zones[0]).toEqual({ zone: 1, low_bpm: 95, high_bpm: 114 });
    expect(v.hr_zones[0].zones[4]).toEqual({ zone: 5, low_bpm: 171, high_bpm: 190 });
  });

  it("profile/context tolerates the fixture shapes", async () => {
    const f = fakeFetch([
      [/userprofile\/settings$/, () => fixture("profile.settings")],
      [/heartRateZones\/v2$/, () => fixture("zones.heartRate")],
    ]);
    const r = await rpc(testDeps(f), "resources/read", { uri: "garmin://profile/context" });
    expect(JSON.parse(r.contents[0].text).hr_zones.length).toBeGreaterThan(0);
  });

  it("activity-types groups children under parents", async () => {
    const f = fakeFetch([[/activityTypes\/simple$/, () => [{ key: "running" }, { key: "trail_running", parent: "running" }, { key: "cycling" }]]]);
    const r = await rpc(testDeps(f), "resources/read", { uri: "garmin://reference/activity-types" });
    expect(JSON.parse(r.contents[0].text)).toEqual({ parents: { running: ["trail_running"], cycling: [] } });
  });

  it("activity file and streams templates delegate to readActivityFile", async () => {
    const deps = testDeps(fakeFetch([]));
    const fit = await rpc(deps, "resources/read", { uri: "garmin://activity/123/file.fit" });
    expect(fit.contents[0]).toEqual({ uri: "garmin://activity/123/file.fit", mimeType: "application/vnd.ant.fit", blob: "AAEC" });
    const gpx = await rpc(deps, "resources/read", { uri: "garmin://activity/123/file.gpx" });
    expect(gpx.contents[0].text).toBe("gpx:123");
    const st = await rpc(deps, "resources/read", { uri: "garmin://activity/77/streams.json" });
    expect(st.contents[0].text).toBe("streams:77");
    expect(readActivityFile).toHaveBeenLastCalledWith(expect.anything(), 77, "streams");
  });

  it("rejects bad formats and ids", async () => {
    const deps = testDeps(fakeFetch([]));
    await expect(rpc(deps, "resources/read", { uri: "garmin://activity/123/file.tcx" })).rejects.toThrow(/Unsupported format/);
    await expect(rpc(deps, "resources/read", { uri: "garmin://activity/abc/streams.json" })).rejects.toThrow(/Invalid activity id/);
  });

  it("maps Garmin errors to MCP errors", async () => {
    await expect(rpc(testDeps(fakeFetch([])), "resources/read", { uri: "garmin://reference/activity-types" })).rejects.toThrow(/-32602/);
    const f = fakeFetch([[/activityTypes\/simple$/, () => new Response("", { status: 429, headers: { "retry-after": "30" } })]]);
    await expect(rpc(testDeps(f), "resources/read", { uri: "garmin://reference/activity-types" })).rejects.toThrow(/RATE_LIMITED/);
  });
});
