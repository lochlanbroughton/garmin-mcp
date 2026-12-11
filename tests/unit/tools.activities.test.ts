import { describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { FakeVault, fakeFetch, fixture, testDeps, type Route } from "../helpers/fakes.ts";
import { callTool, rpc } from "../helpers/mcp.ts";
import { ActivityResult, StreamsResult } from "../../src/apps/contract.ts";
import { decodeCursor, encodeCursor, readActivityFile } from "../../src/tools/activities.ts";
import { localIso, normalizeWorkouts } from "../../src/garmin/normalize/activity.ts";
import { GarminService } from "../../src/garmin/service.ts";
import { buildSyntheticFit, SYNTH, zipFit } from "../fixtures/fit/synthetic.ts";

const ZIP = zipFit(buildSyntheticFit());
const zipResponse = () => new Response(new Uint8Array(ZIP), { status: 200, headers: { "content-type": "application/zip" } });
const profile: [RegExp, Route] = [/userprofile\/settings$/, () => ({ timeZone: "Europe/Berlin" })];
const download: [RegExp, Route] = [/^\/download-service\/files\/activity\/\d+$/, () => zipResponse()];
const errorOf = (res: any) => JSON.parse(res.content[0].text).error;
const calls = (f: { calls: URL[] }, re: RegExp) => f.calls.filter((u) => re.test(u.pathname));

/** An activity.get body with real-looking numbers (inline, not a recorded fixture). */
const activityBody = (id: number, over: Record<string, unknown> = {}) => ({
  activityId: id,
  activityName: "Morning Run",
  activityTypeDTO: { typeKey: "running" },
  summaryDTO: {
    startTimeLocal: "2026-01-02T08:00:00.0",
    startTimeGMT: "2026-01-02T07:00:00.0",
    distance: 3600,
    duration: 1200,
    movingDuration: 1190,
    averageSpeed: 3,
    averageHR: 150,
    maxHR: 175,
    elevationGain: 24,
    calories: 300,
    trainingEffect: 3.1,
    functionalThresholdPower: 300,
    ...over,
  },
});
const activityRoute = (over: Record<string, unknown> = {}): [RegExp, Route] => [
  /^\/activity-service\/activity\/\d+$/,
  (u) => activityBody(Number(u.pathname.split("/").at(-1)), over),
];
const zones: [RegExp, Route] = [
  /heartRateZones\/v2$/,
  () => [
    { sport: "DEFAULT", zone1Floor: 100, zone2Floor: 130, zone3Floor: 140, zone4Floor: 160, zone5Floor: 170, maxHeartRateUsed: 190 },
    { sport: "CYCLING", zone1Floor: 90, zone2Floor: 120, zone3Floor: 135, zone4Floor: 150, zone5Floor: 165, maxHeartRateUsed: 185 },
  ],
];

const NAMES = [
  "garmin_activities_search",
  "garmin_activity_get",
  "garmin_activity_streams_get",
  "garmin_ui_streams_page",
  "garmin_activity_file_get",
  "garmin_activities_compare",
];

describe("activities: tools/list", () => {
  it("lists every tool with annotations and app metadata", async () => {
    const { tools } = await rpc(testDeps(fakeFetch([])), "tools/list");
    for (const name of NAMES) {
      const t = tools.find((x: { name: string }) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
      expect(t.outputSchema).toBeDefined();
    }
    const get = tools.find((x: { name: string }) => x.name === "garmin_activity_get");
    expect(get._meta.ui.resourceUri).toBe("ui://garmin/activity");
    const page = tools.find((x: { name: string }) => x.name === "garmin_ui_streams_page");
    expect(page._meta.ui).toMatchObject({ resourceUri: "ui://garmin/activity", visibility: ["app"] });
  });
});

describe("helpers", () => {
  it("cursor round-trips and rejects junk", () => {
    expect(decodeCursor(encodeCursor(40))).toBe(40);
    expect(decodeCursor(undefined)).toBe(0);
    expect(() => decodeCursor("!!!")).toThrow();
  });
  it("localIso derives the offset from local vs GMT", () => {
    expect(localIso("2026-01-02 08:00:00", "2026-01-02 07:00:00")).toMatchObject({ iso: "2026-01-02T08:00:00+01:00", date: "2026-01-02" });
    expect(localIso("2026-07-01T05:30:00.0", "2026-07-01T09:30:00.0")!.iso).toBe("2026-07-01T05:30:00-04:00");
    expect(localIso(null, null)).toBeNull();
  });
  it("decodes workout targets", () => {
    const [w] = normalizeWorkouts([
      { workoutName: "Intervals", sport: "RUNNING", steps: [{ stepIndex: 0, targetType: "HEART_RATE", targetValueLow: 250, targetValueHigh: 85, durationType: "TIME", durationValue: 300 }] },
    ]);
    expect(w!.steps[0]!.target_low).toEqual({ value: 150, unit: "bpm" });
    expect(w!.steps[0]!.target_high).toEqual({ value: 85, unit: "pct_max_hr" });
  });
});

describe("garmin_activities_search", () => {
  it("returns concise rows from the fixture and a next_cursor on a full page", async () => {
    const fetch = fakeFetch([profile, [/activities\/search\/activities$/, () => fixture("activities.search")]]);
    const res = await callTool(testDeps(fetch), "garmin_activities_search", { limit: 2 });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.count).toBe(2);
    expect(sc.activities[0]).toMatchObject({ id: 1, name: "x", type_key: "x", start_local: "2026-01-02T03:04:05+00:00" });
    expect(sc.activities[0].raw).toBeUndefined();
    expect(decodeCursor(sc.next_cursor)).toBe(2);
    const q = calls(fetch, /search\/activities/)[0]!.searchParams;
    expect(q.get("start")).toBe("0");
    expect(q.get("limit")).toBe("2");
    expect(q.get("startDate")).toBeNull();
  });

  it("maps filters to Garmin params and pages with the cursor", async () => {
    const fetch = fakeFetch([profile, [/activities\/search\/activities$/, () => [{ activityId: 5, activityName: "Tempo", activityType: { typeKey: "running" } }]]]);
    const res = await callTool(testDeps(fetch), "garmin_activities_search", {
      start_date: "2026-01-01",
      end_date: "2026-01-31",
      activity_type: "running",
      name_contains: "tempo",
      min_distance_km: 5.5,
      min_duration_min: 30,
      limit: 10,
      cursor: encodeCursor(20),
      response_format: "detailed",
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ start_date: "2026-01-01", end_date: "2026-01-31", count: 1, next_cursor: null });
    expect(res.structuredContent.activities[0].raw).toBeDefined();
    const q = calls(fetch, /search\/activities/)[0]!.searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      start: "20",
      limit: "10",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      activityType: "running",
      search: "tempo",
      minDistance: "5500",
      minDuration: "1800",
    });
  });

  it("rejects a bad cursor", async () => {
    const res = await callTool(testDeps(fakeFetch([profile])), "garmin_activities_search", { cursor: "nope" });
    expect(res.isError).toBe(true);
    expect(errorOf(res).code).toBe("BAD_PARAMS");
  });

  it("429 -> RATE_LIMITED with retry_after_sec, no retry", async () => {
    const fetch = fakeFetch([[/search\/activities$/, () => new Response("slow down", { status: 429, headers: { "retry-after": "120" } })]]);
    const res = await callTool(testDeps(fetch), "garmin_activities_search", {});
    expect(res.isError).toBe(true);
    expect(errorOf(res).code).toBe("RATE_LIMITED");
    expect(errorOf(res).retry_after_sec).toBeGreaterThan(0);
    expect(calls(fetch, /search\/activities/)).toHaveLength(1);
  });
});

describe("garmin_activity_get", () => {
  it("summary only from the fixtures, no FIT download", async () => {
    for (const name of ["activity.get", "activity.get~1", "activity.get~2", "activity.get~3"]) {
      const fetch = fakeFetch([[/^\/activity-service\/activity\/\d+$/, () => fixture(name)]]);
      const res = await callTool(testDeps(fetch), "garmin_activity_get", { activity_id: 1 });
      expect(res.isError, name).toBeFalsy();
      expect(ActivityResult.safeParse(res.structuredContent).success).toBe(true);
      expect(res.structuredContent.activity).toMatchObject({ id: 1, name: "x" });
      expect(calls(fetch, /download-service/)).toHaveLength(0);
    }
  });

  it("laps, zones and workout from FIT; caches the parse", async () => {
    const vault = new FakeVault();
    const fetch = fakeFetch([activityRoute(), download, zones, [/\/workouts$/, () => fixture("activity.workouts")]]);
    const deps = testDeps(fetch, vault);
    const res = await callTool(deps, "garmin_activity_get", { activity_id: 42, include: ["laps", "hr_zones", "power_zones", "workout"] });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(ActivityResult.parse(sc)).toBeTruthy();
    expect(sc.activity).toMatchObject({ id: 42, name: "Morning Run", type_key: "running", start_local: "2026-01-02T08:00:00+01:00", duration_s: 1200, aerobic_te: 3.1 });
    expect(sc.laps).toHaveLength(2);
    expect(sc.laps[1]).toMatchObject({ index: 2, start_s: 600, duration_s: 600 });
    // running uses DEFAULT zones (no RUNNING entry): 300 s in z1 (120), 600 s in z3 (150), 300 s in z5 (175)
    expect(sc.hr_zones.map((z: any) => z.seconds)).toEqual([300, 0, 600, 0, 300]);
    expect(sc.hr_zones[4]).toMatchObject({ zone: 5, low: 170, high: 190 });
    // power 250-259 W vs FTP 300 -> 83-86 % -> zone 3 (75-90 %)
    expect(sc.power_zones).toHaveLength(7);
    expect(sc.power_zones.find((z: any) => z.zone === 3).seconds).toBe(1200);
    expect(sc.workout).toEqual([]);
    expect(calls(fetch, /^\/activity-service\/activity\/42\/workouts$/)).toHaveLength(1);
    expect(vault.cache.has("fit:42")).toBe(true);

    // Second call uses the cached parse: no new download.
    await callTool(deps, "garmin_activity_get", { activity_id: 42, include: ["laps"] });
    expect(calls(fetch, /download-service/)).toHaveLength(1);
  });

  it("degrades with a note when there is no FIT file", async () => {
    const fetch = fakeFetch([activityRoute()]);
    const res = await callTool(testDeps(fetch), "garmin_activity_get", { activity_id: 7, include: ["laps"] });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.laps).toBeUndefined();
    expect(res.structuredContent.notes[0]).toMatch(/No readable FIT/);
  });

  it("404 -> NOT_FOUND", async () => {
    const res = await callTool(testDeps(fakeFetch([])), "garmin_activity_get", { activity_id: 9 });
    expect(res.isError).toBe(true);
    expect(errorOf(res).code).toBe("NOT_FOUND");
  });
});

describe("garmin_activity_streams_get", () => {
  it("downsamples aligned columns and validates against the contract", async () => {
    const fetch = fakeFetch([download]);
    const res = await callTool(testDeps(fetch), "garmin_activity_streams_get", { activity_id: 42, streams: ["hr", "pace", "latlng"], max_points: 100 });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(StreamsResult.parse(sc)).toBeTruthy();
    expect(sc).toMatchObject({ activity_id: 42, downsampled: true, start_s: 0, end_s: SYNTH.seconds - 1, cadence_unit: "spm" });
    for (const k of ["t_s", "distance_m", "hr_bpm", "speed_mps", "lat", "lon"]) expect(sc[k], k).toHaveLength(100);
    expect(sc.power_w).toBeUndefined();
    expect(sc.available_streams).toEqual(expect.arrayContaining(["hr", "speed", "power", "cadence", "elevation", "temperature", "latlng"]));
    expect(calls(fetch, /download-service\/files\/activity\/42$/)).toHaveLength(1);
  });

  it("defaults to 500 points and every stream; notes missing ones", async () => {
    const zipNoPower = zipFit(buildSyntheticFit({ power: false }));
    const fetch = fakeFetch([[/download-service/, () => new Response(new Uint8Array(zipNoPower), { headers: { "content-type": "application/zip" } })]]);
    const res = await callTool(testDeps(fetch), "garmin_activity_streams_get", { activity_id: 1, streams: ["power", "hr"], x_axis: "distance" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.t_s).toHaveLength(500);
    expect(res.structuredContent.notes[0]).toMatch(/power/);
    const all = await callTool(testDeps(fetch), "garmin_activity_streams_get", { activity_id: 1 });
    expect(Object.keys(all.structuredContent)).toEqual(expect.arrayContaining(["hr_bpm", "speed_mps", "cadence", "elevation_m", "temperature_c", "lat", "lon"]));
  });

  it("missing FIT -> NOT_FOUND", async () => {
    const res = await callTool(testDeps(fakeFetch([])), "garmin_activity_streams_get", { activity_id: 3 });
    expect(errorOf(res).code).toBe("NOT_FOUND");
  });
});

describe("garmin_ui_streams_page", () => {
  it("returns the window at full resolution when it fits", async () => {
    const res = await callTool(testDeps(fakeFetch([download])), "garmin_ui_streams_page", { activity_id: 42, start_s: 100, end_s: 399 });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(StreamsResult.parse(sc)).toBeTruthy();
    expect(sc).toMatchObject({ downsampled: false, start_s: 100, end_s: 399 });
    expect(sc.t_s).toHaveLength(300);
    expect(sc.t_s[0]).toBe(100);
    expect(sc.power_w).toHaveLength(300);
  });
  it("downsamples a wide window to max_points", async () => {
    const res = await callTool(testDeps(fakeFetch([download])), "garmin_ui_streams_page", { activity_id: 42, start_s: 0, end_s: 5000, max_points: 50 });
    expect(res.structuredContent.t_s).toHaveLength(50);
    expect(res.structuredContent.downsampled).toBe(true);
  });
});

describe("garmin_activity_file_get + readActivityFile", () => {
  it("returns a garmin:// uri with size for each format", async () => {
    for (const format of ["fit", "gpx", "csv"] as const) {
      const res = await callTool(testDeps(fakeFetch([download])), "garmin_activity_file_get", { activity_id: 42, format });
      expect(res.isError, format).toBeFalsy();
      expect(res.structuredContent).toMatchObject({ activity_id: 42, format, uri: `garmin://activity/42/file.${format}` });
      expect(res.structuredContent.size_bytes).toBeGreaterThan(100);
    }
  });

  it("builds FIT, GPX, CSV and streams.json contents", async () => {
    const svc = new GarminService(new FakeVault(), { fetch: fakeFetch([download]) });
    const fit = await readActivityFile(svc, 42, "fit");
    expect(fit.mimeType).toBe("application/vnd.ant.fit");
    expect(Uint8Array.from(atob(fit.blob!), (c) => c.charCodeAt(0))).toEqual(unzipSync(ZIP)["1_ACTIVITY.fit"]);
    const gpx = await readActivityFile(svc, 42, "gpx");
    expect(gpx.text).toContain('<gpx version="1.1"');
    expect(gpx.text!.match(/<trkpt /g)).toHaveLength(SYNTH.seconds);
    expect(gpx.text).toContain("<gpxtpx:hr>120</gpxtpx:hr>");
    expect(gpx.text).toContain("<time>2026-01-02T07:00:00.000Z</time>");
    const csv = await readActivityFile(svc, 42, "csv");
    const lines = csv.text!.trim().split("\n");
    expect(lines[0]).toBe("timestamp,t_s,distance_m,hr_bpm,speed_mps,power_w,cadence,elevation_m,temperature_c,lat,lon");
    expect(lines).toHaveLength(SYNTH.seconds + 1);
    const json = JSON.parse((await readActivityFile(svc, 42, "json")).text!);
    expect(StreamsResult.parse(json).t_s).toHaveLength(SYNTH.seconds);
  });
});

describe("garmin_activities_compare", () => {
  it("summaries, per-km splits and matched-distance series", async () => {
    const fetch = fakeFetch([activityRoute(), download]);
    const res = await callTool(testDeps(fetch), "garmin_activities_compare", { activity_ids: [1, 2], max_points: 12 });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.activities).toHaveLength(2);
    expect(sc.activities[0].efficiency_m_per_beat).toBeCloseTo((3 * 60) / 150, 2);
    expect(sc.split_m).toBe(1000);
    expect(sc.splits[0].splits).toHaveLength(4);
    expect(sc.splits[0].splits[0].avg_speed_mps).toBeCloseTo(3, 2);
    expect(sc.matched.distance_m).toHaveLength(12);
    expect(sc.matched.activities[1].hr_bpm).toHaveLength(12);
    expect(calls(fetch, /download-service/)).toHaveLength(2);
  });

  it("widens splits for long activities and needs 2 distinct ids", async () => {
    const fast = zipFit(buildSyntheticFit({ speedMps: 40 })); // 48 km
    const fetch = fakeFetch([activityRoute(), [/download-service/, () => new Response(new Uint8Array(fast), { headers: { "content-type": "application/zip" } })]]);
    const res = await callTool(testDeps(fetch), "garmin_activities_compare", { activity_ids: [1, 2] });
    expect(res.structuredContent.split_m).toBe(2000);
    expect(res.structuredContent.splits[0].splits).toHaveLength(24);
    expect(res.structuredContent.notes.join(" ")).toMatch(/widened/);
    const dup = await callTool(testDeps(fetch), "garmin_activities_compare", { activity_ids: [1, 1] });
    expect(errorOf(dup).code).toBe("BAD_PARAMS");
  });
});
