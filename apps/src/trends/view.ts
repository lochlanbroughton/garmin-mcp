import type uPlot from "uplot";
import type { TrendRow, TrendsResult } from "../../../src/apps/contract.ts";
import type { ChartConfig } from "../shared/garmin-chart.ts";
import { dateToEpochSec, escapeHtml, fmtDate, fmtNumber } from "../shared/format.ts";
import { avg7, column, latest, sessionsByDate, smoothedColumn } from "./data.ts";

type Metric = Exclude<keyof TrendRow, "date">;

function signed(v: number, digits = 0): string {
  const r = Number(v.toFixed(digits));
  return r === 0 ? "±0" : `${r > 0 ? "+" : "−"}${fmtNumber(Math.abs(r), digits)}`;
}

function tile(r: TrendsResult, key: Metric, label: string, unit: string, extra?: (v: number, i: number) => string): string {
  const l = latest(r.rows, key);
  if (!l) {
    return `<div class="tile"><div class="tile-label">${label}</div><div class="tile-value">–</div><div class="tile-note muted">No readings</div></div>`;
  }
  const avg = avg7(r.rows, key, l.index);
  const notes: string[] = [];
  if (extra) notes.push(extra(l.value, l.index));
  if (avg != null) notes.push(`${signed(l.value - avg)} vs 7-day avg ${fmtNumber(avg)}`);
  if (l.date !== r.end_date) notes.push(`on ${fmtDate(l.date)}`);
  return `<div class="tile">
    <div class="tile-label">${label}</div>
    <div class="tile-value">${fmtNumber(l.value)}${unit ? `<span class="tile-unit"> ${unit}</span>` : ""}</div>
    ${notes.map((n) => `<div class="tile-note muted">${n}</div>`).join("")}
  </div>`;
}

export function tilesHtml(r: TrendsResult): string {
  const hrvBaseline = (v: number, i: number) => {
    const row = r.rows[i]!;
    const lo = row.hrv_baseline_low;
    const hi = row.hrv_baseline_high;
    if (lo == null || hi == null) return "No baseline yet";
    const where = v < lo ? "Below" : v > hi ? "Above" : "Within";
    return `${where} baseline <span class="nowrap">${fmtNumber(lo)}–${fmtNumber(hi)}</span>`;
  };
  return [
    tile(r, "hrv_ms", "HRV (overnight)", "ms", hrvBaseline),
    tile(r, "rhr_bpm", "Resting HR", "bpm"),
    tile(r, "sleep_score", "Sleep score", ""),
    tile(r, "body_battery_high", "Body battery high", ""),
  ].join("");
}

export type ChartSpec = { id: string; title: string; legend?: string; config: ChartConfig; data: uPlot.AlignedData };

export function chartSpecs(r: TrendsResult): ChartSpec[] {
  const x = r.rows.map((row) => dateToEpochSec(row.date));
  const markers = [...sessionsByDate(r)].map(([date, label]) => ({ x: dateToEpochSec(date), label }));
  const xFormat = (v: number) => new Date(v * 1000).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const xAxisFormat = (v: number) => new Date(v * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const xIncrs = [1, 2, 7, 14, 28].map((d) => d * 86400);
  const base = { x: "time" as const, xFormat, xAxisFormat, xIncrs, markers, syncKey: "trends", height: 150 };
  const col = (k: Metric) => column(r.rows, k);
  const specs: ChartSpec[] = [];

  const hasBaseline = r.rows.some((row) => row.hrv_baseline_low != null && row.hrv_baseline_high != null);
  const hasSmoothed = (r.smoothed_7d?.length ?? 0) > 0;
  specs.push({
    id: "hrv",
    title: "HRV, overnight average (ms)",
    legend: [
      `<span class="key key-line"></span>Daily`,
      hasSmoothed ? `<span class="key key-dash"></span>7-day average` : "",
      hasBaseline ? `<span class="key key-band"></span>Baseline range` : "",
    ].join(""),
    config: {
      ...base,
      label: "HRV overnight average in milliseconds, with the 7-day average and the baseline range",
      series: [
        { label: "Baseline high", color: "transparent", width: 0, hidden: true },
        { label: "Baseline low", color: "transparent", width: 0, hidden: true },
        { label: "HRV", color: "--series-1", unit: "ms" },
        ...(hasSmoothed ? [{ label: "7-day avg", color: "--series-1", unit: "ms", width: 1.5, dash: [4, 4] }] : []),
      ],
      bands: hasBaseline ? [{ upper: 0, lower: 1, color: "--band" }] : [],
    },
    data: [x, col("hrv_baseline_high"), col("hrv_baseline_low"), col("hrv_ms"), ...(hasSmoothed ? [smoothedColumn(r, "hrv_ms")] : [])],
  });
  specs.push({
    id: "rhr",
    title: "Resting heart rate (bpm)",
    config: { ...base, label: "Resting heart rate in beats per minute", series: [{ label: "Resting HR", color: "--series-2", unit: "bpm" }] },
    data: [x, col("rhr_bpm")],
  });
  specs.push({
    id: "sleep",
    title: "Sleep score",
    config: { ...base, label: "Sleep score out of 100", series: [{ label: "Sleep score", color: "--series-3" }] },
    data: [x, col("sleep_score")],
  });
  specs.push({
    id: "bb",
    title: "Body battery, daily high and low",
    legend: `<span class="key key-line key-bb"></span>High and low<span class="key key-band key-band-bb"></span>Daily range`,
    config: {
      ...base,
      label: "Body battery daily high and low, from 0 to 100",
      yRange: [0, 100],
      series: [
        { label: "High", color: "--series-4" },
        { label: "Low", color: "--series-4" },
      ],
      bands: [{ upper: 0, lower: 1, color: "--band-bb" }],
    },
    data: [x, col("body_battery_high"), col("body_battery_low")],
  });
  specs.push({
    id: "stress",
    title: "Average stress",
    config: { ...base, label: "Average daily stress, 0 to 100", series: [{ label: "Stress", color: "--series-5" }] },
    data: [x, col("stress_avg")],
  });
  return specs;
}

export function tableHtml(r: TrendsResult): string {
  const sessions = sessionsByDate(r);
  const n = (v: number | null | undefined) => fmtNumber(v);
  const body = [...r.rows]
    .reverse()
    .map(
      (row) => `<tr>
      <th scope="row">${fmtDate(row.date, { weekday: "short", month: "short", day: "numeric" })}</th>
      <td>${n(row.hrv_ms)}</td>
      <td>${row.hrv_baseline_low != null && row.hrv_baseline_high != null ? `${n(row.hrv_baseline_low)}–${n(row.hrv_baseline_high)}` : "–"}</td>
      <td>${n(row.rhr_bpm)}</td>
      <td>${n(row.sleep_score)}</td>
      <td>${n(row.body_battery_high)}</td>
      <td>${n(row.body_battery_low)}</td>
      <td>${n(row.stress_avg)}</td>
      <td class="session">${sessions.has(row.date) ? escapeHtml(sessions.get(row.date)!) : ""}</td>
    </tr>`,
    )
    .join("");
  return `<table class="data">
    <caption class="sr-only">Daily recovery metrics, newest first</caption>
    <thead><tr>
      <th scope="col">Date</th><th scope="col">HRV ms</th><th scope="col">HRV baseline</th><th scope="col">RHR bpm</th>
      <th scope="col">Sleep</th><th scope="col">BB high</th><th scope="col">BB low</th><th scope="col">Stress</th><th scope="col">Hard session</th>
    </tr></thead>
    <tbody>${body}</tbody>
  </table>`;
}
