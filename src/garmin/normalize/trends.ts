// Small, pure extractors used by the composite tools (trends, daily overview, training overview).
// They take parsed Garmin responses and return plain per-day values; no I/O except `fetchActivities`.
import type { TrendMetric, TrendRow, HardSession } from "../../apps/contract.ts";
import type { GarminService } from "../service.ts";
import type { ResponseOf } from "../endpoints.ts";
import { addDays, type Ymd } from "../../lib/dates.ts";
import { userText } from "../../lib/untrusted.ts";

type DailySummaryV2 = NonNullable<ResponseOf<"summary.daily">["data"]>[number];
type DailySleep = ResponseOf<"sleep.daily">;
type HrvSummary = NonNullable<NonNullable<ResponseOf<"hrv.range">>["hrvSummaries"]>[number];
type DateWeight = ResponseOf<"weight.all">[number];
type MaxMet = ResponseOf<"vo2max.daily">[number];
export type Activity = ResponseOf<"activities.search">[number];

export type DayValues = Partial<Omit<TrendRow, "date">>;

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
export const round = (v: number | null | undefined, dp = 2): number | null =>
  v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp;
const ymd = (s: string | null | undefined): Ymd | null => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

function put(out: Map<Ymd, DayValues>, date: Ymd | null, values: DayValues) {
  if (!date) return;
  const cur = out.get(date) ?? {};
  for (const [k, v] of Object.entries(values)) if (v !== null && v !== undefined) (cur as Record<string, unknown>)[k] = v;
  out.set(date, cur);
}

/** v2/dailysummaries: RHR, steps, average stress, body battery high/low. */
export function fromDailySummaries(list: DailySummaryV2[] | null | undefined): Map<Ymd, DayValues> {
  const out = new Map<Ymd, DayValues>();
  for (const d of list ?? []) {
    put(out, ymd(d.calendarDate), {
      rhr_bpm: n(d.heartRate?.restingValue),
      steps: n(d.movement?.steps?.value),
      stress_avg: n(d.stress?.avgLevel),
      body_battery_high: n(d.bodyBattery?.maxValue),
      body_battery_low: n(d.bodyBattery?.minValue),
    });
  }
  return out;
}

/** Overall sleep score (0–100) from a dailySleep object. */
export function sleepScore(s: DailySleep | null | undefined): number | null {
  return n(s?.sleepScores?.overall?.value);
}

/** dailySleepSummariesByDate: sleep score and hours slept (naps excluded). */
export function fromSleepSummaries(list: DailySleep[] | null | undefined): Map<Ymd, DayValues> {
  const out = new Map<Ymd, DayValues>();
  for (const s of list ?? []) {
    const secs = n(s.sleepTimeSeconds);
    put(out, ymd(s.calendarDate), { sleep_score: sleepScore(s), sleep_duration_h: secs === null ? null : round(secs / 3600) });
  }
  return out;
}

/** HRV last-night average plus the "balanced" baseline band. */
export function fromHrvSummaries(list: HrvSummary[] | null | undefined): Map<Ymd, DayValues> {
  const out = new Map<Ymd, DayValues>();
  for (const h of list ?? []) {
    put(out, ymd(h.calendarDate), {
      hrv_ms: n(h.lastNightAvg),
      hrv_baseline_low: n(h.baseline?.balancedLow),
      hrv_baseline_high: n(h.baseline?.balancedUpper),
    });
  }
  return out;
}

/** Garmin's weight endpoints send grams despite the spec saying kg; anything over 500 is treated as grams. */
export function toKg(v: number | null | undefined): number | null {
  const x = n(v);
  if (x === null) return null;
  return round(x > 500 ? x / 1000 : x);
}

/** weight/all: the latest entry of each day, in kg. */
export function fromWeights(list: DateWeight[] | null | undefined): Map<Ymd, DayValues> {
  const latest = new Map<Ymd, { t: number; kg: number | null }>();
  for (const w of list ?? []) {
    const date = ymd(w.calendarDate);
    if (!date) continue;
    const t = n(w.timestampGMT) ?? n(w.date) ?? 0;
    const prev = latest.get(date);
    if (!prev || t >= prev.t) latest.set(date, { t, kg: toKg(w.weight) });
  }
  const out = new Map<Ymd, DayValues>();
  for (const [d, v] of latest) put(out, d, { weight_kg: v.kg });
  return out;
}

/** maxmet/daily: the generic (running/walking) VO2max, falling back to cycling. */
export function fromVo2max(list: MaxMet[] | null | undefined): Map<Ymd, DayValues> {
  const out = new Map<Ymd, DayValues>();
  for (const m of list ?? []) {
    const src = m.generic ?? m.cycling ?? null;
    if (!src) continue;
    put(out, ymd(src.calendarDate), { vo2max: round(n(src.vo2MaxPreciseValue) ?? n(src.vo2MaxValue), 1) });
  }
  return out;
}

/** Merges per-day maps into one row per day, keeping only the requested metrics (and the HRV band with hrv_ms). */
export function buildRows(days: Ymd[], metrics: readonly TrendMetric[], sources: Array<Map<Ymd, DayValues>>): TrendRow[] {
  const keys = new Set<string>(metrics);
  if (keys.has("hrv_ms")) {
    keys.add("hrv_baseline_low");
    keys.add("hrv_baseline_high");
  }
  return days.map((date) => {
    const row: Record<string, unknown> = { date };
    for (const k of keys) row[k] = null;
    for (const src of sources) {
      const v = src.get(date);
      if (!v) continue;
      for (const [k, val] of Object.entries(v)) if (keys.has(k) && val !== null && val !== undefined) row[k] = val;
    }
    return row as TrendRow;
  });
}

/** Trailing 7-day mean (over the days with data) for each metric. */
export function smooth7(rows: TrendRow[], metrics: readonly TrendMetric[]): TrendRow[] {
  return rows.map((row, i) => {
    const out: Record<string, unknown> = { date: row.date };
    for (const m of metrics) {
      const vals = rows
        .slice(Math.max(0, i - 6), i + 1)
        .map((r) => r[m])
        .filter((v): v is number => typeof v === "number");
      out[m] = vals.length ? round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    }
    return out as TrendRow;
  });
}

/** Mean and sample SD per metric over the rows that have data. */
export function baselines(rows: TrendRow[], metrics: readonly TrendMetric[]): Record<string, { mean: number; sd?: number }> {
  const out: Record<string, { mean: number; sd?: number }> = {};
  for (const m of metrics) {
    const vals = rows.map((r) => r[m]).filter((v): v is number => typeof v === "number");
    if (!vals.length) continue;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const entry: { mean: number; sd?: number } = { mean: round(mean)! };
    if (vals.length > 1) entry.sd = round(Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / (vals.length - 1)))!;
    out[m] = entry;
  }
  return out;
}

export const activityDate = (a: Activity): Ymd | null => ymd(a.startTimeLocal);
export const typeKey = (a: Activity): string => a.activityType?.typeKey ?? "unknown";

/** Hard session: aerobic TE ≥ 3.5, anaerobic TE ≥ 2.0, or 90 min or longer. */
export function isHard(a: Activity): boolean {
  return (n(a.aerobicTrainingEffect) ?? 0) >= 3.5 || (n(a.anaerobicTrainingEffect) ?? 0) >= 2.0 || (n(a.duration) ?? 0) >= 90 * 60;
}

export function hardSessions(list: Activity[]): HardSession[] {
  const out: HardSession[] = [];
  for (const a of list) {
    const date = activityDate(a);
    if (!date || typeof a.activityId !== "number" || !isHard(a)) continue;
    out.push({
      date,
      activity_id: a.activityId,
      type_key: typeKey(a),
      name: userText(a.activityName),
      duration_s: Math.round(n(a.duration) ?? 0),
      aerobic_te: n(a.aerobicTrainingEffect),
      anaerobic_te: n(a.anaerobicTrainingEffect),
    });
  }
  return out.sort((x, y) => x.date.localeCompare(y.date));
}

/** Compact activity for overviews. */
export function compactActivity(a: Activity) {
  return {
    activity_id: a.activityId ?? 0,
    date: activityDate(a),
    start_local: a.startTimeLocal ?? null,
    type_key: typeKey(a),
    name: userText(a.activityName),
    duration_s: round(n(a.duration), 0),
    distance_m: round(n(a.distance), 0),
    avg_hr_bpm: n(a.averageHR),
    aerobic_te: n(a.aerobicTrainingEffect),
    anaerobic_te: n(a.anaerobicTrainingEffect),
  };
}

const PAGE = 100;

/**
 * Pages activities/search (100 per page) over [start, end] until a short page or `maxPages`.
 * `truncated` is true when the page cap was hit and more activities may exist.
 */
export async function fetchActivities(
  garmin: GarminService,
  start: Ymd,
  end: Ymd,
  maxPages = 5,
): Promise<{ activities: Activity[]; truncated: boolean }> {
  const activities: Activity[] = [];
  for (let page = 0; page < maxPages; page++) {
    const list = (await garmin.get("activities.search", { startDate: start, endDate: end, start: page * PAGE, limit: PAGE })) ?? [];
    activities.push(...list);
    if (list.length < PAGE) return { activities, truncated: false };
  }
  return { activities, truncated: true };
}

/** ISO 8601 week (e.g. "2026-W49") and its Monday. */
export function isoWeek(d: Ymd): { week: string; week_start: Ymd } {
  const t = new Date(`${d}T00:00:00Z`);
  const dow = (t.getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(d, -dow);
  const thursday = new Date(`${addDays(monday, 3)}T00:00:00Z`);
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / 86_400_000 / 7) + 1;
  return { week: `${year}-W${String(week).padStart(2, "0")}`, week_start: monday };
}

/** Acute:chronic check on training duration: last 7 days vs the weekly average of the 28 days before. */
export function loadCheck(list: Activity[], end: Ymd) {
  const acuteStart = addDays(end, -6);
  const chronicStart = addDays(end, -34);
  let acute = 0;
  let chronic = 0;
  let chronicCount = 0;
  for (const a of list) {
    const d = activityDate(a);
    const dur = n(a.duration) ?? 0;
    if (!d || d > end) continue;
    if (d >= acuteStart) acute += dur;
    else if (d >= chronicStart) {
      chronic += dur;
      chronicCount++;
    }
  }
  const chronicWeekly = chronic / 4;
  const ratio = chronicWeekly > 0 ? round(acute / chronicWeekly) : null;
  let flag: "insufficient_data" | "low" | "ok" | "high" | "very_high";
  let message: string;
  if (ratio === null || chronicCount < 2) {
    flag = "insufficient_data";
    message = "Not enough training in the 28 days before the last week to compare load.";
  } else if (ratio < 0.8) {
    flag = "low";
    message = "The last 7 days were lighter than your recent weekly average (a recovery week or a break).";
  } else if (ratio <= 1.3) {
    flag = "ok";
    message = "The last 7 days are in line with your recent weekly average.";
  } else if (ratio <= 1.5) {
    flag = "high";
    message = "The last 7 days were noticeably heavier than your recent weekly average; watch recovery.";
  } else {
    flag = "very_high";
    message = "The last 7 days were much heavier than your recent weekly average (a sharp spike); injury and fatigue risk is higher.";
  }
  return {
    basis: "duration" as const,
    acute_7d_duration_s: Math.round(acute),
    chronic_weekly_avg_duration_s: Math.round(chronicWeekly),
    ratio,
    flag,
    message,
  };
}
