import "../shared/styles.css";
import "./sleep.css";
import "@ui-sdk/web/toolbar";
import "@ui-sdk/web/segmented-control";
import "../shared/garmin-chart.ts";
import type { SleepNightResult } from "../../../src/apps/contract.ts";
import { connectGarmin, readResult, type Garmin, type ToolResult } from "../shared/bridge.ts";
import type { ChartConfig } from "../shared/garmin-chart.ts";
import { addDays, fmtDate, today } from "../shared/format.ts";
import { nightSummary, overlaySeries, OVERLAYS, type Overlay } from "./model.ts";
import { renderNight } from "./render.ts";

const TOOL = "garmin_sleep_get";

const root = document.getElementById("app")!;
root.innerHTML = `
  <header class="sleep-head">
    <div>
      <h1 class="sleep-title">Sleep</h1>
      <p class="sleep-date" id="night-date" aria-live="polite">Loading…</p>
    </div>
    <ui-toolbar aria-label="Night">
      <ui-toolbar-button data-nav="prev"><button type="button">Previous night</button></ui-toolbar-button>
      <ui-toolbar-button data-nav="next"><button type="button">Next night</button></ui-toolbar-button>
    </ui-toolbar>
  </header>
  <p id="status" class="sleep-status" role="status"></p>
  <div id="night"></div>
  <section class="sleep-section" id="overlay-section" aria-labelledby="overlay-heading">
    <div class="section-head">
      <h2 id="overlay-heading">Through the night</h2>
      <ui-segmented-control aria-label="Overlay" default-value="hr">
        <ui-segmented-control-indicator></ui-segmented-control-indicator>
        ${OVERLAYS.map((o) => `<ui-segmented-control-item value="${o.value}">${o.short}</ui-segmented-control-item>`).join("")}
      </ui-segmented-control>
    </div>
    <p class="chart-title" id="overlay-title"></p>
    <garmin-chart id="overlay-chart"></garmin-chart>
    <p class="muted empty" id="overlay-empty" hidden></p>
  </section>
  <div id="details"></div>
`;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const prevItem = $("[data-nav=prev]");
const nextItem = $("[data-nav=next]");
const dateEl = $("#night-date");
const statusEl = $("#status");
const nightEl = $("#night");
const detailsEl = $("#details");
const overlaySection = $("#overlay-section");
const overlayControl = $<HTMLElement & { value: string | null }>("ui-segmented-control");
const chart = $<HTMLElementTagNameMap["garmin-chart"]>("#overlay-chart");
const chartTitle = $("#overlay-title");
const chartEmpty = $("#overlay-empty");

let garmin: Garmin | null = null;
let date: string | null = null;
let night: SleepNightResult | null = null;
let overlay: Overlay = "hr";
let request = 0;

function setDate(d: string | null) {
  date = d;
  dateEl.textContent = d ? `Night ending ${fmtDate(d, { weekday: "short", month: "short", day: "numeric", year: "numeric" })}` : "No night selected";
  prevItem.toggleAttribute("disabled", !d);
  nextItem.toggleAttribute("disabled", !d || d >= today());
}

function setBusy(busy: boolean, message = "") {
  root.setAttribute("aria-busy", String(busy));
  statusEl.textContent = message;
  statusEl.classList.remove("error");
}

function showError(message: string) {
  night = null;
  root.setAttribute("aria-busy", "false");
  statusEl.textContent = message;
  statusEl.classList.add("error");
  nightEl.replaceChildren();
  detailsEl.replaceChildren();
  overlaySection.hidden = true;
}

function show(result: ToolResult<SleepNightResult>, requested: string | null) {
  if (!result.ok) {
    if (requested) setDate(requested);
    const when = requested ? ` for the night ending ${fmtDate(requested, { month: "short", day: "numeric" })}` : "";
    showError(`Couldn't load sleep${when}. ${result.error}`);
    return;
  }
  night = result.data;
  setDate(night.date);
  setBusy(false);
  const { summary, details } = renderNight(night);
  nightEl.innerHTML = summary;
  detailsEl.innerHTML = details;
  overlaySection.hidden = false;
  drawOverlay();
}

function drawOverlay() {
  if (!night) return;
  const spec = OVERLAYS.find((o) => o.value === overlay)!;
  const built = overlaySeries(night, overlay);
  chartTitle.textContent = `${spec.label} (${spec.unit})`;
  if (!built) {
    chart.hidden = true;
    chartEmpty.hidden = false;
    chartEmpty.textContent = `No ${spec.value === "hrv" ? "HRV" : spec.label.toLowerCase()} readings for this night.`;
    return;
  }
  chart.hidden = false;
  chartEmpty.hidden = true;
  const config: ChartConfig = {
    label: built.label,
    x: "time",
    xFormat: (v) => new Date(v * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
    yFormat: (v) => String(Math.round(v)),
    series: built.series,
    bands: built.bands,
    markers: built.markers,
    yRange: spec.yRange,
    syncKey: "sleep",
    height: 180,
  };
  chart.config = config;
  chart.data = built.data;
}

async function load(target: string) {
  if (!garmin) return;
  const id = ++request;
  setDate(target);
  setBusy(true, `Loading the night ending ${fmtDate(target, { month: "short", day: "numeric" })}…`);
  const result = await garmin.call<SleepNightResult>(TOOL, { view: "night", date: target });
  if (id !== request) return;
  show(result, target);
  garmin.context(result.ok ? nightSummary(result.data) : `Sleep for the night ending ${target}: not available (${result.error}).`, {
    view: "night",
    date: target,
  });
}

function navigate(step: -1 | 1, item: HTMLElement) {
  if (!date || item.hasAttribute("disabled")) return;
  void load(addDays(date, step));
}

prevItem.addEventListener("click", () => navigate(-1, prevItem));
nextItem.addEventListener("click", () => navigate(1, nextItem));
overlayControl.addEventListener("valuechange", (event) => {
  const value = (event as CustomEvent<{ value: string | null }>).detail.value;
  if (OVERLAYS.some((o) => o.value === value)) {
    overlay = value as Overlay;
    drawOverlay();
  }
});

setDate(null);
setBusy(true, "Waiting for sleep data…");
overlaySection.hidden = true;

let requestedDate: string | null = null;
connectGarmin("garmin-sleep", {
  onToolInput: (args) => {
    if (typeof args.date === "string") requestedDate = args.date;
  },
  onToolResult: (result) => {
    request++;
    show(readResult<SleepNightResult>(result), requestedDate);
  },
})
  .then((g) => {
    garmin = g;
  })
  .catch((err: unknown) => showError(`Couldn't connect to the host. ${err instanceof Error ? err.message : String(err)}`));
