import type { DailyHeartRateDTO, HrvChartDTO, HrvSummaryDTO, SeriesCell } from "../schemas/generated.ts";
import { toIsoWithOffset } from "../../lib/dates.ts";

/** A `[epochMs, value]` point. */
export type Point = [number, number];

/**
 * Largest-Triangle-Three-Buckets downsampling. Keeps the first and last points and the visually most
 * significant point of each bucket, so peaks and troughs survive. Input must be sorted by x.
 * Returns the input unchanged when it already has `threshold` points or fewer.
 */
export function lttb(data: Point[], threshold: number): Point[] {
  const n = data.length;
  if (threshold >= n || threshold <= 0) return data.slice();
  if (threshold < 3) return [data[0]!, data[n - 1]!].slice(0, threshold);
  const out: Point[] = [data[0]!];
  const every = (n - 2) / (threshold - 2);
  let a = 0;
  for (let i = 0; i < threshold - 2; i++) {
    // Average of the next bucket.
    const nextStart = Math.floor((i + 1) * every) + 1;
    const nextEnd = Math.min(Math.floor((i + 2) * every) + 1, n);
    let avgX = 0;
    let avgY = 0;
    for (let j = nextStart; j < nextEnd; j++) {
      avgX += data[j]![0];
      avgY += data[j]![1];
    }
    const len = Math.max(nextEnd - nextStart, 1);
    avgX /= len;
    avgY /= len;
    // Pick the point in this bucket forming the largest triangle with `a` and the next average.
    const start = Math.floor(i * every) + 1;
    const end = Math.floor((i + 1) * every) + 1;
    const [ax, ay] = data[a]!;
    let maxArea = -1;
    let pick = start;
    for (let j = start; j < end; j++) {
      const area = Math.abs((ax - avgX) * (data[j]![1] - ay) - (ax - data[j]![0]) * (avgY - ay));
      if (area > maxArea) {
        maxArea = area;
        pick = j;
      }
    }
    out.push(data[pick]!);
    a = pick;
  }
  out.push(data[n - 1]!);
  return out;
}

/** Garmin "GMT" timestamps come without a zone (`2026-01-02T03:04:05.0`); read them as UTC epoch ms. */
export function gmtToMs(s: string | null | undefined): number | null {
  if (!s) return null;
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  return Number.isFinite(t) ? t : null;
}

/** GMT timestamp string → ISO 8601 with the profile's offset. */
export function gmtToIso(s: string | null | undefined, tz: string): string | null {
  return toIsoWithOffset(gmtToMs(s), tz);
}

/**
 * Extracts `[ms, value]` points from a Garmin descriptor-described series (`[[epochMs, value, ...]]`).
 * Finds the timestamp and value columns by descriptor key (case-insensitive); falls back to columns 0 and 1
 * when the descriptors are missing or unrecognised. Drops rows with a null/non-numeric value; sorts by time.
 */
export function seriesPoints(
  rows: SeriesCell[][] | null | undefined,
  descriptors: Array<{ index: number | null | undefined; key: string | null | undefined }> | null | undefined,
  valueKey: string,
): Point[] {
  if (!rows?.length) return [];
  const width = Math.max(...rows.map((r) => r.length));
  const find = (k: string) => {
    const d = descriptors?.find((x) => x.key?.toLowerCase() === k.toLowerCase());
    return d && typeof d.index === "number" && d.index >= 0 && d.index < width ? d.index : undefined;
  };
  const ti = find("timestamp") ?? 0;
  let vi = find(valueKey) ?? (ti === 0 ? 1 : 0);
  if (vi === ti) vi = ti === 0 ? 1 : 0;
  const out: Point[] = [];
  for (const r of rows) {
    const t = typeof r[ti] === "number" ? (r[ti] as number) : gmtToMs(typeof r[ti] === "string" ? (r[ti] as string) : null);
    const v = r[vi];
    if (t === null || typeof v !== "number" || !Number.isFinite(v)) continue;
    out.push([t, v]);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

export function normalizeHeartRateDay(d: DailyHeartRateDTO, tz: string, maxPoints: number) {
  const pts = seriesPoints(
    d.heartRateValues,
    d.heartRateValueDescriptors?.map((x) => ({ index: x.index, key: x.key })),
    "heartrate",
  );
  const series = lttb(pts, maxPoints);
  return {
    date: d.calendarDate ?? null,
    resting_hr_bpm: d.restingHeartRate ?? null,
    min_hr_bpm: d.minHeartRate ?? null,
    max_hr_bpm: d.maxHeartRate ?? null,
    resting_hr_7d_avg_bpm: d.lastSevenDaysAvgRestingHeartRate ?? null,
    high_alert_threshold_bpm: d.abnormalHrThresholdValue ?? null,
    low_alert_threshold_bpm: d.lowAbnormalHrThresholdValue ?? null,
    abnormal_readings: d.abnormalHRValuesArray?.length ?? 0,
    start: gmtToIso(d.startTimestampGMT, tz),
    end: gmtToIso(d.endTimestampGMT, tz),
    points_total: pts.length,
    points_returned: series.length,
    series,
  };
}

export function normalizeHrvSummary(s: HrvSummaryDTO) {
  return {
    date: s.calendarDate ?? null,
    last_night_avg_ms: s.lastNightAvg ?? null,
    last_night_5min_high_ms: s.lastNight5MinHigh ?? null,
    weekly_avg_ms: s.weeklyAvg ?? null,
    baseline: s.baseline
      ? {
          low_upper_ms: s.baseline.lowUpper ?? null,
          balanced_low_ms: s.baseline.balancedLow ?? null,
          balanced_upper_ms: s.baseline.balancedUpper ?? null,
          marker_value: s.baseline.markerValue ?? null,
        }
      : null,
    status: s.status ?? null,
    feedback_phrase: s.feedbackPhrase ?? null,
  };
}

export function normalizeHrvNight(d: HrvChartDTO, tz: string, includeReadings: boolean, maxPoints: number) {
  const base = {
    ...normalizeHrvSummary(d.hrvSummary ?? {}),
    sleep_start: gmtToIso(d.sleepStartTimestampGMT, tz),
    sleep_end: gmtToIso(d.sleepEndTimestampGMT, tz),
  };
  if (!includeReadings) return { ...base, readings_count: d.hrvReadings?.length ?? 0 };
  const pts: Point[] = [];
  for (const r of d.hrvReadings ?? []) {
    const t = gmtToMs(r.readingTimeGMT);
    if (t !== null && typeof r.hrvValue === "number") pts.push([t, r.hrvValue]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  return { ...base, readings_count: pts.length, readings: lttb(pts, maxPoints) };
}
