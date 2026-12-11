import type { StreamsResult } from "../../../src/apps/contract.ts";

const SVG = "http://www.w3.org/2000/svg";
const W = 1000;
const PAD = 24;

export type Projection = { x: (lon: number) => number; y: (lat: number) => number; width: number; height: number };

export function project(lat: (number | null)[], lon: (number | null)[]): Projection | null {
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (let i = 0; i < lat.length; i++) {
    const a = lat[i];
    const o = lon[i];
    if (a == null || o == null) continue;
    minLat = Math.min(minLat, a);
    maxLat = Math.max(maxLat, a);
    minLon = Math.min(minLon, o);
    maxLon = Math.max(maxLon, o);
  }
  if (!Number.isFinite(minLat)) return null;
  const k = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max((maxLon - minLon) * k, 1e-9);
  const spanY = Math.max(maxLat - minLat, 1e-9);
  const height = Math.min(W, Math.max(W * 0.4, (W * spanY) / spanX));
  const scale = Math.min((W - 2 * PAD) / spanX, (height - 2 * PAD) / spanY);
  const offX = (W - spanX * scale) / 2;
  const offY = (height - spanY * scale) / 2;
  return {
    width: W,
    height,
    x: (o) => offX + (o - minLon) * k * scale,
    y: (a) => height - offY - (a - minLat) * scale,
  };
}

function pathFor(p: Projection, lat: (number | null)[], lon: (number | null)[], from = 0, to = lat.length): string {
  let d = "";
  let pen = false;
  for (let i = from; i < to; i++) {
    const a = lat[i];
    const o = lon[i];
    if (a == null || o == null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${p.x(o).toFixed(1)} ${p.y(a).toFixed(1)}`;
    pen = true;
  }
  return d;
}

const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) => {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

export class RouteMap {
  readonly svg: SVGSVGElement;
  #proj: Projection;
  #highlight: SVGPathElement;
  #dot: SVGCircleElement;

  private constructor(overview: StreamsResult, proj: Projection) {
    this.#proj = proj;
    const lat = overview.lat!;
    const lon = overview.lon!;
    const first = lat.findIndex((v, i) => v != null && lon[i] != null);
    let last = lat.length - 1;
    while (last > 0 && (lat[last] == null || lon[last] == null)) last--;
    this.svg = el("svg", { viewBox: `0 0 ${proj.width} ${proj.height.toFixed(0)}`, preserveAspectRatio: "xMidYMid meet", role: "img", class: "route-svg" });
    this.svg.setAttribute("aria-label", "Route map: the GPS track from start (filled dot) to finish (ringed dot).");
    this.svg.append(
      el("path", { d: pathFor(proj, lat, lon), class: "route-line" }),
      (this.#highlight = el("path", { d: "", class: "route-highlight" })),
      el("circle", { cx: proj.x(lon[last]!), cy: proj.y(lat[last]!), r: 36, class: "route-finish" }),
      el("circle", { cx: proj.x(lon[first]!), cy: proj.y(lat[first]!), r: 22, class: "route-start" }),
      (this.#dot = el("circle", { r: 30, class: "route-dot", visibility: "hidden" })),
    );
  }

  static create(overview: StreamsResult): RouteMap | null {
    if (!overview.lat || !overview.lon) return null;
    const proj = project(overview.lat, overview.lon);
    return proj ? new RouteMap(overview, proj) : null;
  }

  showPoint(lat: number | null | undefined, lon: number | null | undefined) {
    if (lat == null || lon == null) {
      this.#dot.setAttribute("visibility", "hidden");
      return;
    }
    this.#dot.setAttribute("cx", this.#proj.x(lon).toFixed(1));
    this.#dot.setAttribute("cy", this.#proj.y(lat).toFixed(1));
    this.#dot.setAttribute("visibility", "visible");
  }

  highlight(s: StreamsResult | null, start = 0, end = Infinity) {
    if (!s?.lat || !s.lon) return this.#highlight.setAttribute("d", "");
    const from = s.t_s.findIndex((t) => t >= start);
    let to = s.t_s.findIndex((t) => t > end);
    if (to < 0) to = s.t_s.length;
    this.#highlight.setAttribute("d", from < 0 ? "" : pathFor(this.#proj, s.lat, s.lon, from, to));
  }
}
