import "../shared/styles.css";
import "./trends.css";
import "@ui-sdk/web/segmented-control";
import "@ui-sdk/web/toggle";
import type { GarminChart } from "../shared/garmin-chart.ts";
import "../shared/garmin-chart.ts";
import type { TrendsResult } from "../../../src/apps/contract.ts";
import { connectGarmin, readResult, type Garmin } from "../shared/bridge.ts";
import { PRESET, RANGES, asTrendsResult, daysBetween, hasData, isTrendsResult, rangeText, type RangeDays } from "./data.ts";
import { chartSpecs, tableHtml, tilesHtml } from "./view.ts";

const root = document.getElementById("app")!;
root.innerHTML = `
  <header class="trends-header">
    <div>
      <h1 class="trends-title">Recovery and trends</h1>
      <p class="trends-range muted" data-range-text>&nbsp;</p>
    </div>
    <div class="trends-controls">
      <ui-segmented-control aria-label="Range">
        <ui-segmented-control-indicator></ui-segmented-control-indicator>
        ${RANGES.map((d) => `<ui-segmented-control-item value="${d}">${d} days</ui-segmented-control-item>`).join("")}
      </ui-segmented-control>
      <ui-toggle><button type="button">Table view</button></ui-toggle>
    </div>
  </header>
  <p class="trends-status" role="status" data-status></p>
  <div data-content hidden>
    <div class="trends-tiles" data-tiles></div>
    <div data-charts></div>
    <div class="table-wrap" data-table role="region" aria-label="Daily metrics table" tabindex="0" hidden></div>
  </div>
`;

const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const range = root.querySelector("ui-segmented-control")!;
const tableToggle = root.querySelector("ui-toggle")!;
const status = $("[data-status]");
const content = $("[data-content]");

let garmin: Garmin | null = null;
let current: TrendsResult | null = null;
let request = 0;
let syncing = false;
let pendingInitial: Parameters<Parameters<typeof connectGarmin>[1]["onToolResult"]>[0] | null = null;

function setStatus(text: string, kind: "info" | "error" | "loading" = "info") {
  status.textContent = text;
  status.dataset.kind = kind;
  status.setAttribute("role", kind === "error" ? "alert" : "status");
  root.setAttribute("aria-busy", String(kind === "loading"));
}

function showTable(show: boolean) {
  $("[data-table]").hidden = !show;
  $("[data-charts]").hidden = show;
}

function syncRange(days: number) {
  if (!(RANGES as number[]).includes(days) || range.value === String(days)) return;
  syncing = true;
  range.value = String(days);
  syncing = false;
}

function render(r: TrendsResult) {
  current = r;
  const days = daysBetween(r.start_date, r.end_date);
  $("[data-range-text]").textContent = `${rangeText(r)} · ${days} days${r.clamped ? ` · ${r.clamped}` : ""}`;
  syncRange(days);

  if (!r.rows.length || !hasData(r)) {
    content.hidden = true;
    setStatus("No recovery data for this range.");
    return;
  }
  setStatus("");
  content.hidden = false;
  $("[data-tiles]").innerHTML = tilesHtml(r);

  const specs = chartSpecs(r);
  const charts = $("[data-charts]");
  const sessions = r.hard_sessions?.length ?? 0;
  charts.innerHTML =
    (sessions
      ? `<p class="chart-note muted"><span class="key key-marker" aria-hidden="true"></span>Dotted lines mark ${sessions} hard ${sessions === 1 ? "session" : "sessions"}; hover a day for details, or use the table view.</p>`
      : "") +
    specs
    .map(
      (s) => `<figure class="trend-chart">
        <figcaption class="chart-title"><span>${s.title}</span>${s.legend ? `<span class="chart-legend" aria-hidden="true">${s.legend}</span>` : ""}</figcaption>
        <garmin-chart data-chart="${s.id}"></garmin-chart>
      </figure>`,
    )
    .join("");
  for (const s of specs) {
    const el = charts.querySelector<GarminChart>(`garmin-chart[data-chart="${s.id}"]`)!;
    el.config = s.config;
    el.data = s.data;
  }
  $("[data-table]").innerHTML = tableHtml(r);
  showTable(tableToggle.pressed === true);
}

async function load(days: RangeDays, fromUser: boolean) {
  if (!garmin) return;
  const id = ++request;
  setStatus(`Loading the last ${days} days…`, "loading");
  const res = await garmin.call<unknown>("garmin_trends_get", { preset: PRESET[days] });
  if (id !== request) return;
  const r = res.ok && isTrendsResult(res.data) ? res.data : null;
  if (!r) {
    const error = (res.ok ? "the tool returned an unexpected shape" : res.error).replace(/\.?$/, ".");
    if (current) {
      syncRange(daysBetween(current.start_date, current.end_date));
      setStatus(`Couldn't load the last ${days} days: ${error} Still showing the previous range.`, "error");
    } else {
      content.hidden = true;
      setStatus(`Couldn't load trends: ${error}`, "error");
    }
    return;
  }
  render(r);
  if (fromUser) {
    const span = daysBetween(r.start_date, r.end_date);
    garmin.context(`User is viewing ${r.start_date} to ${r.end_date} (${span} days) in the trends dashboard`, {
      start_date: r.start_date,
      end_date: r.end_date,
      days: span,
    });
  }
}

function handleInitial(result: NonNullable<typeof pendingInitial>) {
  request++;
  const res = readResult<unknown>(result);
  if (!res.ok) {
    current = null;
    content.hidden = true;
    setStatus(`Couldn't load trends: ${res.error}`, "error");
    return;
  }
  const initial = asTrendsResult(res.data);
  if (initial) render(initial);
  else void load(30, false);
}

range.addEventListener("valuechange", (e) => {
  const days = Number(e.detail.value) as RangeDays;
  if (!(RANGES as number[]).includes(days)) return;
  if (syncing) return;
  void load(days, true);
});
tableToggle.addEventListener("pressedchange", (e) => showTable(e.detail.value === true));

setStatus("Waiting for data…", "loading");
connectGarmin("garmin-trends", {
  onToolResult: (result) => {
    if (garmin) handleInitial(result);
    else pendingInitial = result;
  },
})
  .then((g) => {
    garmin = g;
    if (pendingInitial) handleInitial(pendingInitial);
    pendingInitial = null;
  })
  .catch((err: unknown) => {
    setStatus(`Couldn't connect to the host: ${err instanceof Error ? err.message : String(err)}`, "error");
  });
