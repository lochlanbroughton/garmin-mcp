import type { ResponseOf } from "../endpoints.ts";
import type { SleepNightResult } from "../../apps/contract.ts";
import { toIsoWithOffset } from "../../lib/dates.ts";

type DailySleep = ResponseOf<"sleep.daily">;
type Point = [number, number | null];

/** Garmin "GMT" timestamp strings have no offset ("2026-01-02T03:04:05.0"); read them as UTC. */
export function parseGmt(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`);
  return Number.isFinite(t) ? t : null;
}

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Reads a columnar Garmin series (`[[ts, value, ...], ...]` + descriptors) into `[epoch_ms, value]` points.
 * Descriptor keys name the columns; falls back to columns 0/1 when descriptors are missing.
 */
export function columnarSeries(
  rows: ReadonlyArray<ReadonlyArray<unknown>> | null | undefined,
  descriptors: Array<{ index?: number | null; key?: string | null }> | null | undefined,
  valueKey: string,
): Point[] {
  if (!rows?.length) return [];
  const idx = (k: string, dflt: number) => {
    const d = descriptors?.find((x) => x.key?.toLowerCase() === k.toLowerCase());
    return typeof d?.index === "number" ? d.index : dflt;
  };
  const ti = idx("timestamp", 0);
  const vi = idx(valueKey, 1);
  const out: Point[] = [];
  for (const r of rows) {
    const rawT = r[ti];
    const t = typeof rawT === "number" ? rawT : typeof rawT === "string" ? parseGmt(rawT) : null;
    if (t === null) continue;
    out.push([t, n(r[vi])]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Keeps points inside [start, end] (inclusive). */
export function within(points: Point[], start: number | null, end: number | null): Point[] {
  if (start === null || end === null) return points;
  return points.filter(([t]) => t >= start && t <= end);
}

/** Bucket-average downsampling to at most `max` points (keeps nulls as gaps when a bucket has no values). */
export function downsample(points: Point[], max = 300): Point[] {
  if (points.length <= max) return points;
  const size = points.length / max;
  const out: Point[] = [];
  for (let b = 0; b < max; b++) {
    const slice = points.slice(Math.floor(b * size), Math.floor((b + 1) * size));
    if (!slice.length) continue;
    const vals = slice.map((p) => p[1]).filter((v): v is number => v !== null);
    const t = slice[Math.floor(slice.length / 2)]![0];
    out.push([t, vals.length ? Math.round((vals.reduce((a, c) => a + c, 0) / vals.length) * 10) / 10 : null]);
  }
  return out;
}

export function sleepWindow(s: DailySleep): { start: number | null; end: number | null } {
  return { start: n(s?.sleepStartTimestampGMT), end: n(s?.sleepEndTimestampGMT) };
}

export function hasSleep(s: DailySleep | null | undefined): boolean {
  return !!s && (n(s.sleepTimeSeconds) !== null || n(s.sleepStartTimestampGMT) !== null);
}

const COMPONENT_ORDER = [
  "totalDuration",
  "stress",
  "awakeCount",
  "remPercentage",
  "lightPercentage",
  "deepPercentage",
  "restlessness",
];

export function sleepScore(s: DailySleep): SleepNightResult["score"] {
  const scores = s?.sleepScores;
  if (!scores) return null;
  const overall = scores.overall;
  const keys = Object.keys(scores)
    .filter((k) => k !== "overall")
    .sort((a, b) => {
      const ia = COMPONENT_ORDER.indexOf(a);
      const ib = COMPONENT_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  return {
    overall: n(overall?.value),
    qualifier: overall?.qualifierKey ?? null,
    components: keys.map((key) => {
      const c = scores[key]!;
      return {
        key,
        value: n(c.value),
        qualifier: c.qualifierKey ?? null,
        optimal_start: n(c.optimalStart),
        optimal_end: n(c.optimalEnd),
      };
    }),
  };
}

/** The parts of the night that come from dailySleep alone (series and HRV are added by the tool). */
export function nightBase(date: string, s: DailySleep | null, tz: string): Omit<SleepNightResult, "series" | "hrv"> {
  const start = s ? n(s.sleepStartTimestampGMT) : null;
  const end = s ? n(s.sleepEndTimestampGMT) : null;
  const feedback = s?.sleepScoreFeedback && s.sleepScoreFeedback !== "NONE" ? s.sleepScoreFeedback : null;
  return {
    view: "night",
    date,
    sleep_start: toIsoWithOffset(start, tz),
    sleep_end: toIsoWithOffset(end, tz),
    sleep_start_ms: start,
    sleep_end_ms: end,
    duration_s: s ? n(s.sleepTimeSeconds) : null,
    stages: {
      deep_s: s ? n(s.deepSleepSeconds) : null,
      light_s: s ? n(s.lightSleepSeconds) : null,
      rem_s: s ? n(s.remSleepSeconds) : null,
      awake_s: s ? n(s.awakeSleepSeconds) : null,
      unmeasurable_s: s ? n(s.unmeasurableSleepSeconds) : null,
    },
    score: s ? sleepScore(s) : null,
    feedback,
    averages: {
      hr_bpm: n(s?.avgHeartRate),
      spo2_pct: n(s?.averageSpO2Value),
      spo2_low_pct: n(s?.lowestSpO2Value),
      respiration_brpm: n(s?.averageRespirationValue),
      respiration_low_brpm: n(s?.lowestRespirationValue),
      respiration_high_brpm: n(s?.highestRespirationValue),
      stress: n(s?.avgSleepStress),
      awake_count: n(s?.awakeCount),
    },
  };
}

/** Extra night context beyond the app contract (kept small). */
export function nightExtras(s: DailySleep | null) {
  if (!s) return {};
  return {
    nap_s: n(s.napTimeSeconds),
    insight: s.sleepScoreInsight && s.sleepScoreInsight !== "NONE" ? s.sleepScoreInsight : null,
    sleep_need_min: n(s.sleepNeed?.actual),
    breathing_disruption: s.breathingDisruptionSeverity ?? null,
    window_confirmation: s.sleepWindowConfirmationType ?? null,
  };
}

export function hrvSummary(h: ResponseOf<"hrv.daily"> | null | undefined): NonNullable<SleepNightResult["hrv"]> | null {
  const sum = h?.hrvSummary;
  if (!sum) return null;
  return {
    last_night_avg_ms: n(sum.lastNightAvg),
    baseline_low_ms: n(sum.baseline?.balancedLow),
    baseline_high_ms: n(sum.baseline?.balancedUpper),
    status: sum.status ?? null,
  };
}

export function hrvPoints(h: ResponseOf<"hrv.daily"> | null | undefined): Point[] {
  const out: Point[] = [];
  for (const r of h?.hrvReadings ?? []) {
    const t = parseGmt(r.readingTimeGMT);
    if (t !== null) out.push([t, n(r.hrvValue)]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

export function heartRatePoints(d: ResponseOf<"heartRate.daily"> | null | undefined): Point[] {
  return columnarSeries(d?.heartRateValues, d?.heartRateValueDescriptors, "heartrate");
}

export function bodyBatteryPoints(reports: ResponseOf<"bodyBattery.daily"> | null | undefined): Point[] {
  const out: Point[] = [];
  for (const r of reports ?? []) {
    const desc = r.bodyBatteryValueDescriptorDTOList?.map((x) => ({ index: x.bodyBatteryValueDescriptorIndex, key: x.bodyBatteryValueDescriptorKey }));
    out.push(...columnarSeries(r.bodyBatteryValuesArray, desc, "bodyBatteryLevel"));
  }
  // Adjacent daily reports can overlap; keep one point per timestamp.
  const seen = new Set<number>();
  return out.filter(([t]) => (seen.has(t) ? false : (seen.add(t), true))).sort((a, b) => a[0] - b[0]);
}

/** One row of the range view. */
export function rangeRow(s: DailySleep, tz: string) {
  return {
    date: s.calendarDate ?? "",
    sleep_start: toIsoWithOffset(n(s.sleepStartTimestampGMT), tz),
    sleep_end: toIsoWithOffset(n(s.sleepEndTimestampGMT), tz),
    duration_s: n(s.sleepTimeSeconds),
    deep_s: n(s.deepSleepSeconds),
    light_s: n(s.lightSleepSeconds),
    rem_s: n(s.remSleepSeconds),
    awake_s: n(s.awakeSleepSeconds),
    score: n(s.sleepScores?.overall?.value),
    qualifier: s.sleepScores?.overall?.qualifierKey ?? null,
    avg_hr_bpm: n(s.avgHeartRate),
    avg_spo2_pct: n(s.averageSpO2Value),
    avg_respiration_brpm: n(s.averageRespirationValue),
    avg_stress: n(s.avgSleepStress),
    awake_count: n(s.awakeCount),
    nap_s: n(s.napTimeSeconds),
  };
}

export type SleepRangeRow = ReturnType<typeof rangeRow>;

export function mean(values: Array<number | null | undefined>): number | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? Math.round((v.reduce((a, c) => a + c, 0) / v.length) * 10) / 10 : null;
}
