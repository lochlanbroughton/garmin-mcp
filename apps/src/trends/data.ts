import type { HardSession, TrendRow, TrendsResult } from "../../../src/apps/contract.ts";
import { dateToEpochSec, fmtDate } from "../shared/format.ts";

export type RangeDays = 7 | 30 | 90;
export const RANGES: RangeDays[] = [7, 30, 90];
export const PRESET: Record<RangeDays, "last_7_days" | "last_30_days" | "last_90_days"> = {
  7: "last_7_days",
  30: "last_30_days",
  90: "last_90_days",
};

type Metric = Exclude<keyof TrendRow, "date">;

export function isTrendsResult(v: unknown): v is TrendsResult {
  return !!v && typeof v === "object" && Array.isArray((v as TrendsResult).rows);
}

// garmin_daily_overview sends rows (last 7 days) without the range fields; fill them from the rows.
export function asTrendsResult(v: unknown): TrendsResult | null {
  if (!isTrendsResult(v)) return null;
  if (typeof v.start_date === "string" && typeof v.end_date === "string") return v;
  if (!v.rows.length) return null;
  const dates = v.rows.map((r) => r.date).sort();
  return {
    ...v,
    start_date: typeof v.start_date === "string" ? v.start_date : dates[0]!,
    end_date: typeof v.end_date === "string" ? v.end_date : dates[dates.length - 1]!,
    metrics: Array.isArray(v.metrics) ? v.metrics : [],
  };
}

export function daysBetween(start: string, end: string): number {
  return Math.round((dateToEpochSec(end) - dateToEpochSec(start)) / 86400) + 1;
}

export function rangeText(r: TrendsResult): string {
  const sameYear = r.start_date.slice(0, 4) === r.end_date.slice(0, 4);
  const start = fmtDate(r.start_date, sameYear ? { month: "short", day: "numeric" } : { dateStyle: "medium" });
  const end = fmtDate(r.end_date, { dateStyle: "medium" });
  return `${start} – ${end}`;
}

export function hasData(r: TrendsResult): boolean {
  const keys: Metric[] = ["hrv_ms", "rhr_bpm", "sleep_score", "body_battery_high", "body_battery_low", "stress_avg"];
  return r.rows.some((row) => keys.some((k) => row[k] != null));
}

export function latest(rows: TrendRow[], key: Metric): { value: number; date: string; index: number } | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const v = rows[i]![key];
    if (v != null) return { value: v, date: rows[i]!.date, index: i };
  }
  return null;
}

/** Mean over the 7 calendar rows ending at `index`, or null with fewer than 3 readings. */
export function avg7(rows: TrendRow[], key: Metric, index: number): number | null {
  const vals = rows
    .slice(Math.max(0, index - 6), index + 1)
    .map((r) => r[key])
    .filter((v): v is number => v != null);
  return vals.length >= 3 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

export function column(rows: TrendRow[], key: Metric): (number | null)[] {
  return rows.map((r) => r[key] ?? null);
}

/** smoothed_7d aligned to rows by date; missing dates become null. */
export function smoothedColumn(r: TrendsResult, key: Metric): (number | null)[] {
  const byDate = new Map((r.smoothed_7d ?? []).map((s) => [s.date, s[key] ?? null]));
  return r.rows.map((row) => byDate.get(row.date) ?? null);
}

export function activityLabel(s: HardSession): string {
  const type = s.type_key.replaceAll("_", " ");
  const nice = type.charAt(0).toUpperCase() + type.slice(1);
  return s.name ? `${nice}: ${s.name}` : nice;
}

/** One entry per date, with every session that day joined; labels are raw user text. */
export function sessionsByDate(r: TrendsResult): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of r.hard_sessions ?? []) {
    const prev = out.get(s.date);
    out.set(s.date, prev ? `${prev}; ${activityLabel(s)}` : activityLabel(s));
  }
  return out;
}
