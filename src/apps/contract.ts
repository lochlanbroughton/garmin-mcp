// The structuredContent the MCP Apps read, and the inputs they send when they call tools.
// The server's tool output schemas must produce these shapes; the apps import only types from here.
import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const num = z.number().nullable();
const userText = z.string().max(500);

// ---------- A2 trends: garmin_trends_get ----------

export const TREND_METRICS = [
  "sleep_score",
  "sleep_duration_h",
  "hrv_ms",
  "rhr_bpm",
  "body_battery_high",
  "body_battery_low",
  "stress_avg",
  "steps",
  "weight_kg",
  "vo2max",
] as const;
export const TrendMetric = z.enum(TREND_METRICS);
export type TrendMetric = z.infer<typeof TrendMetric>;

export const TrendsInput = z.object({
  start_date: date.optional(),
  end_date: date.optional(),
  preset: z.enum(["last_7_days", "last_30_days", "last_90_days"]).optional(),
  metrics: z.array(TrendMetric).optional(),
});
export type TrendsInput = z.infer<typeof TrendsInput>;

export const TrendRow = z.object({
  date,
  sleep_score: num.optional(),
  sleep_duration_h: num.optional(),
  hrv_ms: num.optional(),
  hrv_baseline_low: num.optional(),
  hrv_baseline_high: num.optional(),
  rhr_bpm: num.optional(),
  body_battery_high: num.optional(),
  body_battery_low: num.optional(),
  stress_avg: num.optional(),
  steps: num.optional(),
  weight_kg: num.optional(),
  vo2max: num.optional(),
});
export type TrendRow = z.infer<typeof TrendRow>;

export const HardSession = z.object({
  date,
  activity_id: z.number(),
  type_key: z.string(),
  name: userText.nullable(),
  duration_s: z.number(),
  aerobic_te: num.optional(),
  anaerobic_te: num.optional(),
});
export type HardSession = z.infer<typeof HardSession>;

export const TrendsResult = z.object({
  start_date: date,
  end_date: date,
  clamped: z.string().optional(),
  metrics: z.array(TrendMetric),
  rows: z.array(TrendRow),
  smoothed_7d: z.array(TrendRow).optional(),
  baselines: z.record(z.string(), z.object({ mean: z.number(), sd: z.number().optional() })).optional(),
  hard_sessions: z.array(HardSession).optional(),
});
export type TrendsResult = z.infer<typeof TrendsResult>;

// ---------- A1 activity viewer: garmin_activity_get, garmin_activity_streams_get, garmin_ui_streams_page ----------

export const ActivitySummary = z.object({
  id: z.number(),
  name: userText.nullable(),
  type_key: z.string(),
  start_local: z.string(),
  duration_s: z.number(),
  moving_duration_s: num.optional(),
  distance_m: num.optional(),
  elevation_gain_m: num.optional(),
  elevation_loss_m: num.optional(),
  avg_hr_bpm: num.optional(),
  max_hr_bpm: num.optional(),
  avg_speed_mps: num.optional(),
  max_speed_mps: num.optional(),
  avg_power_w: num.optional(),
  avg_cadence: num.optional(),
  calories: num.optional(),
  aerobic_te: num.optional(),
  anaerobic_te: num.optional(),
});
export type ActivitySummary = z.infer<typeof ActivitySummary>;

export const Lap = z.object({
  index: z.number(),
  start_s: z.number(),
  duration_s: z.number(),
  distance_m: num.optional(),
  avg_hr_bpm: num.optional(),
  max_hr_bpm: num.optional(),
  avg_speed_mps: num.optional(),
  avg_power_w: num.optional(),
  elevation_gain_m: num.optional(),
});
export type Lap = z.infer<typeof Lap>;

export const ZoneTime = z.object({ zone: z.number(), low: z.number(), high: z.number().nullable(), seconds: z.number() });
export type ZoneTime = z.infer<typeof ZoneTime>;

export const ActivityResult = z.object({
  activity: ActivitySummary,
  laps: z.array(Lap).optional(),
  hr_zones: z.array(ZoneTime).optional(),
  power_zones: z.array(ZoneTime).optional(),
});
export type ActivityResult = z.infer<typeof ActivityResult>;

export const STREAM_KEYS = ["hr", "speed", "pace", "power", "cadence", "elevation", "temperature", "latlng"] as const;
export const StreamKey = z.enum(STREAM_KEYS);

export const StreamsInput = z.object({
  activity_id: z.number(),
  streams: z.array(StreamKey).optional(),
  max_points: z.number().int().min(10).max(5000).optional(),
});
export type StreamsInput = z.infer<typeof StreamsInput>;

// App-only (visibility ["app"]): full resolution for a zoomed window.
export const StreamsPageInput = z.object({
  activity_id: z.number(),
  start_s: z.number().min(0),
  end_s: z.number().positive(),
  max_points: z.number().int().min(10).max(5000).optional(),
});
export type StreamsPageInput = z.infer<typeof StreamsPageInput>;

// Columnar, one entry per sample, all arrays the same length as t_s.
const series = z.array(z.number().nullable());
export const StreamsResult = z.object({
  activity_id: z.number(),
  downsampled: z.boolean(),
  start_s: z.number(),
  end_s: z.number(),
  t_s: z.array(z.number()),
  distance_m: series.optional(),
  hr_bpm: series.optional(),
  speed_mps: series.optional(),
  power_w: series.optional(),
  cadence: series.optional(),
  elevation_m: series.optional(),
  temperature_c: series.optional(),
  lat: series.optional(),
  lon: series.optional(),
});
export type StreamsResult = z.infer<typeof StreamsResult>;

// ---------- A3 sleep: garmin_sleep_get (view "night") ----------
// The Personal API has no per-epoch sleep stages, so the night is stage totals plus intraday overlays.

export const SleepInput = z.object({
  view: z.literal("night"),
  date: date,
  include: z.array(z.enum(["stages", "hr", "hrv", "spo2", "respiration", "movement"])).optional(),
});
export type SleepInput = z.infer<typeof SleepInput>;

const point = z.tuple([z.number(), z.number().nullable()]); // [epoch ms, value]

export const SleepScoreComponent = z.object({
  key: z.string(),
  value: num.optional(),
  qualifier: z.string().nullable(),
  optimal_start: num.optional(),
  optimal_end: num.optional(),
});

export const SleepNightResult = z.object({
  view: z.literal("night"),
  date,
  sleep_start: z.string().nullable(),
  sleep_end: z.string().nullable(),
  sleep_start_ms: z.number().nullable(),
  sleep_end_ms: z.number().nullable(),
  duration_s: z.number().nullable(),
  stages: z.object({ deep_s: num, light_s: num, rem_s: num, awake_s: num, unmeasurable_s: num.optional() }),
  score: z
    .object({ overall: num, qualifier: z.string().nullable(), components: z.array(SleepScoreComponent) })
    .nullable(),
  feedback: z.string().nullable().optional(),
  averages: z.object({
    hr_bpm: num.optional(),
    spo2_pct: num.optional(),
    spo2_low_pct: num.optional(),
    respiration_brpm: num.optional(),
    respiration_low_brpm: num.optional(),
    respiration_high_brpm: num.optional(),
    stress: num.optional(),
    awake_count: num.optional(),
  }),
  hrv: z
    .object({ last_night_avg_ms: num, baseline_low_ms: num, baseline_high_ms: num, status: z.string().nullable() })
    .nullable()
    .optional(),
  series: z.object({
    hr_bpm: z.array(point).optional(),
    hrv_ms: z.array(point).optional(),
    body_battery: z.array(point).optional(),
  }),
});
export type SleepNightResult = z.infer<typeof SleepNightResult>;

// ---------- registration ----------

export const APPS = {
  trends: { uri: "ui://garmin/trends", file: "trends.html", tools: ["garmin_trends_get", "garmin_daily_overview"] },
  activity: {
    uri: "ui://garmin/activity",
    file: "activity.html",
    tools: ["garmin_activity_get", "garmin_activity_streams_get", "garmin_ui_streams_page"],
  },
  sleep: { uri: "ui://garmin/sleep", file: "sleep.html", tools: ["garmin_sleep_get"] },
} as const;
export type AppName = keyof typeof APPS;
