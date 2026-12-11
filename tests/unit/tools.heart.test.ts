import { describe, expect, it } from "vitest";
import { fakeFetch, fixture, testDeps, type Route } from "../helpers/fakes.ts";
import { callTool, rpc } from "../helpers/mcp.ts";
import { gmtToIso, gmtToMs, lttb, seriesPoints, type Point } from "../../src/garmin/normalize/heart.ts";

const profile: [RegExp, Route] = [/userprofile\/settings$/, () => ({ timeZone: "Europe/Berlin" })];
const garminCalls = (f: { calls: URL[] }, re: RegExp) => f.calls.filter((u) => re.test(u.pathname));
const errorOf = (res: any) => JSON.parse(res.content[0].text).error;
const T0 = Date.UTC(2026, 2, 1, 0, 0, 0);

describe("normalize/heart helpers", () => {
  it("lttb keeps endpoints, size and the peak", () => {
    const data: Point[] = Array.from({ length: 1000 }, (_, i) => [T0 + i * 120_000, 60 + (i === 500 ? 120 : i % 7)]);
    const out = lttb(data, 100);
    expect(out).toHaveLength(100);
    expect(out[0]).toEqual(data[0]);
    expect(out.at(-1)).toEqual(data.at(-1));
    expect(out.some((p) => p[1] === 180)).toBe(true);
    expect(lttb(data.slice(0, 5), 100)).toHaveLength(5);
  });

  it("seriesPoints uses descriptors, falls back to columns 0/1, drops nulls", () => {
    expect(seriesPoints([[5, 2, T0], [null, 2, T0 + 1]], [{ index: 2, key: "timestamp" }, { index: 0, key: "heartrate" }], "heartrate")).toEqual([[T0, 5]]);
    expect(seriesPoints([[T0 + 1, 7], [T0, 6]], [{ index: 9, key: "x" }], "heartrate")).toEqual([[T0, 6], [T0 + 1, 7]]);
  });

  it("reads Garmin GMT strings as UTC", () => {
    expect(gmtToMs("2026-03-01T06:30:00.0")).toBe(Date.UTC(2026, 2, 1, 6, 30));
    expect(gmtToIso("2026-03-01T06:30:00.0", "Europe/Berlin")).toBe("2026-03-01T07:30:00+01:00");
    expect(gmtToMs(null)).toBeNull();
  });
});

describe("heart tools: tools/list", () => {
  it("lists all four with annotations", async () => {
    const { tools } = await rpc(testDeps(fakeFetch([])), "tools/list");
    for (const name of ["garmin_heart_rate_get", "garmin_hrv_get", "garmin_body_battery_get", "garmin_spo2_get"]) {
      const t = tools.find((x: { name: string }) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    }
  });
});

describe("garmin_heart_rate_get", () => {
  it("fixture validates and requests the date", async () => {
    const fetch = fakeFetch([profile, [/dailyHeartRate$/, () => fixture("heartRate.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_heart_rate_get", { date: "2026-01-02" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ date: "2026-01-02", resting_hr_bpm: 1, resting_hr_7d_avg_bpm: 1 });
    expect(garminCalls(fetch, /dailyHeartRate/)[0]!.searchParams.get("date")).toBe("2026-01-02");
  });

  it("downsamples the intraday series to max_points", async () => {
    const values = Array.from({ length: 720 }, (_, i) => [T0 + i * 120_000, i % 50 === 0 ? null : 60 + (i % 30)]);
    const body = {
      calendarDate: "2026-03-01",
      restingHeartRate: 50,
      startTimestampGMT: "2026-02-28T23:00:00.0",
      heartRateValueDescriptors: [{ index: 0, key: "timestamp" }, { index: 1, key: "heartrate" }],
      heartRateValues: values,
    };
    const fetch = fakeFetch([profile, [/dailyHeartRate$/, () => body]]);
    const res = await callTool(testDeps(fetch), "garmin_heart_rate_get", { date: "2026-03-01", max_points: 50 });
    const sc = res.structuredContent;
    expect(sc.points_total).toBe(720 - 15);
    expect(sc.points_returned).toBe(50);
    expect(sc.series).toHaveLength(50);
    expect(sc.series[0]).toEqual([T0 + 120_000, 61]);
    expect(sc.start).toBe("2026-03-01T00:00:00+01:00");
  });

  it("rejects max_points out of range", async () => {
    const res = await callTool(testDeps(fakeFetch([profile])), "garmin_heart_rate_get", { max_points: 5 });
    expect(res.isError).toBe(true);
  });

  it("404 → NOT_FOUND, 429 → RATE_LIMITED once", async () => {
    expect(errorOf(await callTool(testDeps(fakeFetch([profile])), "garmin_heart_rate_get", {})).code).toBe("NOT_FOUND");
    const fetch = fakeFetch([profile, [/dailyHeartRate/, () => new Response("", { status: 429, headers: { "retry-after": "45" } })]]);
    const res = await callTool(testDeps(fetch), "garmin_heart_rate_get", {});
    expect(errorOf(res)).toMatchObject({ code: "RATE_LIMITED", retry_after_sec: 45 });
    expect(garminCalls(fetch, /dailyHeartRate/)).toHaveLength(1);
  });
});

describe("garmin_hrv_get", () => {
  it("single night from fixture, with readings", async () => {
    const fetch = fakeFetch([profile, [/hrv-service\/hrv\/2026-01-02$/, () => fixture("hrv.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_hrv_get", { date: "2026-01-02", include_readings: true });
    expect(res.isError).toBeFalsy();
    const n = res.structuredContent.night;
    expect(res.structuredContent.view).toBe("night");
    expect(n).toMatchObject({ date: "2026-01-02", last_night_avg_ms: 1, weekly_avg_ms: 1, status: "x", readings_count: 2 });
    expect(n.baseline).toEqual({ low_upper_ms: 1, balanced_low_ms: 1, balanced_upper_ms: 1, marker_value: 0.5 });
    expect(n.readings).toHaveLength(2);
  });

  it("no data (204) returns a note, not an error", async () => {
    const fetch = fakeFetch([profile, [/hrv-service\/hrv\//, () => new Response(null, { status: 204 })]]);
    const res = await callTool(testDeps(fetch), "garmin_hrv_get", { date: "2026-01-02", response_format: "detailed" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.night).toBeNull();
    expect(res.structuredContent.notes[0]).toMatch(/No HRV/);
  });

  it("range chunks by 31 days and clamps at 90", async () => {
    const fetch = fakeFetch([profile, [/hrv-service\/hrv\/daily\//, () => fixture("hrv.range")]]);
    const res = await callTool(testDeps(fetch), "garmin_hrv_get", { start_date: "2026-01-01", end_date: "2026-06-30" });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.view).toBe("range");
    expect(sc.start_date).toBe("2026-04-02");
    expect(sc.notes.join(" ")).toMatch(/90/);
    expect(garminCalls(fetch, /hrv\/daily/).map((u) => u.pathname)).toEqual([
      "/hrv-service/hrv/daily/2026-04-02/2026-05-02",
      "/hrv-service/hrv/daily/2026-05-03/2026-06-02",
      "/hrv-service/hrv/daily/2026-06-03/2026-06-30",
    ]);
    expect(sc.days[0]).toMatchObject({ date: "2026-01-02", last_night_avg_ms: 1 });
  });

  it("rejects date + range", async () => {
    const res = await callTool(testDeps(fakeFetch([profile])), "garmin_hrv_get", { date: "today", range: "last_7_days" });
    expect(errorOf(res).code).toBe("BAD_PARAMS");
  });
});

describe("garmin_body_battery_get", () => {
  it("fixture, default last_7_days, no series in concise", async () => {
    const fetch = fakeFetch([profile, [/bodyBattery\/reports\/daily$/, () => fixture("bodyBattery.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_body_battery_get", {});
    expect(res.isError).toBeFalsy();
    const d = res.structuredContent.days[0];
    expect(d).toMatchObject({ date: "2026-01-02", charged: 1, drained: 1 });
    expect(d.events).toHaveLength(2);
    expect(d.series).toBeUndefined();
    const call = garminCalls(fetch, /bodyBattery/)[0]!;
    expect(call.searchParams.get("chunks")).toBeNull();
    expect(call.searchParams.get("startDate")).toBeTruthy();
  });

  it("computes high/low from the series, passes chunks and returns the series", async () => {
    const body = [
      {
        date: "2026-03-01",
        charged: 40,
        drained: 55,
        bodyBatteryValueDescriptorDTOList: [
          { bodyBatteryValueDescriptorIndex: 0, bodyBatteryValueDescriptorKey: "timestamp" },
          { bodyBatteryValueDescriptorIndex: 1, bodyBatteryValueDescriptorKey: "bodyBatteryLevel" },
        ],
        bodyBatteryValuesArray: [[T0, 30], [T0 + 3600_000, 85], [T0 + 7200_000, 20]],
        bodyBatteryActivityEvent: [{ eventType: "ACTIVITY", eventStartTimeGmt: "2026-03-01T10:00:00.0", durationInMilliseconds: 3600_000, bodyBatteryImpact: -12, activityName: "Morning\u0007 run" }],
      },
    ];
    const fetch = fakeFetch([profile, [/bodyBattery\/reports\/daily$/, () => body]]);
    const res = await callTool(testDeps(fetch), "garmin_body_battery_get", { start_date: "2026-03-01", end_date: "2026-03-01", chunks: 24 });
    const d = res.structuredContent.days[0];
    expect(d).toMatchObject({ high: 85, low: 20, latest: 20, charged: 40 });
    expect(d.series).toEqual([[T0, 30], [T0 + 3600_000, 85], [T0 + 7200_000, 20]]);
    expect(d.events[0]).toEqual({ type: "ACTIVITY", start: "2026-03-01T11:00:00+01:00", duration_s: 3600, impact: -12, name: "Morning run" });
    expect(garminCalls(fetch, /bodyBattery/)[0]!.searchParams.get("chunks")).toBe("24");
  });

  it("chunks ranges over 31 days", async () => {
    const fetch = fakeFetch([profile, [/bodyBattery\/reports\/daily$/, () => []]]);
    await callTool(testDeps(fetch), "garmin_body_battery_get", { range: "last_90_days" });
    expect(garminCalls(fetch, /bodyBattery/)).toHaveLength(3);
  });

  it("429 → RATE_LIMITED", async () => {
    const fetch = fakeFetch([profile, [/bodyBattery/, () => new Response("", { status: 429 })]]);
    const res = await callTool(testDeps(fetch), "garmin_body_battery_get", {});
    expect(errorOf(res).code).toBe("RATE_LIMITED");
    expect(garminCalls(fetch, /bodyBattery/)).toHaveLength(1);
  });
});

describe("garmin_spo2_get", () => {
  it("concise from fixture", async () => {
    const fetch = fakeFetch([profile, [/spo2acclimation\/2026-01-02$/, () => fixture("spo2.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_spo2_get", { date: "2026-01-02" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ date: "2026-01-02", avg_pct: 1, lowest_pct: 1, sleep_avg_pct: 1, hourly_points: 2 });
    expect(res.structuredContent.hourly).toBeUndefined();
    expect(res.structuredContent.raw).toBeUndefined();
  });

  it("detailed adds series and raw", async () => {
    const fetch = fakeFetch([profile, [/spo2acclimation\//, () => fixture("spo2.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_spo2_get", { date: "2026-01-02", response_format: "detailed" });
    expect(res.isError).toBeFalsy();
    expect(Array.isArray(res.structuredContent.hourly)).toBe(true);
    expect(res.structuredContent.raw).toBeDefined();
  });

  it("404 → NOT_FOUND", async () => {
    const res = await callTool(testDeps(fakeFetch([profile])), "garmin_spo2_get", { date: "2026-01-02" });
    expect(errorOf(res).code).toBe("NOT_FOUND");
  });
});
