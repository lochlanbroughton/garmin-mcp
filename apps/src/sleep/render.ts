import type { SleepNightResult } from "../../../src/apps/contract.ts";
import { escapeHtml as esc, fmtHoursMinutes, fmtNumber } from "../shared/format.ts";
import { fmtClock, fmtPct, humanize, qualifierStatus, stageLabel, stageSegments, totalSleepSeconds, type Stage } from "./model.ts";

const status = (q: string | null | undefined) =>
  q ? `<span class="status" data-status="${qualifierStatus(q)}"><span class="status-dot" aria-hidden="true"></span>${esc(humanize(q))}</span>` : "";

function tile(label: string, value: string, sub = "") {
  return `<div class="tile"><div class="tile-label">${label}</div><div class="tile-value">${value}</div>${sub ? `<div class="tile-sub">${sub}</div>` : ""}</div>`;
}

function hrvTile(n: SleepNightResult) {
  const h = n.hrv;
  if (h?.last_night_avg_ms == null) return tile("HRV overnight", "–", `<span class="muted">No HRV reading</span>`);
  const lo = h.baseline_low_ms;
  const hi = h.baseline_high_ms;
  let where = "";
  if (lo != null && hi != null) {
    const pos = h.last_night_avg_ms < lo ? "Below" : h.last_night_avg_ms > hi ? "Above" : "Within";
    where = `${pos} baseline ${lo}–${hi} ms`;
  } else where = "No baseline yet";
  return tile("HRV overnight", `${h.last_night_avg_ms} ms`, `<div class="muted">${where}</div>${h.status ? `<div>${status(h.status)}</div>` : ""}`);
}

function scoreTile(n: SleepNightResult) {
  if (n.score?.overall == null) return tile("Sleep score", "–", `<span class="muted">No score for this night</span>`);
  return tile("Sleep score", `${n.score.overall}<span class="tile-unit"> / 100</span>`, status(n.score.qualifier));
}

function stageBar(stages: Stage[]) {
  if (!stages.length) return `<p class="muted empty">No sleep-stage totals for this night.</p>`;
  const label = stageLabel(stages);
  const segs = stages
    .map((s) => `<span class="stage-seg" style="flex-grow:${s.seconds};background:var(${s.color})"></span>`)
    .join("");
  const legend = stages
    .map(
      (s) =>
        `<li><span class="legend-swatch" style="background:var(${s.color})"></span><span class="stage-name">${s.label}</span> <b>${fmtHoursMinutes(s.seconds)}</b> <span class="muted">${fmtPct(s.pct)}</span></li>`,
    )
    .join("");
  const rows = stages.map((s) => `<tr><td>${s.label}</td><td>${fmtHoursMinutes(s.seconds)}</td><td>${fmtPct(s.pct)}</td></tr>`).join("");
  return `
    <div class="stage-bar" role="img" aria-label="${esc(label)}">${segs}</div>
    <ul class="stage-legend" aria-hidden="true">${legend}</ul>
    <details class="table-toggle">
      <summary>Stages as a table</summary>
      <table class="data"><caption class="sr-only">Time in each sleep stage</caption>
        <thead><tr><th scope="col">Stage</th><th scope="col">Duration</th><th scope="col">Share</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </details>`;
}

const isPct = (key: string) => /percent/i.test(key);
const isDuration = (key: string) => /duration/i.test(key);

function componentValue(key: string, v: number | null | undefined) {
  if (v == null) return "–";
  if (isDuration(key)) return fmtHoursMinutes(v);
  return isPct(key) ? `${fmtNumber(v)}%` : fmtNumber(v);
}

function componentRange(key: string, a: number | null | undefined, b: number | null | undefined) {
  if (a == null || b == null) return "–";
  if (isDuration(key)) return `${fmtHoursMinutes(a)}–${fmtHoursMinutes(b)}`;
  return `${fmtNumber(a)}–${fmtNumber(b)}${isPct(key) ? "%" : ""}`;
}

const NAMES: Record<string, string> = {
  totalDuration: "Total duration",
  deepPercentage: "Deep sleep",
  lightPercentage: "Light sleep",
  remPercentage: "REM sleep",
  awakeCount: "Awake count",
};

function scoreTable(n: SleepNightResult) {
  const comps = n.score?.components ?? [];
  if (!comps.length) return `<p class="muted empty">No score breakdown for this night.</p>`;
  const rows = comps
    .map(
      (c) =>
        `<tr><th scope="row">${esc(NAMES[c.key] ?? humanize(c.key))}</th><td>${componentValue(c.key, c.value)}</td><td class="cell-text">${status(c.qualifier) || "–"}</td><td>${componentRange(c.key, c.optimal_start, c.optimal_end)}</td></tr>`,
    )
    .join("");
  return `<div class="table-scroll"><table class="data"><caption class="sr-only">Sleep score components</caption>
    <thead><tr><th scope="col">Component</th><th scope="col">Value</th><th scope="col" class="cell-text">Rating</th><th scope="col">Optimal</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function averagesTable(n: SleepNightResult) {
  const a = n.averages;
  const range = (lo: number | null | undefined, hi: number | null | undefined, unit: string) =>
    lo != null && hi != null ? `${fmtNumber(lo)}–${fmtNumber(hi)} ${unit}` : "–";
  const rows: [string, string, string][] = [
    ["Heart rate", fmtNumber(a.hr_bpm, 0, "bpm"), ""],
    ["SpO2", a.spo2_pct != null ? `${fmtNumber(a.spo2_pct)}%` : "–", a.spo2_low_pct != null ? `low ${fmtNumber(a.spo2_low_pct)}%` : "–"],
    ["Respiration", fmtNumber(a.respiration_brpm, 0, "brpm"), range(a.respiration_low_brpm, a.respiration_high_brpm, "brpm")],
    ["Stress", fmtNumber(a.stress), ""],
    ["Times awake", fmtNumber(a.awake_count), ""],
  ];
  const body = rows.map(([k, v, r]) => `<tr><th scope="row">${k}</th><td>${v}</td><td>${r || "–"}</td></tr>`).join("");
  return `<table class="data"><caption class="sr-only">Overnight averages</caption>
    <thead><tr><th scope="col">Measure</th><th scope="col">Average</th><th scope="col">Range</th></tr></thead>
    <tbody>${body}</tbody></table>`;
}

export function renderNight(n: SleepNightResult) {
  const total = totalSleepSeconds(n);
  const window =
    n.sleep_start_ms != null && n.sleep_end_ms != null
      ? `${fmtClock(n.sleep_start_ms)} – ${fmtClock(n.sleep_end_ms)}`
      : "–";
  const inBed = n.sleep_start_ms != null && n.sleep_end_ms != null ? `${fmtHoursMinutes((n.sleep_end_ms - n.sleep_start_ms) / 1000)} in window` : "";
  const feedback = n.feedback ? `<p class="feedback">${esc(humanize(n.feedback))}</p>` : "";

  const summary = `
    <div class="tiles">
      ${tile("Total sleep", fmtHoursMinutes(total), `<span class="muted">Deep, light and REM</span>`)}
      ${tile("Sleep window", `<span class="tile-window">${window}</span>`, inBed ? `<span class="muted">${inBed}</span>` : "")}
      ${scoreTile(n)}
      ${hrvTile(n)}
    </div>
    ${feedback}
    <section class="sleep-section" aria-labelledby="stages-heading">
      <h2 id="stages-heading">Stage composition</h2>
      ${stageBar(stageSegments(n))}
      <p class="muted note">Garmin reports time in each stage, not when each stage happened, so this shows totals rather than a timeline.</p>
    </section>`;

  const details = `
    <section class="sleep-section" aria-labelledby="score-heading">
      <h2 id="score-heading">Score breakdown</h2>
      ${scoreTable(n)}
    </section>
    <section class="sleep-section" aria-labelledby="avg-heading">
      <h2 id="avg-heading">Overnight averages</h2>
      ${averagesTable(n)}
    </section>`;
  return { summary, details };
}
