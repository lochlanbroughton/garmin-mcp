// Synthetic, deterministic data in the contract shapes, for the local harness and tests. Not real Garmin data.
import type {
  ActivityResult,
  SleepNightResult,
  StreamsPageInput,
  StreamsResult,
  TrendRow,
  TrendsInput,
  TrendsResult,
} from "../../src/apps/contract.ts";
import { TREND_METRICS } from "../../src/apps/contract.ts";

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000) / 1_000_000;
  };
}
const round = (v: number, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

export const FIXTURE_TODAY = "2026-12-11";

function shift(date: string, days: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}
function seedOf(date: string) {
  return Number(date.replaceAll("-", "")) % 2_147_483_647;
}

export function trends(input: TrendsInput = {}): TrendsResult {
  const days = input.preset === "last_7_days" ? 7 : input.preset === "last_90_days" ? 90 : 30;
  const end = input.end_date ?? FIXTURE_TODAY;
  const start = input.start_date ?? shift(end, -(days - 1));
  const rows: TrendRow[] = [];
  const hard: TrendsResult["hard_sessions"] = [];
  for (let d = start; d <= end; d = shift(d, 1)) {
    const r = rng(seedOf(d));
    const i = rows.length;
    const hardDay = i % 4 === 1 || r() > 0.85;
    const missing = r() > 0.95;
    rows.push({
      date: d,
      sleep_score: missing ? null : round(62 + r() * 30),
      sleep_duration_h: missing ? null : round(6 + r() * 2.4, 2),
      hrv_ms: missing ? null : round(48 + 8 * Math.sin(i / 6) + r() * 8 - (hardDay ? 4 : 0)),
      hrv_baseline_low: 45,
      hrv_baseline_high: 60,
      rhr_bpm: round(48 + r() * 5 + (hardDay ? 2 : 0)),
      body_battery_high: round(70 + r() * 28),
      body_battery_low: round(8 + r() * 25),
      stress_avg: round(22 + r() * 18),
      steps: round(5000 + r() * 11000),
      weight_kg: i % 3 === 0 ? round(72.4 - i * 0.02 + r() * 0.6, 1) : null,
      vo2max: i % 7 === 0 ? round(52 + i * 0.01, 1) : null,
    });
    if (hardDay)
      hard.push({
        date: d,
        activity_id: 21_000_000_000 + i,
        type_key: i % 2 ? "running" : "cycling",
        name: i % 2 ? "Tempo run" : "Hill repeats",
        duration_s: round(2400 + r() * 3600),
        aerobic_te: round(3 + r() * 1.5, 1),
        anaerobic_te: round(1 + r() * 2, 1),
      });
  }
  const smoothed = rows.map((row, idx) => {
    const win = rows.slice(Math.max(0, idx - 6), idx + 1);
    const out: TrendRow = { date: row.date };
    for (const m of TREND_METRICS) {
      const vals = win.map((w) => w[m]).filter((v): v is number => v != null);
      out[m] = vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length, 1) : null;
    }
    return out;
  });
  const baselines: TrendsResult["baselines"] = {};
  for (const m of TREND_METRICS) {
    const vals = rows.map((w) => w[m]).filter((v): v is number => v != null);
    if (!vals.length) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
    baselines[m] = { mean: round(mean, 1), sd: round(sd, 1) };
  }
  return {
    start_date: start,
    end_date: end,
    metrics: input.metrics ?? [...TREND_METRICS],
    rows,
    smoothed_7d: smoothed,
    baselines,
    hard_sessions: hard,
  };
}

export const ACTIVITY_ID = 21_000_000_042;
const DURATION_S = 3720;

export function activity(id = ACTIVITY_ID): ActivityResult {
  const laps = Array.from({ length: 10 }, (_, i) => {
    const r = rng(id + i);
    const fast = i >= 2 && i <= 7;
    const speed = fast ? 3.75 + r() * 0.2 : 3.0 + r() * 0.15;
    const dist = i === 9 ? 620 : 1000;
    return {
      index: i + 1,
      start_s: 0,
      duration_s: round(dist / speed),
      distance_m: dist,
      avg_hr_bpm: round(fast ? 162 + r() * 6 : 138 + r() * 6),
      max_hr_bpm: round(fast ? 172 + r() * 5 : 150 + r() * 5),
      avg_speed_mps: round(speed, 2),
      avg_power_w: round(fast ? 300 + r() * 20 : 235 + r() * 15),
      elevation_gain_m: round(r() * 18),
    };
  });
  let t = 0;
  for (const l of laps) {
    l.start_s = t;
    t += l.duration_s;
  }
  return {
    activity: {
      id,
      name: "Tuesday tempo <b>& hills</b>",
      type_key: "running",
      start_local: "2026-12-09T06:42:10",
      duration_s: t,
      moving_duration_s: t - 35,
      distance_m: 9620,
      elevation_gain_m: 112,
      elevation_loss_m: 108,
      avg_hr_bpm: 154,
      max_hr_bpm: 177,
      avg_speed_mps: round(9620 / t, 2),
      max_speed_mps: 4.6,
      avg_power_w: 281,
      avg_cadence: 172,
      calories: 712,
      aerobic_te: 3.8,
      anaerobic_te: 1.9,
    },
    laps,
    hr_zones: [
      { zone: 1, low: 98, high: 117, seconds: 140 },
      { zone: 2, low: 117, high: 136, seconds: 520 },
      { zone: 3, low: 136, high: 155, seconds: 1180 },
      { zone: 4, low: 155, high: 170, seconds: 1650 },
      { zone: 5, low: 170, high: null, seconds: 230 },
    ],
    power_zones: [
      { zone: 1, low: 0, high: 200, seconds: 300 },
      { zone: 2, low: 200, high: 250, seconds: 1100 },
      { zone: 3, low: 250, high: 290, seconds: 900 },
      { zone: 4, low: 290, high: 330, seconds: 1300 },
      { zone: 5, low: 330, high: null, seconds: 120 },
    ],
  };
}

function fullStreams(id: number) {
  const r = rng(id);
  const t_s: number[] = [];
  const cols = { distance_m: [] as number[], hr_bpm: [] as number[], speed_mps: [] as number[], power_w: [] as number[], cadence: [] as number[], elevation_m: [] as number[], temperature_c: [] as number[], lat: [] as number[], lon: [] as number[] };
  let dist = 0;
  let hr = 110;
  for (let s = 0; s <= DURATION_S; s++) {
    const fast = s > 700 && s < 2900;
    const hill = Math.sin(s / 260);
    const speed = Math.max(0, (fast ? 3.85 : 3.05) - hill * 0.35 + (r() - 0.5) * 0.25);
    dist += speed;
    hr += ((fast ? 165 : 140) + hill * 6 - hr) * 0.02 + (r() - 0.5);
    const angle = (dist / 9620) * Math.PI * 2;
    t_s.push(s);
    cols.distance_m.push(round(dist, 1));
    cols.hr_bpm.push(round(hr));
    cols.speed_mps.push(round(speed, 2));
    cols.power_w.push(round(speed * 76 + hill * 40 + (r() - 0.5) * 20));
    cols.cadence.push(round(fast ? 176 + r() * 4 : 166 + r() * 4));
    cols.elevation_m.push(round(42 + 25 * Math.sin(dist / 1300) + 8 * Math.sin(dist / 420), 1));
    cols.temperature_c.push(round(9 + s / 1200, 1));
    cols.lat.push(round(-33.87 + 0.012 * Math.sin(angle) + 0.004 * Math.sin(angle * 3), 6));
    cols.lon.push(round(151.21 + 0.018 * Math.cos(angle), 6));
  }
  return { t_s, ...cols };
}

function sliceStreams(id: number, start: number, end: number, maxPoints: number): StreamsResult {
  const full = fullStreams(id);
  const i0 = full.t_s.findIndex((t) => t >= start);
  let i1 = full.t_s.findIndex((t) => t > end);
  if (i1 < 0) i1 = full.t_s.length;
  const n = i1 - i0;
  const step = Math.max(1, Math.ceil(n / maxPoints));
  const pick = <T>(a: T[]) => a.slice(i0, i1).filter((_, i) => i % step === 0);
  return {
    activity_id: id,
    downsampled: step > 1,
    start_s: full.t_s[i0]!,
    end_s: full.t_s[i1 - 1]!,
    t_s: pick(full.t_s),
    distance_m: pick(full.distance_m),
    hr_bpm: pick(full.hr_bpm),
    speed_mps: pick(full.speed_mps),
    power_w: pick(full.power_w),
    cadence: pick(full.cadence),
    elevation_m: pick(full.elevation_m),
    temperature_c: pick(full.temperature_c),
    lat: pick(full.lat),
    lon: pick(full.lon),
  };
}

export function streams(input: { activity_id: number; max_points?: number }): StreamsResult {
  return sliceStreams(input.activity_id, 0, DURATION_S, input.max_points ?? 400);
}

export function streamsPage(input: StreamsPageInput): StreamsResult {
  return sliceStreams(input.activity_id, input.start_s, input.end_s, input.max_points ?? 1000);
}

export function sleepNight(date = FIXTURE_TODAY): SleepNightResult {
  const r = rng(seedOf(date));
  const prev = shift(date, -1);
  const startMs = Date.parse(`${prev}T22:${String(40 + Math.floor(r() * 15)).padStart(2, "0")}:00+11:00`);
  const durS = Math.round(7 * 3600 + r() * 5400);
  const endMs = startMs + durS * 1000;
  const deep = round(durS * (0.14 + r() * 0.06));
  const rem = round(durS * (0.2 + r() * 0.05));
  const awake = round(600 + r() * 1500);
  const light = durS - deep - rem - awake;
  const hr: [number, number | null][] = [];
  const bb: [number, number | null][] = [];
  const hrv: [number, number | null][] = [];
  for (let t = startMs - 30 * 60_000; t <= endMs + 30 * 60_000; t += 2 * 60_000) {
    const p = (t - startMs) / (endMs - startMs);
    const inBed = p >= 0 && p <= 1;
    hr.push([t, r() > 0.98 ? null : round((inBed ? 52 - 6 * Math.sin(p * Math.PI) : 64) + (r() - 0.5) * 4)]);
    bb.push([t, round(Math.min(100, 22 + Math.max(0, Math.min(1, p)) * 62))]);
  }
  for (let t = startMs; t <= endMs; t += 5 * 60_000) hrv.push([t, round(46 + 14 * Math.sin(((t - startMs) / (endMs - startMs)) * Math.PI) + (r() - 0.5) * 10)]);
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    view: "night",
    date,
    sleep_start: iso(startMs),
    sleep_end: iso(endMs),
    sleep_start_ms: startMs,
    sleep_end_ms: endMs,
    duration_s: durS,
    stages: { deep_s: deep, light_s: light, rem_s: rem, awake_s: awake, unmeasurable_s: 0 },
    score: {
      overall: round(68 + r() * 25),
      qualifier: "GOOD",
      components: [
        { key: "totalDuration", value: null, qualifier: "GOOD", optimal_start: 28800, optimal_end: 32400 },
        { key: "deepPercentage", value: round((deep / durS) * 100), qualifier: "GOOD", optimal_start: 16, optimal_end: 33 },
        { key: "remPercentage", value: round((rem / durS) * 100), qualifier: "EXCELLENT", optimal_start: 21, optimal_end: 31 },
        { key: "lightPercentage", value: round((light / durS) * 100), qualifier: "FAIR", optimal_start: 30, optimal_end: 64 },
        { key: "stress", value: null, qualifier: "FAIR", optimal_start: 0, optimal_end: 15 },
        { key: "awakeCount", value: null, qualifier: "GOOD", optimal_start: 0, optimal_end: 1 },
        { key: "restlessness", value: null, qualifier: "GOOD", optimal_start: 0, optimal_end: 5 },
      ],
    },
    feedback: "POSITIVE_LONG_AND_DEEP",
    averages: {
      hr_bpm: 51,
      spo2_pct: 95,
      spo2_low_pct: 89,
      respiration_brpm: 14,
      respiration_low_brpm: 11,
      respiration_high_brpm: 19,
      stress: 14,
      awake_count: 1,
    },
    hrv: { last_night_avg_ms: 54, baseline_low_ms: 45, baseline_high_ms: 60, status: "BALANCED" },
    series: { hr_bpm: hr, hrv_ms: hrv, body_battery: bb },
  };
}

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: unknown; isError?: boolean };
const ok = (data: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });

/** Fake tool handlers the harness uses in place of the server. */
export const tools: Record<string, (args: any) => ToolResult> = {
  garmin_trends_get: (a) => ok(trends(a)),
  garmin_daily_overview: () => ok({ date: FIXTURE_TODAY, flags: [] }),
  garmin_activity_get: (a) => ok(activity(a.activity_id)),
  garmin_activity_streams_get: (a) => ok(streams(a)),
  garmin_ui_streams_page: (a) => ok(streamsPage(a)),
  garmin_sleep_get: (a) =>
    a.date > FIXTURE_TODAY
      ? { content: [{ type: "text", text: "NOT_FOUND: no sleep recorded for that night yet." }], isError: true }
      : ok(sleepNight(a.date)),
};
