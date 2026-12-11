import { describe, expect, it } from "vitest";
import { SleepNightResult } from "../../src/apps/contract.ts";
import { SleepOutput } from "../../src/tools/sleep.ts";
import { downsample } from "../../src/garmin/normalize/sleep.ts";
import { fakeFetch, fixture, testDeps } from "../helpers/fakes.ts";
import { callTool, rpc } from "../helpers/mcp.ts";

const TZ = "America/New_York";
const profile: [RegExp, () => unknown] = [/userprofile\/settings$/, () => ({ timeZone: TZ })];

// Night of 2026-12-09 -> 2026-12-10 (EST, UTC-5): 23:00 -> 07:00 local.
const START = Date.UTC(2026, 11, 10, 4, 0, 0);
const END = Date.UTC(2026, 11, 10, 12, 0, 0);
const MIN = 60_000;

const dailySleep = {
  id: 123,
  userProfilePK: 1,
  calendarDate: "2026-12-10",
  sleepTimeSeconds: 26_400,
  napTimeSeconds: 0,
  sleepWindowConfirmed: true,
  sleepWindowConfirmationType: "enhanced_confirmed_final",
  sleepStartTimestampGMT: START,
  sleepEndTimestampGMT: END,
  sleepStartTimestampLocal: START - 5 * 3600_000,
  sleepEndTimestampLocal: END - 5 * 3600_000,
  unmeasurableSleepSeconds: 0,
  deepSleepSeconds: 5_400,
  lightSleepSeconds: 14_400,
  remSleepSeconds: 6_600,
  awakeSleepSeconds: 2_400,
  deviceRemCapable: true,
  averageSpO2Value: 95,
  lowestSpO2Value: 89,
  highestSpO2Value: 99,
  averageRespirationValue: 14.5,
  lowestRespirationValue: 11,
  highestRespirationValue: 19,
  awakeCount: 2,
  avgSleepStress: 14.2,
  avgHeartRate: 52,
  sleepScoreFeedback: "POSITIVE_LONG_AND_DEEP",
  sleepScoreInsight: "NONE",
  sleepScores: {
    totalDuration: { qualifierKey: "EXCELLENT", optimalStart: 28_800, optimalEnd: 28_800 },
    stress: { qualifierKey: "GOOD", optimalStart: 0, optimalEnd: 15 },
    overall: { value: 84, qualifierKey: "GOOD" },
    deepPercentage: { value: 20, qualifierKey: "EXCELLENT", optimalStart: 16, optimalEnd: 33, idealStartInSeconds: 4224, idealEndInSeconds: 8712 },
    remPercentage: { value: 25, qualifierKey: "GOOD", optimalStart: 21, optimalEnd: 31 },
  },
  sleepNeed: { actual: 480, baseline: 470 },
};

// One HR sample per minute from 20:00 local the evening before to noon on the wake-up day.
function hrDay(date: string, from: number, to: number) {
  const values: Array<[number, number]> = [];
  for (let t = from; t <= to; t += MIN) values.push([t, 50 + ((t / MIN) % 10)]);
  return {
    calendarDate: date,
    heartRateValueDescriptors: [
      { index: 0, key: "timestamp" },
      { index: 1, key: "heartrate" },
    ],
    heartRateValues: values,
  };
}
const MIDNIGHT_LOCAL = Date.UTC(2026, 11, 10, 5, 0, 0);

const hrv = {
  hrvSummary: { calendarDate: "2026-12-10", lastNightAvg: 48, baseline: { lowUpper: 38, balancedLow: 42, balancedUpper: 55 }, status: "BALANCED" },
  hrvReadings: [
    { hrvValue: 40, readingTimeGMT: "2026-12-10T03:55:00.0" }, // before sleep start
    { hrvValue: 46, readingTimeGMT: "2026-12-10T04:05:00.0" },
    { hrvValue: 51, readingTimeGMT: "2026-12-10T08:00:00.0" },
  ],
};

const bodyBattery = [
  {
    date: "2026-12-09",
    bodyBatteryValueDescriptorDTOList: [
      { bodyBatteryValueDescriptorIndex: 0, bodyBatteryValueDescriptorKey: "timestamp" },
      { bodyBatteryValueDescriptorIndex: 1, bodyBatteryValueDescriptorKey: "bodyBatteryStatus" },
      { bodyBatteryValueDescriptorIndex: 2, bodyBatteryValueDescriptorKey: "bodyBatteryLevel" },
      { bodyBatteryValueDescriptorIndex: 3, bodyBatteryValueDescriptorKey: "bodyBatteryVersion" },
    ],
    bodyBatteryValuesArray: [
      [START - 30 * MIN, "MEASURED", 30, 3],
      [START + 30 * MIN, "MEASURED", 32, 3],
    ],
  },
  {
    date: "2026-12-10",
    bodyBatteryValueDescriptorDTOList: [
      { bodyBatteryValueDescriptorIndex: 0, bodyBatteryValueDescriptorKey: "timestamp" },
      { bodyBatteryValueDescriptorIndex: 2, bodyBatteryValueDescriptorKey: "bodyBatteryLevel" },
    ],
    bodyBatteryValuesArray: [[END - 60 * MIN, "MEASURED", 85, 3]],
  },
];

function nightRoutes() {
  return fakeFetch([
    profile,
    [/sleep\/dailySleep$/, () => dailySleep],
    [/hrv-service\/hrv\/2026-12-10$/, () => hrv],
    [/dailyHeartRate$/, (u) => (u.searchParams.get("date") === "2026-12-09" ? hrDay("2026-12-09", START - 3 * 3600_000, MIDNIGHT_LOCAL - MIN) : hrDay("2026-12-10", MIDNIGHT_LOCAL, END + 3 * 3600_000))],
    [/bodyBattery\/reports\/daily$/, () => bodyBattery],
  ]);
}

describe("garmin_sleep_get", () => {
  it("is listed with annotations and the sleep app", async () => {
    const r = await rpc(testDeps(fakeFetch([])), "tools/list");
    const t = r.tools.find((x: { name: string }) => x.name === "garmin_sleep_get");
    expect(t).toBeTruthy();
    expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    expect(t._meta.ui.resourceUri).toBe("ui://garmin/sleep");
    expect(t.outputSchema.type).toBe("object");
  });

  it("builds a night that satisfies the app contract", async () => {
    const fetch = nightRoutes();
    const deps = testDeps(fetch);
    const res = await callTool(deps, "garmin_sleep_get", { view: "night", date: "2026-12-10" });
    expect(res.isError).toBeFalsy();
    const night = SleepNightResult.parse(res.structuredContent);
    expect(SleepOutput.safeParse(res.structuredContent).success).toBe(true);

    expect(night.sleep_start).toBe("2026-12-09T23:00:00-05:00");
    expect(night.sleep_end).toBe("2026-12-10T07:00:00-05:00");
    expect(night.sleep_start_ms).toBe(START);
    expect(night.duration_s).toBe(26_400);
    expect(night.stages).toMatchObject({ deep_s: 5400, light_s: 14400, rem_s: 6600, awake_s: 2400 });
    expect(night.score?.overall).toBe(84);
    expect(night.score?.qualifier).toBe("GOOD");
    expect(night.score?.components.map((c) => c.key)).toEqual(["totalDuration", "stress", "remPercentage", "deepPercentage"]);
    expect(night.score?.components.find((c) => c.key === "deepPercentage")).toMatchObject({ value: 20, optimal_start: 16, optimal_end: 33 });
    expect(night.feedback).toBe("POSITIVE_LONG_AND_DEEP");
    expect(night.averages).toMatchObject({ hr_bpm: 52, spo2_pct: 95, respiration_brpm: 14.5, awake_count: 2 });
    expect(night.hrv).toEqual({ last_night_avg_ms: 48, baseline_low_ms: 42, baseline_high_ms: 55, status: "BALANCED" });

    // Series are clipped to the sleep window and downsampled to <= 300 points.
    const hr = night.series.hr_bpm!;
    expect(hr.length).toBeLessThanOrEqual(300);
    expect(hr.length).toBeGreaterThan(200);
    expect(hr.every(([t]) => t >= START && t <= END)).toBe(true);
    expect(night.series.hrv_ms).toEqual([
      [Date.parse("2026-12-10T04:05:00Z"), 46],
      [Date.parse("2026-12-10T08:00:00Z"), 51],
    ]);
    expect(night.series.body_battery).toEqual([
      [START + 30 * MIN, 32],
      [END - 60 * MIN, 85],
    ]);

    const paths = fetch.calls.map((u) => u.pathname + u.search);
    expect(paths).toContain("/sleep-service/sleep/dailySleep?date=2026-12-10");
    expect(paths).toContain("/wellness-service/wellness/dailyHeartRate?date=2026-12-09");
    expect(paths).toContain("/wellness-service/wellness/dailyHeartRate?date=2026-12-10");
    expect(paths).toContain("/hrv-service/hrv/2026-12-10");
    expect(paths).toContain("/wellness-service/wellness/bodyBattery/reports/daily?startDate=2026-12-09&endDate=2026-12-10&chunks=96");
  });

  it("accepts the app's SleepInput and only fetches requested overlays", async () => {
    const fetch = nightRoutes();
    const res = await callTool(testDeps(fetch), "garmin_sleep_get", { view: "night", date: "2026-12-10", include: ["stages", "hrv", "spo2"] });
    const night = SleepNightResult.parse(res.structuredContent);
    expect(night.series.hrv_ms).toHaveLength(2);
    expect(night.series.hr_bpm).toBeUndefined();
    expect(fetch.calls.some((u) => u.pathname.includes("dailyHeartRate"))).toBe(false);
    expect(fetch.calls.some((u) => u.pathname.includes("bodyBattery"))).toBe(false);
    expect((res.structuredContent.notes as string[]).join(" ")).toMatch(/spo2/);
  });

  it("works on the recorded fixture and degrades when overlays 404", async () => {
    const fetch = fakeFetch([[/sleep\/dailySleep$/, () => fixture("sleep.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_sleep_get", { date: "2026-01-02" });
    expect(res.isError).toBeFalsy();
    SleepNightResult.parse(res.structuredContent);
    expect((res.structuredContent.notes as string[]).some((x) => /unavailable/.test(x))).toBe(true);
  });

  it("returns an empty night with a note when nothing was recorded", async () => {
    const fetch = fakeFetch([[/sleep\/dailySleep$/, () => ({ calendarDate: "2026-12-10" })]]);
    const res = await callTool(testDeps(fetch), "garmin_sleep_get", { view: "night", date: "2026-12-10" });
    const night = SleepNightResult.parse(res.structuredContent);
    expect(night.duration_s).toBeNull();
    expect(night.score).toBeNull();
    expect(res.structuredContent.notes[0]).toMatch(/No sleep recorded/);
    expect(fetch.calls.filter((u) => !u.pathname.includes("userprofile"))).toHaveLength(1);
  });

  it("range view: rows, averages, chunking at 31 days and clamping at 90", async () => {
    const fetch = fakeFetch([
      [
        /dailySleepSummariesByDate$/,
        (u) => [
          { ...dailySleep, calendarDate: u.searchParams.get("startDate") },
          { ...dailySleep, calendarDate: u.searchParams.get("endDate"), sleepTimeSeconds: 20_000, sleepScores: { overall: { value: 70, qualifierKey: "FAIR" } } },
        ],
      ],
    ]);
    const res = await callTool(testDeps(fetch), "garmin_sleep_get", { view: "range", start_date: "2026-01-01", end_date: "2026-12-10" });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(SleepOutput.safeParse(sc).success).toBe(true);
    expect(sc.view).toBe("range");
    expect(sc.start_date).toBe("2026-09-12");
    expect(sc.end_date).toBe("2026-12-10");
    expect(sc.notes[0]).toMatch(/90 days/);
    const calls = fetch.calls.filter((u) => u.pathname.includes("dailySleepSummariesByDate"));
    expect(calls).toHaveLength(3);
    expect(calls[0]!.searchParams.get("startDate")).toBe("2026-09-12");
    expect(calls[0]!.searchParams.get("endDate")).toBe("2026-10-12");
    expect(sc.rows).toHaveLength(6);
    expect(sc.rows[0]).toMatchObject({ date: "2026-09-12", duration_s: 26_400, deep_s: 5400, score: 84, qualifier: "GOOD" });
    expect(sc.averages.score).toBe(77);
  });

  it("range view parses the recorded fixture", async () => {
    const fetch = fakeFetch([[/dailySleepSummariesByDate$/, () => fixture("sleep.summaries")]]);
    const res = await callTool(testDeps(fetch), "garmin_sleep_get", { view: "range", start_date: "2026-01-01", end_date: "2026-01-05" });
    expect(res.isError).toBeFalsy();
    expect(SleepOutput.safeParse(res.structuredContent).success).toBe(true);
  });

  it("maps 404 to NOT_FOUND and 429 to RATE_LIMITED without retrying", async () => {
    const nf = await callTool(testDeps(fakeFetch([])), "garmin_sleep_get", { date: "2026-12-10" });
    expect(nf.isError).toBe(true);
    expect(JSON.parse(nf.content[0].text).error.code).toBe("NOT_FOUND");

    const fetch = fakeFetch([[/sleep\/dailySleep$/, () => new Response("slow down", { status: 429, headers: { "retry-after": "120" } })]]);
    const rl = await callTool(testDeps(fetch), "garmin_sleep_get", { date: "2026-12-10" });
    const err = JSON.parse(rl.content[0].text).error;
    expect(err.code).toBe("RATE_LIMITED");
    expect(err.retry_after_sec).toBe(120);
    expect(fetch.calls.filter((u) => u.pathname.includes("dailySleep"))).toHaveLength(1);
  });
});

describe("downsample", () => {
  it("bucket-averages to the limit", () => {
    const pts: Array<[number, number | null]> = Array.from({ length: 1000 }, (_, i) => [i, i % 2 ? 10 : 20]);
    const d = downsample(pts, 100);
    expect(d).toHaveLength(100);
    expect(d.every(([, v]) => v === 15)).toBe(true);
  });
});
