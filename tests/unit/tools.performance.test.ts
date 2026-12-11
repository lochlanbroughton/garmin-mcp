import { describe, expect, it } from "vitest";
import { fakeFetch, fixture, testDeps } from "../helpers/fakes.ts";
import { callTool, rpc } from "../helpers/mcp.ts";

const vo2 = (date: string, run: number, bike?: number) => ({
  generic: { calendarDate: date, vo2MaxValue: Math.round(run), vo2MaxPreciseValue: run, sport: "RUNNING", subSport: "GENERIC" },
  cycling: bike === undefined ? null : { calendarDate: date, vo2MaxValue: Math.round(bike), vo2MaxPreciseValue: bike, sport: "CYCLING", subSport: "GENERIC" },
});

describe("garmin_performance_get", () => {
  it("is listed with annotations", async () => {
    const r = await rpc(testDeps(fakeFetch([])), "tools/list");
    const t = r.tools.find((x: { name: string }) => x.name === "garmin_performance_get");
    expect(t).toBeTruthy();
    expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
  });

  it("vo2max: rows per sport, latest and change, sport filter passed through", async () => {
    const fetch = fakeFetch([[/maxmet\/daily\//, () => [vo2("2026-11-01", 51.2, 55.0), vo2("2026-12-01", 52.4), vo2("2026-12-09", 52.9, 56.1)]]]);
    const res = await callTool(testDeps(fetch), "garmin_performance_get", {
      metric: "vo2max",
      start_date: "2026-10-01",
      end_date: "2026-12-10",
      sport: ["RUNNING", "CYCLING"],
    });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc.metric).toBe("vo2max");
    expect(sc.rows).toHaveLength(5);
    expect(sc.rows[0]).toEqual({ date: "2026-11-01", sport: "CYCLING", sub_sport: "GENERIC", vo2max: 55, vo2max_precise: 55 });
    expect(sc.by_sport).toEqual([
      { sport: "CYCLING", latest_date: "2026-12-09", latest: 56, latest_precise: 56.1, change: 1.1, readings: 2 },
      { sport: "RUNNING", latest_date: "2026-12-09", latest: 53, latest_precise: 52.9, change: 1.7, readings: 3 },
    ]);
    const call = fetch.calls.find((u) => u.pathname.includes("maxmet"))!;
    expect(call.pathname).toBe("/metrics-service/metrics/maxmet/daily/2026-10-01/2026-12-10");
    expect(call.searchParams.getAll("sport")).toEqual(["RUNNING", "CYCLING"]);
  });

  it("vo2max: clamps to 365 days and chunks the request", async () => {
    const fetch = fakeFetch([[/maxmet\/daily\//, () => fixture("vo2max.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_performance_get", { metric: "vo2max", start_date: "2024-01-01", end_date: "2026-12-10" });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.start_date).toBe("2025-12-11");
    expect(res.structuredContent.notes[0]).toMatch(/365 days/);
    const calls = fetch.calls.filter((u) => u.pathname.includes("maxmet"));
    expect(calls.map((u) => u.pathname.split("/").slice(-2).join(".."))).toEqual(["2025-12-11..2026-06-11", "2026-06-12..2026-12-10"]);
  });

  it("fitness_age: values and components from the fixture", async () => {
    const fetch = fakeFetch([[/fitnessage\/v2\/2026-12-10$/, () => fixture("fitnessAge.daily")]]);
    const res = await callTool(testDeps(fetch), "garmin_performance_get", { metric: "fitness_age", date: "2026-12-10" });
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent;
    expect(sc).toMatchObject({ metric: "fitness_age", date: "2026-12-10", chronological_age: 1, fitness_age: 0.5, achievable_fitness_age: 0.5 });
    expect(sc.components.map((c: { key: string }) => c.key).sort()).toEqual(["bmi", "rhr", "vigorousDaysAvg", "vigorousMinutesAvg"]);
  });

  it("hr_zones: floors and derived ceilings per sport", async () => {
    const fetch = fakeFetch([
      [
        /heartRateZones\/v2$/,
        () => [
          {
            sport: "DEFAULT",
            trainingMethod: "HR_MAX",
            maxHeartRateUsed: 190,
            restingHeartRateUsed: 48,
            lactateThresholdHeartRateUsed: null,
            zone1Floor: 95,
            zone2Floor: 114,
            zone3Floor: 133,
            zone4Floor: 152,
            zone5Floor: 171,
            restingHrAutoUpdateUsed: true,
          },
          ...(fixture("zones.heartRate") as unknown[]),
        ],
      ],
    ]);
    const res = await callTool(testDeps(fetch), "garmin_performance_get", { metric: "hr_zones" });
    expect(res.isError).toBeFalsy();
    const z0 = res.structuredContent.zones[0];
    expect(z0).toMatchObject({ sport: "DEFAULT", method: "HR_MAX", max_hr_bpm: 190, resting_hr_bpm: 48, lthr_bpm: null });
    expect(z0.zones).toEqual([
      { zone: 1, floor_bpm: 95, ceiling_bpm: 113 },
      { zone: 2, floor_bpm: 114, ceiling_bpm: 132 },
      { zone: 3, floor_bpm: 133, ceiling_bpm: 151 },
      { zone: 4, floor_bpm: 152, ceiling_bpm: 170 },
      { zone: 5, floor_bpm: 171, ceiling_bpm: 190 },
    ]);
    expect(res.structuredContent.zones).toHaveLength(3);
  });

  it("maps 404 to NOT_FOUND and 429 to RATE_LIMITED without retrying", async () => {
    const nf = await callTool(testDeps(fakeFetch([])), "garmin_performance_get", { metric: "fitness_age" });
    expect(JSON.parse(nf.content[0].text).error.code).toBe("NOT_FOUND");
    const fetch = fakeFetch([[/heartRateZones/, () => new Response("", { status: 429, headers: { "retry-after": "30" } })]]);
    const rl = await callTool(testDeps(fetch), "garmin_performance_get", { metric: "hr_zones" });
    expect(JSON.parse(rl.content[0].text).error).toMatchObject({ code: "RATE_LIMITED", retry_after_sec: 30 });
    expect(fetch.calls.filter((u) => u.pathname.includes("heartRateZones"))).toHaveLength(1);
  });
});
