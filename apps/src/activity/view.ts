import type { ActivityResult, ActivitySummary, Lap, ZoneTime } from "../../../src/apps/contract.ts";
import { escapeHtml, fmtDuration, fmtKm, fmtNumber } from "../shared/format.ts";
import { fmtPaceOrSpeed, usesPace } from "./model.ts";

const tile = (label: string, value: string, sub = "") =>
  `<div class="tile"><div class="tile-label">${escapeHtml(label)}</div><div class="tile-value">${escapeHtml(value)}</div>${
    sub ? `<div class="tile-sub muted">${escapeHtml(sub)}</div>` : ""
  }</div>`;

export function tilesHtml(a: ActivitySummary): string {
  const pace = usesPace(a.type_key);
  return [
    tile("Distance", fmtKm(a.distance_m)),
    tile("Duration", fmtDuration(a.duration_s), a.moving_duration_s != null ? `${fmtDuration(a.moving_duration_s)} moving` : ""),
    tile(pace ? "Avg pace" : "Avg speed", fmtPaceOrSpeed(a.avg_speed_mps, pace)),
    tile("Avg HR", fmtNumber(a.avg_hr_bpm, 0, "bpm"), a.max_hr_bpm != null ? `max ${Math.round(a.max_hr_bpm)}` : ""),
    tile("Elevation gain", fmtNumber(a.elevation_gain_m, 0, "m")),
    tile("Avg power", fmtNumber(a.avg_power_w, 0, "W")),
    tile("Aerobic TE", fmtNumber(a.aerobic_te, 1)),
    tile("Anaerobic TE", fmtNumber(a.anaerobic_te, 1)),
  ].join("");
}

export function lapsHtml(laps: Lap[] | undefined, typeKey: string): string {
  if (!laps?.length) return `<p class="muted">No laps recorded.</p>`;
  const pace = usesPace(typeKey);
  const rows = laps
    .map(
      (l) => `<tr>
        <td><button type="button" class="lap-zoom" data-start="${l.start_s}" data-end="${l.start_s + l.duration_s}" aria-label="Zoom to lap ${l.index}">${l.index}</button></td>
        <td>${fmtKm(l.distance_m)}</td>
        <td>${fmtDuration(l.duration_s)}</td>
        <td>${fmtPaceOrSpeed(l.avg_speed_mps, pace)}</td>
        <td>${fmtNumber(l.avg_hr_bpm)}</td>
        <td>${fmtNumber(l.avg_power_w)}</td>
        <td>${fmtNumber(l.elevation_gain_m)}</td>
      </tr>`,
    )
    .join("");
  return `<div class="table-scroll" role="region" aria-label="Laps table" tabindex="0"><table class="data">
    <thead><tr><th scope="col">Lap</th><th scope="col">Distance</th><th scope="col">Time</th><th scope="col">${pace ? "Pace" : "Speed"}</th><th scope="col">Avg HR</th><th scope="col">Power (W)</th><th scope="col">Elev. (m)</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function zoneList(title: string, zones: ZoneTime[] | undefined, unit: string): string {
  if (!zones?.length) return "";
  const total = zones.reduce((a, z) => a + z.seconds, 0) || 1;
  const max = Math.max(...zones.map((z) => z.seconds)) || 1;
  const items = zones
    .map((z) => {
      const pct = Math.round((z.seconds / total) * 100);
      const range = z.high == null ? `${z.low}+ ${unit}` : `${z.low}–${z.high} ${unit}`;
      return `<li class="zone" data-zone="${Math.min(5, Math.max(1, z.zone))}">
        <span class="zone-label"><b>Z${z.zone}</b> <span class="muted">${range}</span></span>
        <span class="zone-track" aria-hidden="true"><span class="zone-bar" style="width:${((z.seconds / max) * 100).toFixed(1)}%"></span></span>
        <span class="zone-value">${fmtDuration(z.seconds)} <span class="muted">${pct}%</span></span>
      </li>`;
    })
    .join("");
  return `<section class="zones-group"><h3>${title}</h3><ul class="zones" aria-label="${title}">${items}</ul></section>`;
}

export function zonesHtml(r: ActivityResult): string {
  const html = zoneList("Heart rate zones", r.hr_zones, "bpm") + zoneList("Power zones", r.power_zones, "W");
  return html || `<p class="muted">No zone data for this activity.</p>`;
}

export const SKELETON = `
<header class="act-header">
  <h1 class="act-title"></h1>
  <p class="act-meta muted"></p>
</header>
<div class="act-notice" role="status"></div>
<div class="tiles"></div>
<section class="act-main" aria-label="Streams">
  <div class="act-charts-col">
    <div class="act-toolbar">
      <ui-segmented-control class="xmode" aria-label="X axis" default-value="time">
        <ui-segmented-control-indicator></ui-segmented-control-indicator>
        <ui-segmented-control-item value="time">Time</ui-segmented-control-item>
        <ui-segmented-control-item value="distance">Distance</ui-segmented-control-item>
      </ui-segmented-control>
      <div class="zoom-status" hidden>
        <span class="zoom-text" aria-live="polite"></span>
        <ui-button class="zoom-reset"><button type="button">Reset zoom</button></ui-button>
      </div>
    </div>
    <ui-field class="zoom-field">
      <ui-slider class="zoom-slider" min="0" max="100" default-value="0/100">
        <div class="zoom-row">
          <ui-field-label>Zoom window</ui-field-label>
          <ui-slider-value></ui-slider-value>
        </div>
        <ui-slider-control>
          <ui-slider-track>
            <ui-slider-indicator></ui-slider-indicator>
            <ui-slider-thumb aria-label="Window start"></ui-slider-thumb>
            <ui-slider-thumb aria-label="Window end"></ui-slider-thumb>
          </ui-slider-track>
        </ui-slider-control>
      </ui-slider>
    </ui-field>
    <p class="hint muted">Drag across a chart to zoom, double-click to reset.</p>
    <div class="charts"><p class="muted loading">Loading streams…</p></div>
  </div>
  <figure class="act-route"></figure>
</section>
<ui-tabs class="act-tabs" default-value="laps">
  <ui-tabs-list aria-label="Activity details">
    <ui-tabs-tab value="laps"><button type="button">Laps</button></ui-tabs-tab>
    <ui-tabs-tab value="zones"><button type="button">Zones</button></ui-tabs-tab>
    <ui-tabs-indicator></ui-tabs-indicator>
  </ui-tabs-list>
  <ui-tabs-panel value="laps"></ui-tabs-panel>
  <ui-tabs-panel value="zones"></ui-tabs-panel>
</ui-tabs>`;
