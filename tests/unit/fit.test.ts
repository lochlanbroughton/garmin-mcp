import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  distanceSplits,
  downsampleRecords,
  extractFit,
  fitForCache,
  parseFit,
  timeInZones,
  windowRecords,
  atDistances,
} from "../../src/garmin/fit.ts";
import { lttb, lttbIndices } from "../../src/lib/lttb.ts";
import { buildSyntheticFit, SYNTH, zipFit } from "../fixtures/fit/synthetic.ts";

const fitBytes = () => new Uint8Array(readFileSync(new URL("../fixtures/fit/synthetic.fit", import.meta.url)));

describe("parseFit", () => {
  it("round-trips a synthetic activity through Encoder -> zip -> parse", () => {
    const p = parseFit(zipFit(buildSyntheticFit()));
    expect(p.v).toBe(1);
    expect(p.start_ms).toBe(SYNTH.startMs);
    expect(p.sport).toBe("running");
    expect(p.cadence_unit).toBe("spm");
    const r = p.records;
    expect(r.t_s).toHaveLength(SYNTH.seconds);
    expect(r.t_s[0]).toBe(0);
    expect(r.t_s.at(-1)).toBe(SYNTH.seconds - 1);
    for (const k of ["distance_m", "hr_bpm", "speed_mps", "power_w", "cadence", "elevation_m", "temperature_c", "lat", "lon"] as const)
      expect(r[k], k).toHaveLength(SYNTH.seconds);
    expect(r.speed_mps![10]).toBeCloseTo(3, 2);
    expect(r.distance_m![100]).toBeCloseTo(300, 0);
    expect(r.hr_bpm![0]).toBe(120);
    expect(r.cadence![0]).toBe(170); // 85 rpm per leg -> 170 spm for running
    expect(r.lat![0]).toBeCloseTo(47, 5);
    expect(r.lon![0]).toBeCloseTo(8, 5);
    expect(r.elevation_m![0]).toBeCloseTo(400, 0);
    expect(r.temperature_c![0]).toBe(20);
    expect(p.laps).toHaveLength(2);
    expect(p.laps[1]).toMatchObject({ index: 2, start_s: 600, duration_s: 600, distance_m: 1800, avg_hr_bpm: 160, avg_power_w: 255, elevation_gain_m: 12 });
    expect(p.laps[0]!.avg_speed_mps).toBeCloseTo(3, 2);
    expect(p.sessions[0]).toMatchObject({ sport: "running", ftp_w: SYNTH.ftp, distance_m: 3600, avg_hr_bpm: 150 });
  });

  it("reads the committed fixture, bare or zipped", () => {
    const a = parseFit(fitBytes());
    const b = parseFit(zipFit(fitBytes()));
    expect(a).toEqual(b);
    expect(extractFit(zipFit(fitBytes()))).toEqual(fitBytes());
  });

  it("rejects non-FIT bytes", () => {
    expect(() => parseFit(new TextEncoder().encode("not a fit file at all"))).toThrow(/not a FIT/);
    expect(() => parseFit(zipFit(new Uint8Array([1, 2, 3]), "readme.txt"))).toThrow(/no FIT/);
  });

  it("omits streams that were never recorded", () => {
    const p = parseFit(buildSyntheticFit({ power: false }));
    expect(p.records.power_w).toBeUndefined();
    expect(p.records.hr_bpm).toBeDefined();
  });
});

describe("analysis", () => {
  const p = parseFit(fitBytes());

  it("time in zones sums to the duration", () => {
    const z = timeInZones(p.records.t_s, p.records.hr_bpm!, [100, 130, 140, 160, 170], 190);
    expect(z.map((x) => x.zone)).toEqual([1, 2, 3, 4, 5]);
    expect(z[0]!.seconds).toBe(300); // 120 bpm
    expect(z[2]!.seconds).toBe(600); // 150 bpm
    expect(z[4]!.seconds).toBe(300); // 175 bpm
    expect(z[4]!.high).toBe(190);
    const below = timeInZones(p.records.t_s, p.records.hr_bpm!, [130, 140, 160, 170, 180], null);
    expect(below[0]).toMatchObject({ zone: 0, seconds: 300 });
  });

  it("splits per km from distance", () => {
    const s = distanceSplits(p.records, 1000);
    expect(s).toHaveLength(4); // 3 full + 0.6 km partial
    expect(s[0]!.duration_s).toBeCloseTo(333.3, 0);
    expect(s[0]!.avg_speed_mps).toBeCloseTo(3, 2);
    expect(s[3]!.end_distance_m).toBeCloseTo(3597, 0);
    expect(s[2]!.avg_hr_bpm).toBeGreaterThan(s[0]!.avg_hr_bpm!);
  });

  it("values at matched distances", () => {
    const m = atDistances(p.records, [600, 1200]);
    expect(m.elapsed_s).toEqual([200, 400]);
    expect(m.speed_mps[1]).toBeCloseTo(3, 2);
    expect(m.hr_bpm[0]).toBe(120);
  });

  it("windows and downsamples keeping columns aligned", () => {
    const w = windowRecords(p.records, 100, 199);
    expect(w.t_s).toHaveLength(100);
    expect(w.hr_bpm).toHaveLength(100);
    const d = downsampleRecords(p.records, 50);
    expect(d.downsampled).toBe(true);
    for (const v of Object.values(d.records)) expect(v).toHaveLength(50);
    expect(d.records.t_s[0]).toBe(0);
    expect(d.records.t_s.at(-1)).toBe(SYNTH.seconds - 1);
    expect(downsampleRecords(p.records, 5000).downsampled).toBe(false);
  });

  it("fitForCache leaves small activities alone", () => {
    expect(fitForCache(p)).toBe(p);
    const big = { ...p, records: downsampleRecords(p.records, 5000).records };
    // Simulate a huge file by repeating records.
    const n = 60_000;
    big.records = { t_s: Array.from({ length: n }, (_, i) => i), hr_bpm: Array.from({ length: n }, (_, i) => 100 + (i % 50)), lat: Array.from({ length: n }, () => 47.123456), lon: Array.from({ length: n }, () => 8.123456), distance_m: Array.from({ length: n }, (_, i) => i * 3.3) };
    const c = fitForCache(big);
    expect(c.downsampled).toBe(true);
    expect(JSON.stringify(c).length).toBeLessThan(1_500_000);
  });
});

describe("lttb", () => {
  it("keeps first, last and peaks", () => {
    const pts: Array<[number, number]> = Array.from({ length: 1000 }, (_, i) => [i, i === 500 ? 100 : 0]);
    const out = lttb(pts, 20);
    expect(out).toHaveLength(20);
    expect(out[0]).toEqual([0, 0]);
    expect(out.at(-1)).toEqual([999, 0]);
    expect(out.some((p) => p[1] === 100)).toBe(true);
  });
  it("returns everything when under threshold, sorted indices otherwise", () => {
    expect(lttbIndices([0, 1, 2], [1, 2, 3], 10)).toEqual([0, 1, 2]);
    const idx = lttbIndices(Array.from({ length: 300 }, (_, i) => i), Array.from({ length: 300 }, (_, i) => (i % 7 ? null : Math.sin(i))), 30);
    expect(idx).toHaveLength(30);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(new Set(idx).size).toBe(30);
  });
});
