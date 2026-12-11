import { describe, expect, it } from "vitest";
import { fakeFetch, fixture, testDeps, type Route } from "../helpers/fakes.ts";
import { callTool, rpc } from "../helpers/mcp.ts";

const profile: [RegExp, Route] = [/userprofile\/settings$/, () => ({ timeZone: "UTC" })];
const garminCalls = (f: { calls: URL[] }, re: RegExp) => f.calls.filter((u) => re.test(u.pathname));
const errorOf = (res: any) => JSON.parse(res.content[0].text).error;

describe("wellness tools: tools/list", () => {
  it("lists both tools with annotations", async () => {
    const { tools } = await rpc(testDeps(fakeFetch([])), "tools/list");
    for (const name of ["garmin_daily_summary_get", "garmin_wellness_stats_get"]) {
      const t = tools.find((x: { name: string }) => x.name === name);
      expect(t, name).toBeDefined();
      expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
    }
  });
});

describe("garmin_daily_summary_get", () => {
  it("single date uses usersummary/daily and normalizes the fixture", async () => {
    const fetch = fakeFetch([profile, [/usersummary\/daily$/, () => fixture("summary.day")]]);
    const res = await callTool(testDeps(fetch), "garmin_daily_summary_get", { date: "2026-01-02" });
    expect(res.isError).toBeFalsy();
    const day = res.structuredContent.days[0];
    expect(day).toMatchObject({ date: "2026-01-02", steps: 1, resting_hr_bpm: 1, sleep_s: 1, body_battery_high: expect.any(Number) });
    expect(day.raw).toBeUndefined();
    const call = garminCalls(fetch, /usersummary\/daily$/)[0]!;
    expect(call.searchParams.get("calendarDate")).toBe("2026-01-02");
  });

  it("defaults to today and detailed adds raw", async () => {
    const fetch = fakeFetch([profile, [/usersummary\/daily$/, () => fixture("summary.day")]]);
    const res = await callTool(testDeps(fetch), "garmin_daily_summary_get", { response_format: "detailed" });
    const today = new Date().toISOString().slice(0, 10);
    expect(garminCalls(fetch, /usersummary\/daily$/)[0]!.searchParams.get("calendarDate")).toBe(today);
    expect(res.structuredContent.days[0].raw).toBeDefined();
  });

  it("range uses v2/dailysummaries with real values and averages", async () => {
    const mk = (date: string, steps: number, rhr: number) => ({
      calendarDate: date,
      movement: { steps: { value: steps, goal: 8000, distanceInMeters: steps * 0.8 } },
      heartRate: { restingValue: rhr, minValue: rhr - 5, maxValue: 150 },
      intensityMinutes: { moderate: 10, vigorous: 5 },
    });
    const fetch = fakeFetch([profile, [/v2\/dailysummaries$/, () => ({ data: [mk("2026-03-02", 6000, 52), mk("2026-03-01", 10000, 50)] })]]);
    const res = await callTool(testDeps(fetch), "garmin_daily_summary_get", { start_date: "2026-03-01", end_date: "2026-03-02" });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.days.map((d: any) => d.date)).toEqual(["2026-03-01", "2026-03-02"]);
    expect(sc.days[0]).toEqual({ date: "2026-03-01", steps: 10000, step_goal: 8000, distance_m: 8000, resting_hr_bpm: 50, min_hr_bpm: 45, max_hr_bpm: 150, intensity_minutes_moderate: 10, intensity_minutes_vigorous: 5 });
    expect(sc.summary).toMatchObject({ avg_steps: 8000, total_steps: 16000, avg_resting_hr_bpm: 51, total_intensity_minutes_weighted: 40 });
    const call = garminCalls(fetch, /dailysummaries/)[0]!;
    expect(call.searchParams.get("startDate")).toBe("2026-03-01");
    expect(call.searchParams.get("endDate")).toBe("2026-03-02");
  });

  it("fixture range validates", async () => {
    const fetch = fakeFetch([profile, [/v2\/dailysummaries$/, () => fixture("summary.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_daily_summary_get", { range: "last_7_days", response_format: "detailed" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.days.length).toBeGreaterThan(0);
  });

  it("clamps ranges over 365 days with a note", async () => {
    const fetch = fakeFetch([profile, [/v2\/dailysummaries$/, () => ({ data: [] })]]);
    const res = await callTool(testDeps(fetch), "garmin_daily_summary_get", { start_date: "2024-01-01", end_date: "2025-12-31" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.start_date).toBe("2025-01-01");
    expect(res.structuredContent.notes.join(" ")).toMatch(/365/);
    expect(garminCalls(fetch, /dailysummaries/)).toHaveLength(1);
  });

  it("rejects date together with a range", async () => {
    const res = await callTool(testDeps(fakeFetch([profile])), "garmin_daily_summary_get", { date: "2026-01-01", range: "last_7_days" });
    expect(res.isError).toBe(true);
    expect(errorOf(res).code).toBe("BAD_PARAMS");
  });

  it("maps 404 to NOT_FOUND and 429 to RATE_LIMITED without retry", async () => {
    const nf = await callTool(testDeps(fakeFetch([profile])), "garmin_daily_summary_get", { date: "2026-01-01" });
    expect(errorOf(nf).code).toBe("NOT_FOUND");
    const fetch = fakeFetch([profile, [/usersummary\/daily$/, () => new Response("", { status: 429, headers: { "retry-after": "30" } })]]);
    const rl = await callTool(testDeps(fetch), "garmin_daily_summary_get", { date: "2026-01-01" });
    expect(errorOf(rl)).toMatchObject({ code: "RATE_LIMITED", retry_after_sec: 30 });
    expect(garminCalls(fetch, /usersummary\/daily$/)).toHaveLength(1);
  });
});

describe("garmin_wellness_stats_get", () => {
  it("steps: chunks long ranges into 28-day requests and merges rows", async () => {
    const fetch = fakeFetch([
      profile,
      [/stats\/steps\/daily\//, (u) => {
        const start = u.pathname.split("/").at(-2);
        return [{ calendarDate: start, totalSteps: 9000, stepGoal: 8000, totalDistance: 7000 }];
      }],
    ]);
    const res = await callTool(testDeps(fetch), "garmin_wellness_stats_get", { metric: "steps", start_date: "2026-01-01", end_date: "2026-03-01" });
    expect(res.isError).toBeFalsy();
    const paths = garminCalls(fetch, /stats\/steps/).map((u) => u.pathname);
    expect(paths).toEqual([
      "/usersummary-service/stats/steps/daily/2026-01-01/2026-01-28",
      "/usersummary-service/stats/steps/daily/2026-01-29/2026-02-25",
      "/usersummary-service/stats/steps/daily/2026-02-26/2026-03-01",
    ]);
    expect(res.structuredContent.days).toHaveLength(3);
    expect(res.structuredContent.days[0]).toEqual({ date: "2026-01-01", steps: 9000, step_goal: 8000, distance_m: 7000, goal_met: true });
    expect(res.structuredContent.summary).toMatchObject({ total_steps: 27000, days_goal_met: 3 });
  });

  it("stress fixture", async () => {
    const fetch = fakeFetch([profile, [/stats\/stress\/daily\//, () => fixture("stats.stress")]]);
    const res = await callTool(testDeps(fetch), "garmin_wellness_stats_get", { metric: "stress" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.days[0]).toEqual({ date: "2026-01-02", avg_stress: 1, high_stress_s: 1, medium_stress_s: 1, low_stress_s: 1, rest_s: 1 });
    expect(garminCalls(fetch, /stats\/stress/)).toHaveLength(1);
  });

  it("hydration fixture, 31-day chunks", async () => {
    const fetch = fakeFetch([profile, [/stats\/hydration\/daily\//, () => fixture("stats.hydration")]]);
    const res = await callTool(testDeps(fetch), "garmin_wellness_stats_get", { metric: "hydration", start_date: "2026-01-01", end_date: "2026-01-31" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.days[0]).toEqual({ date: "2026-01-02", intake_ml: 1, goal_ml: 1 });
    expect(garminCalls(fetch, /stats\/hydration/)).toHaveLength(1);
  });

  it("clamps to 365 days", async () => {
    const fetch = fakeFetch([profile, [/stats\/steps\/daily\//, () => []]]);
    const res = await callTool(testDeps(fetch), "garmin_wellness_stats_get", { metric: "steps", start_date: "2024-01-01", end_date: "2025-12-31" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.start_date).toBe("2025-01-01");
    expect(res.structuredContent.notes.join(" ")).toMatch(/365/);
    expect(garminCalls(fetch, /stats\/steps/)).toHaveLength(14);
  });

  it("429 does not retry", async () => {
    const fetch = fakeFetch([profile, [/stats\/steps/, () => new Response("", { status: 429 })]]);
    const res = await callTool(testDeps(fetch), "garmin_wellness_stats_get", { metric: "steps", range: "last_30_days" });
    expect(errorOf(res).code).toBe("RATE_LIMITED");
    expect(garminCalls(fetch, /stats\/steps/)).toHaveLength(1);
  });
});
