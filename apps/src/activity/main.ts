import "../shared/styles.css";
import "./activity.css";
import "@ui-sdk/web/button";
import "@ui-sdk/web/field";
import "@ui-sdk/web/segmented-control";
import "@ui-sdk/web/slider";
import "@ui-sdk/web/tabs";
import "../shared/garmin-chart.ts";
import type { GarminChart } from "../shared/garmin-chart.ts";
import type { ActivityResult, StreamsResult } from "../../../src/apps/contract.ts";
import { connectGarmin, readResult, type Garmin } from "../shared/bridge.ts";
import { fmtDuration } from "../shared/format.ts";
import {
  distanceKm,
  fmtStart,
  fmtWindow,
  hasDistance,
  interp,
  isActivityResult,
  isStreamsResult,
  metrics,
  typeLabel,
  usesPace,
  windowSummary,
  type Window,
  type XMode,
} from "./model.ts";
import { RouteMap } from "./route.ts";
import { lapsHtml, SKELETON, tilesHtml, zonesHtml } from "./view.ts";

const OVERVIEW_POINTS = 600;
const PAGE_POINTS = 1000;
const FETCH_DELAY_MS = 250;

const root = document.getElementById("app")!;
root.innerHTML = `<p class="muted act-loading">Loading activity…</p>`;

let activityId: number | null = null;
let activity: ActivityResult | null = null;
let overview: StreamsResult | null = null;
let detail: StreamsResult | null = null;
let zoom: Window | null = null;
let xMode: XMode = "time";
let tab = "laps";
let seq = 0;
let fetchTimer: ReturnType<typeof setTimeout> | undefined;
let charts: { key: string; el: GarminChart }[] = [];
let route: RouteMap | null = null;
let gestureChart: Element | null = null;
let built = false;

const $ = <T extends Element = HTMLElement>(sel: string) => root.querySelector(sel) as T;
const sliderEl = () => $<HTMLElementTagNameMap["ui-slider"]>(".zoom-slider");
const pace = () => usesPace(activity?.activity.type_key ?? "running");
const current = () => detail ?? overview;

const garminReady: Promise<Garmin> = connectGarmin("garmin-activity", {
  onToolInput: (args) => {
    if (typeof args.activity_id === "number") activityId = args.activity_id;
  },
  onToolResult: (result) => void start(result),
});

function notice(text: string, kind: "info" | "error" = "info") {
  const n = $(".act-notice");
  n.textContent = text;
  n.dataset.kind = kind;
  n.hidden = !text;
}

function fatal(text: string) {
  root.removeAttribute("aria-busy");
  root.innerHTML = `<p class="act-error" role="alert"></p>`;
  $(".act-error").textContent = `Couldn't load this activity. ${text}`;
}

async function start(result: Parameters<typeof readResult>[0]) {
  const r = readResult<unknown>(result);
  if (!r.ok) return fatal(r.error);
  const garmin = await garminReady;
  build();
  if (isActivityResult(r.data)) {
    activity = r.data;
    activityId = activity.activity.id;
    renderSummary();
    const s = await garmin.call<StreamsResult>("garmin_activity_streams_get", { activity_id: activityId, max_points: OVERVIEW_POINTS });
    if (s.ok && isStreamsResult(s.data) && s.data.t_s.length > 1) setOverview(s.data);
    else noStreams(s.ok ? "The activity has no recorded samples." : s.error);
  } else if (isStreamsResult(r.data)) {
    activityId = r.data.activity_id;
    setOverview(r.data);
    const a = await garmin.call<ActivityResult>("garmin_activity_get", { activity_id: activityId });
    if (a.ok && isActivityResult(a.data)) {
      activity = a.data;
      renderSummary();
      renderCharts();
    } else {
      $(".act-title").textContent = `Activity ${activityId}`;
      notice(`The activity summary couldn't be loaded: ${a.ok ? "unexpected data." : a.error}`, "error");
      $(".act-tabs").hidden = true;
    }
  } else {
    return fatal("The tool returned data this viewer doesn't understand.");
  }
  root.removeAttribute("aria-busy");
  sendContext();
}

function build() {
  if (built) return;
  built = true;
  root.innerHTML = SKELETON;
  notice("");
  $(".act-title").textContent = "Loading activity…";

  const xmode = $<HTMLElementTagNameMap["ui-segmented-control"]>(".xmode");
  xmode.addEventListener("valuechange", (e) => {
    const v = (e as CustomEvent<{ value: string | null }>).detail.value;
    if (v !== "time" && v !== "distance") return e.preventDefault();
    xMode = v;
    renderCharts();
    sendContext();
  });

  const slider = sliderEl();
  slider.format = (v: number) => fmtDuration(v);
  slider.addEventListener("valuechange", (e) => {
    const v = (e as CustomEvent<{ value: number | number[] }>).detail.value;
    if (!Array.isArray(v) || !overview) return;
    const [a, b] = v as [number, number];
    if (a <= overview.start_s && b >= overview.end_s) resetZoom();
    else setZoom({ start: a, end: b }, { fromSlider: true });
  });

  $(".zoom-reset").addEventListener("action", () => resetZoom());

  const chartsBox = $(".charts");
  chartsBox.addEventListener("mousedown", (e) => (gestureChart = (e.target as Element).closest("garmin-chart")), true);
  chartsBox.addEventListener("dblclick", (e) => {
    if ((e.target as Element).closest("garmin-chart")) resetZoom();
  });
  window.addEventListener("mouseup", () => setTimeout(() => (gestureChart = null), 100), true);

  $(".act-tabs").addEventListener("valuechange", (e) => {
    tab = String((e as CustomEvent<{ value: string | null }>).detail.value ?? "laps");
    sendContext();
  });
  $(".act-tabs").addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLButtonElement>(".lap-zoom");
    if (b && overview) setZoom({ start: Number(b.dataset.start), end: Number(b.dataset.end) });
  });
}

function renderSummary() {
  if (!activity) return;
  const a = activity.activity;
  $(".act-title").textContent = a.name?.trim() || `${typeLabel(a.type_key)} activity`;
  $(".act-meta").textContent = `${typeLabel(a.type_key)} · ${fmtStart(a.start_local)}`;
  $(".tiles").innerHTML = tilesHtml(a);
  $("ui-tabs-panel[value=laps]").innerHTML = lapsHtml(activity.laps, a.type_key);
  $("ui-tabs-panel[value=zones]").innerHTML = zonesHtml(activity);
}

function noStreams(error: string) {
  notice(`Detailed streams aren't available for this activity (${error}). Showing the summary and laps.`, "error");
  $(".act-main").hidden = true;
  for (const b of root.querySelectorAll<HTMLButtonElement>(".lap-zoom")) b.disabled = true;
}

function setOverview(s: StreamsResult) {
  overview = s;
  const slider = sliderEl();
  const span = s.end_s - s.start_s;
  const step = [1, 5, 10, 15, 30, 60].find((n) => n >= span / 300) ?? 60;
  slider.min = s.start_s;
  slider.max = s.end_s;
  slider.step = step;
  slider.minStepsBetweenThumbs = 2;
  slider.value = [s.start_s, s.end_s];
  if (!hasDistance(s)) $('ui-segmented-control-item[value="distance"]').setAttribute("disabled", "");
  route = RouteMap.create(s);
  const fig = $(".act-route");
  if (route) fig.replaceChildren(route.svg);
  else fig.hidden = true;
  renderCharts();
}

const toX = (t: number) => (xMode === "distance" && overview ? interp(overview.t_s, distanceKm(overview), t) : t);
const toSec = (x: number) => (xMode === "distance" && overview ? interp(distanceKm(overview), overview.t_s, x) : x);
const shortPace = (v: number) => fmtDuration(v);
const fmtKmAxis = (v: number) => `${Number(v.toFixed(2))} km`;

function renderCharts() {
  const box = $(".charts");
  const data = current();
  if (!data) return;
  const ms = metrics(data, pace());
  if (!ms.length) {
    box.innerHTML = `<p class="muted">This activity has no heart rate, pace, elevation or power samples.</p>`;
    charts = [];
    return;
  }
  box.replaceChildren();
  charts = ms.map((m) => {
    const block = document.createElement("div");
    block.className = "chart-block";
    const title = document.createElement("div");
    title.className = "chart-title";
    title.textContent = m.title;
    const el = document.createElement("garmin-chart");
    block.append(title, el);
    box.append(block);
    el.config = {
      label: `${m.label} by ${xMode === "time" ? "elapsed time" : "distance"}`,
      x: "number",
      xFormat: xMode === "time" ? fmtDuration : fmtKmAxis,
      xIncrs: xMode === "time" ? [60, 120, 300, 600, 900, 1200, 1800, 3600, 7200] : undefined,
      yFormat: m.key === "pace" ? shortPace : m.format,
      series: [{ label: m.label, color: m.color, unit: m.unit, fill: m.fill, format: m.format }],
      syncKey: "activity",
      height: 130,
      onZoom: (r) => onChartZoom(el, r),
      onCursor: (idx) => onCursor(idx),
    };
    return { key: m.key, el };
  });
  updateChartData();
}

function updateChartData() {
  const data = current();
  if (!data) return;
  const x = xMode === "distance" ? distanceKm(data) : data.t_s;
  const byKey = new Map(metrics(data, pace()).map((m) => [m.key as string, m]));
  for (const c of charts) {
    const m = byKey.get(c.key);
    c.el.data = [x, m ? m.values : x.map(() => null)];
  }
  if (zoom) applyZoom();
}

function applyZoom() {
  if (!zoom) return;
  for (const c of charts) c.el.setXRange(toX(zoom.start), toX(zoom.end));
}

function onChartZoom(el: GarminChart, r: { min: number; max: number } | null) {
  if (!r || gestureChart !== el) return;
  gestureChart = null;
  setZoom({ start: toSec(r.min), end: toSec(r.max) });
}

function onCursor(idx: number | null) {
  const d = current();
  if (!route || !d) return;
  route.showPoint(idx == null ? null : d.lat?.[idx], idx == null ? null : d.lon?.[idx]);
}

function setZoom(w: Window, opts: { fromSlider?: boolean } = {}) {
  if (!overview) return;
  const step = sliderEl().step ?? 1;
  let start = Math.max(overview.start_s, Math.min(w.start, w.end));
  let end = Math.min(overview.end_s, Math.max(w.start, w.end));
  if (!opts.fromSlider) {
    start = Math.max(overview.start_s, Math.floor(start / step) * step);
    end = Math.min(overview.end_s, Math.ceil(end / step) * step);
  }
  if (end - start < 2) return;
  zoom = { start, end };
  applyZoom();
  if (!opts.fromSlider) sliderEl().value = [start, end];
  route?.highlight(overview, start, end);
  zoomStatus("Loading full resolution…");
  clearTimeout(fetchTimer);
  fetchTimer = setTimeout(() => void fetchWindow(), FETCH_DELAY_MS);
}

async function fetchWindow() {
  const w = zoom;
  if (!w || activityId == null) return;
  const mine = ++seq;
  const garmin = await garminReady;
  const r = await garmin.call<StreamsResult>("garmin_ui_streams_page", {
    activity_id: activityId,
    start_s: Math.max(0, Math.floor(w.start)),
    end_s: Math.ceil(w.end),
    max_points: PAGE_POINTS,
  });
  if (mine !== seq || zoom !== w) return;
  if (r.ok && isStreamsResult(r.data) && r.data.t_s.length > 1) {
    detail = r.data;
    updateChartData();
    zoomStatus(r.data.downsampled ? `${r.data.t_s.length} points` : "full resolution");
  } else {
    zoomStatus(`couldn't load full resolution${r.ok ? "" : `: ${r.error}`}`);
  }
  sendContext();
}

function zoomStatus(what: string) {
  const box = $(".zoom-status");
  box.hidden = false;
  $(".zoom-text").textContent = zoom ? `Zoomed: ${fmtWindow(zoom)}, ${what}` : "";
}

function resetZoom() {
  if (!zoom && !detail) return;
  seq++;
  clearTimeout(fetchTimer);
  zoom = null;
  detail = null;
  updateChartData();
  if (overview) sliderEl().value = [overview.start_s, overview.end_s];
  route?.highlight(null);
  $(".zoom-status").hidden = true;
  sendContext();
}

function sendContext() {
  void garminReady.then((g) => {
    const a = activity?.activity;
    const what = a ? `"${a.name ?? typeLabel(a.type_key)}" (${typeLabel(a.type_key)}, ${a.start_local.slice(0, 10)})` : `activity ${activityId}`;
    const data = current();
    const z = zoom && data ? `Zoomed to ${fmtWindow(zoom)} elapsed${windowSummary(data, zoom, pace()) ? ` (${windowSummary(data, zoom, pace())})` : ""}.` : "Showing the whole activity.";
    const t = tab === "zones" ? "HR and power zones tab open." : "Laps tab open.";
    g.context(`User is viewing ${what}. ${z} X axis: ${xMode}. ${t}`, {
      activity_id: activityId,
      zoom: zoom ? { start_s: Math.round(zoom.start), end_s: Math.round(zoom.end) } : null,
      x_axis: xMode,
      tab,
    });
  });
}
