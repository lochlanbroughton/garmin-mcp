import type uPlot from "uplot";
import type { SleepNightResult } from "../../../src/apps/contract.ts";
import type { ChartSeries } from "../shared/garmin-chart.ts";
import { fmtHoursMinutes } from "../shared/format.ts";

export type Stage = { key: "deep" | "light" | "rem" | "awake" | "unmeasurable"; label: string; color: string; seconds: number; pct: number };

const STAGES = [
  { key: "deep", label: "Deep", color: "--series-7", field: "deep_s" },
  { key: "light", label: "Light", color: "--series-1", field: "light_s" },
  { key: "rem", label: "REM", color: "--series-5", field: "rem_s" },
  { key: "awake", label: "Awake", color: "--series-2", field: "awake_s" },
  { key: "unmeasurable", label: "Unmeasurable", color: "--stage-unmeasurable", field: "unmeasurable_s" },
] as const;

export function stageSegments(n: SleepNightResult): Stage[] {
  const present = STAGES.map((s) => ({ ...s, seconds: n.stages[s.field] ?? null })).filter(
    (s) => s.seconds != null && (s.key !== "unmeasurable" || s.seconds > 0),
  );
  const total = present.reduce((sum, s) => sum + (s.seconds ?? 0), 0);
  if (total <= 0) return [];
  return present.map(({ key, label, color, seconds }) => ({ key, label, color, seconds: seconds!, pct: (seconds! / total) * 100 }));
}

export function totalSleepSeconds(n: SleepNightResult): number | null {
  const { deep_s, light_s, rem_s } = n.stages;
  if (deep_s != null && light_s != null && rem_s != null) return deep_s + light_s + rem_s;
  return n.duration_s;
}

export const fmtPct = (pct: number) => `${Math.round(pct)}%`;

export function fmtClock(ms: number | null | undefined): string {
  if (ms == null) return "–";
  return new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function humanize(text: string | null | undefined): string {
  if (!text) return "–";
  const words = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .toLowerCase()
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type Status = "good" | "warning" | "serious" | "critical" | "neutral";

export function qualifierStatus(q: string | null | undefined): Status {
  switch ((q ?? "").toUpperCase()) {
    case "EXCELLENT":
    case "GOOD":
    case "BALANCED":
      return "good";
    case "FAIR":
    case "UNBALANCED":
      return "warning";
    case "LOW":
      return "serious";
    case "POOR":
      return "critical";
    default:
      return "neutral";
  }
}

export function stageLabel(stages: Stage[]): string {
  if (!stages.length) return "Sleep stages: no stage data for this night.";
  return `Sleep stages: ${stages.map((s) => `${s.label} ${fmtHoursMinutes(s.seconds)} (${fmtPct(s.pct)})`).join(", ")}.`;
}

export function nightSummary(n: SleepNightResult): string {
  const parts = [`Sleep for the night ending ${n.date}: ${fmtHoursMinutes(totalSleepSeconds(n))} asleep`];
  if (n.sleep_start_ms != null && n.sleep_end_ms != null) parts.push(`from ${fmtClock(n.sleep_start_ms)} to ${fmtClock(n.sleep_end_ms)}`);
  let text = parts.join(" ");
  if (n.score?.overall != null) text += `; score ${n.score.overall}${n.score.qualifier ? ` (${humanize(n.score.qualifier)})` : ""}`;
  const stages = stageSegments(n);
  if (stages.length) text += `; ${stages.map((s) => `${s.key === "rem" ? "REM" : s.label.toLowerCase()} ${fmtHoursMinutes(s.seconds)}`).join(", ")}`;
  if (n.hrv?.last_night_avg_ms != null) {
    text += `; HRV ${n.hrv.last_night_avg_ms} ms`;
    if (n.hrv.baseline_low_ms != null && n.hrv.baseline_high_ms != null) text += ` (baseline ${n.hrv.baseline_low_ms}–${n.hrv.baseline_high_ms} ms)`;
  }
  return `${text}.`;
}

export type Overlay = "hr" | "hrv" | "bb";

export const OVERLAYS: { value: Overlay; short: string; label: string; unit: string; field: keyof SleepNightResult["series"]; color: string; yRange?: [number | null, number | null] }[] = [
  { value: "hr", short: "HR", label: "Heart rate", unit: "bpm", field: "hr_bpm", color: "--series-8" },
  { value: "hrv", short: "HRV", label: "HRV", unit: "ms", field: "hrv_ms", color: "--series-1" },
  { value: "bb", short: "Body battery", label: "Body battery", unit: "0–100", field: "body_battery", color: "--series-3", yRange: [0, 100] },
];

const PAD_S = 30 * 60;

export function overlaySeries(n: SleepNightResult, overlay: Overlay) {
  const spec = OVERLAYS.find((o) => o.value === overlay)!;
  const points = (n.series[spec.field] ?? []).filter((p) => Number.isFinite(p[0]));
  if (!points.some((p) => p[1] != null)) return null;

  const start = n.sleep_start_ms != null ? n.sleep_start_ms / 1000 : null;
  const end = n.sleep_end_ms != null ? n.sleep_end_ms / 1000 : null;
  const xs = points.map((p) => p[0] / 1000);
  const ys: (number | null)[] = points.map((p) => p[1]);
  // Null points at the window edges pin the x scale to sleep ±30 min.
  if (start != null && xs[0]! > start - PAD_S) {
    xs.unshift(start - PAD_S);
    ys.unshift(null);
  }
  if (end != null && xs[xs.length - 1]! < end + PAD_S) {
    xs.push(end + PAD_S);
    ys.push(null);
  }

  const unit = spec.unit === "0–100" ? undefined : spec.unit;
  const series: ChartSeries[] = [{ label: spec.label, color: spec.color, unit }];
  const data: (number | null)[][] = [xs, ys];
  const bands: { upper: number; lower: number }[] = [];
  const hrv = n.hrv;
  if (overlay === "hrv" && hrv?.baseline_low_ms != null && hrv.baseline_high_ms != null) {
    series.push(
      { label: "Baseline high", color: "transparent", hidden: true, width: 0 },
      { label: "Baseline low", color: "transparent", hidden: true, width: 0 },
    );
    data.push(xs.map(() => hrv.baseline_high_ms), xs.map(() => hrv.baseline_low_ms));
    bands.push({ upper: 1, lower: 2 });
  }

  const markers = [
    ...(start != null ? [{ x: start, label: "Fell asleep" }] : []),
    ...(end != null ? [{ x: end, label: "Woke up" }] : []),
  ];

  const values = ys.filter((v): v is number => v != null);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  const u = unit ? ` ${unit}` : "";
  let label = `${spec.label} from ${fmtClock(xs[0]! * 1000)} to ${fmtClock(xs[xs.length - 1]! * 1000)}`;
  if (start != null && end != null) label += `, asleep ${fmtClock(start * 1000)} to ${fmtClock(end * 1000)}`;
  label += `: low ${Math.round(min)}${u}, high ${Math.round(max)}${u}, average ${Math.round(avg)}${u}.`;
  if (bands.length) label += ` Baseline ${hrv!.baseline_low_ms}–${hrv!.baseline_high_ms} ms shaded.`;

  return { label, series, bands, markers, data: data as uPlot.AlignedData };
}
