import { describe, expect, it } from "vitest";
import { ActivityResult, SleepNightResult, StreamsResult, TrendsResult } from "../../src/apps/contract.ts";
import * as fx from "../../apps/fixtures/index.ts";

describe("app fixtures match the contract", () => {
  it("trends", () => {
    for (const preset of ["last_7_days", "last_30_days", "last_90_days"] as const) {
      const r = TrendsResult.parse(fx.trends({ preset }));
      expect(r.rows.length).toBe({ last_7_days: 7, last_30_days: 30, last_90_days: 90 }[preset]);
    }
  });
  it("activity and streams", () => {
    ActivityResult.parse(fx.activity());
    const s = StreamsResult.parse(fx.streams({ activity_id: fx.ACTIVITY_ID }));
    expect(s.downsampled).toBe(true);
    expect(s.hr_bpm).toHaveLength(s.t_s.length);
    const page = StreamsResult.parse(fx.streamsPage({ activity_id: fx.ACTIVITY_ID, start_s: 600, end_s: 900 }));
    expect(page.downsampled).toBe(false);
    expect(page.start_s).toBe(600);
  });
  it("sleep", () => {
    SleepNightResult.parse(fx.sleepNight("2026-12-10"));
  });
});
