import type { ActivityResult, StreamsResult } from "../../../src/apps/contract.ts";
import { fmtDuration, fmtPace, paceSecPerKm } from "../shared/format.ts";

export type XMode = "time" | "distance";
export type Window = { start: number; end: number };

export function isActivityResult(v: unknown): v is ActivityResult {
  return !!v && typeof v === "object" && "activity" in v;
}
export function isStreamsResult(v: unknown): v is StreamsResult {
  return !!v && typeof v === "object" && Array.isArray((v as StreamsResult).t_s);
}

export const usesPace = (typeKey: string) => /run|walk|hik/i.test(typeKey);

export const typeLabel = (typeKey: string) => {
  const s = typeKey.replace(/_/g, " ").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : "Activity";
};

export function fmtStart(startLocal: string): string {
  const d = new Date(startLocal);
  if (Number.isNaN(d.getTime())) return startLocal;
  return d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export const fmtSpeed = (mps: number | null | undefined) => (mps == null ? "–" : `${(mps * 3.6).toFixed(1)} km/h`);
export const fmtPaceOrSpeed = (mps: number | null | undefined, pace: boolean) => (pace ? fmtPace(paceSecPerKm(mps)) : fmtSpeed(mps));
export const fmtWindow = (w: Window) => `${fmtDuration(w.start)}–${fmtDuration(w.end)}`;

const hasValues = (a: (number | null)[] | undefined): a is (number | null)[] => !!a && a.some((v) => v != null);

export function hasDistance(s: StreamsResult): boolean {
  return hasValues(s.distance_m);
}

// uPlot needs a non-null, non-decreasing x; carry the last distance over gaps.
export function distanceKm(s: StreamsResult): number[] {
  let last = 0;
  return s.t_s.map((_, i) => {
    const v = s.distance_m?.[i];
    if (v != null && v >= last) last = v;
    return last / 1000;
  });
}

export function xValues(s: StreamsResult, mode: XMode): number[] {
  return mode === "distance" ? distanceKm(s) : s.t_s;
}

// Linear interpolation over a non-decreasing xs.
export function interp(xs: number[], ys: number[], x: number): number {
  const n = xs.length;
  if (!n) return x;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[n - 1]!) return ys[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid]! <= x) lo = mid;
    else hi = mid;
  }
  const span = xs[hi]! - xs[lo]!;
  return span === 0 ? ys[lo]! : ys[lo]! + ((x - xs[lo]!) / span) * (ys[hi]! - ys[lo]!);
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function clampedPace(speed: (number | null)[]): { values: (number | null)[]; range: [number, number] } | null {
  const pace = speed.map((v) => paceSecPerKm(v));
  const sorted = pace.filter((v): v is number => v != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const lo = Math.max(60, quantile(sorted, 0.02) * 0.9);
  const hi = Math.min(1800, quantile(sorted, 0.98) * 1.1);
  return { values: pace.map((v) => (v == null ? null : Math.min(hi, Math.max(lo, v)))), range: [lo, hi] };
}

export type MetricKey = "hr" | "pace" | "speed" | "elevation" | "power";
export type Metric = {
  key: MetricKey;
  title: string;
  label: string;
  unit: string;
  color: string;
  fill?: boolean;
  format: (v: number) => string;
  values: (number | null)[];
  yRange?: [number | null, number | null];
};

export function metrics(s: StreamsResult, pace: boolean): Metric[] {
  const out: Metric[] = [];
  if (hasValues(s.hr_bpm))
    out.push({ key: "hr", title: "Heart rate (bpm)", label: "Heart rate", unit: "bpm", color: "--series-8", format: (v) => String(Math.round(v)), values: s.hr_bpm });
  if (hasValues(s.speed_mps)) {
    const p = pace ? clampedPace(s.speed_mps) : null;
    if (p) out.push({ key: "pace", title: "Pace (min/km)", label: "Pace", unit: "", color: "--series-1", format: fmtPace, values: p.values, yRange: p.range });
    else
      out.push({
        key: "speed",
        title: "Speed (km/h)",
        label: "Speed",
        unit: "km/h",
        color: "--series-1",
        format: (v) => v.toFixed(1),
        values: s.speed_mps.map((v) => (v == null ? null : v * 3.6)),
      });
  }
  if (hasValues(s.elevation_m))
    out.push({ key: "elevation", title: "Elevation (m)", label: "Elevation", unit: "m", color: "--series-3", fill: true, format: (v) => String(Math.round(v)), values: s.elevation_m });
  if (hasValues(s.power_w))
    out.push({ key: "power", title: "Power (W)", label: "Power", unit: "W", color: "--series-7", format: (v) => String(Math.round(v)), values: s.power_w });
  return out;
}

function mean(a: (number | null)[] | undefined): number | null {
  const v = (a ?? []).filter((x): x is number => x != null);
  return v.length ? v.reduce((p, c) => p + c, 0) / v.length : null;
}

// A short description of the samples in a window, for model context.
export function windowSummary(s: StreamsResult, w: Window, pace: boolean): string {
  const idx = s.t_s.map((t, i) => (t >= w.start && t <= w.end ? i : -1)).filter((i) => i >= 0);
  const pick = (a?: (number | null)[]) => (a ? idx.map((i) => a[i] ?? null) : undefined);
  const parts: string[] = [];
  const hr = mean(pick(s.hr_bpm));
  if (hr != null) parts.push(`avg HR ${Math.round(hr)} bpm`);
  const dist = pick(s.distance_m)?.filter((v): v is number => v != null);
  if (dist && dist.length > 1) {
    const d = dist[dist.length - 1]! - dist[0]!;
    parts.push(`${(d / 1000).toFixed(2)} km`);
    if (d > 0) parts.push(pace ? `avg pace ${fmtPace((w.end - w.start) / (d / 1000))}` : `avg speed ${fmtSpeed(d / (w.end - w.start))}`);
  }
  const pw = mean(pick(s.power_w));
  if (pw != null) parts.push(`avg power ${Math.round(pw)} W`);
  return parts.join(", ");
}
