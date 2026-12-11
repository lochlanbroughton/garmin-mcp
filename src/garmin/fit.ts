import { Decoder, Stream } from "@garmin/fitsdk";
import { unzipSync } from "fflate";
import { lttbIndices, pick } from "../lib/lttb.ts";
import { GarminError } from "./client.ts";
import { ToolError } from "../lib/errors.ts";
import type { GarminService } from "./service.ts";

/** Columns in `ParsedActivity.records`; each is aligned with `t_s` and omitted when entirely empty. */
export const RECORD_COLUMNS = [
  "distance_m",
  "hr_bpm",
  "speed_mps",
  "power_w",
  "cadence",
  "elevation_m",
  "temperature_c",
  "lat",
  "lon",
] as const;
export type RecordColumn = (typeof RECORD_COLUMNS)[number];
export type Series = Array<number | null>;
export type Records = { t_s: number[] } & Partial<Record<RecordColumn, Series>>;

export interface ParsedLap {
  index: number;
  start_s: number;
  duration_s: number;
  distance_m: number | null;
  avg_hr_bpm: number | null;
  max_hr_bpm: number | null;
  avg_speed_mps: number | null;
  avg_power_w: number | null;
  elevation_gain_m: number | null;
}

export interface ParsedSession {
  sport: string | null;
  sub_sport: string | null;
  start_s: number;
  duration_s: number | null;
  elapsed_s: number | null;
  distance_m: number | null;
  avg_hr_bpm: number | null;
  max_hr_bpm: number | null;
  avg_speed_mps: number | null;
  max_speed_mps: number | null;
  avg_power_w: number | null;
  normalized_power_w: number | null;
  ftp_w: number | null;
  avg_cadence: number | null;
  elevation_gain_m: number | null;
  elevation_loss_m: number | null;
  calories: number | null;
}

/** Compact, JSON-friendly result of parsing an activity's FIT file. */
export interface ParsedActivity {
  v: 1;
  /** Epoch ms of the first record (or the session start). `t_s` is relative to this. */
  start_ms: number;
  sport: string | null;
  sub_sport: string | null;
  device: { manufacturer: string | null; product: string | null } | null;
  /** True when the record streams were thinned to fit the cache; laps and sessions are exact. */
  downsampled: boolean;
  /** Cadence unit: "spm" (steps/min, running and walking) or "rpm". */
  cadence_unit: "spm" | "rpm";
  records: Records;
  laps: ParsedLap[];
  sessions: ParsedSession[];
}

type AnyMesg = Record<string, unknown>;

const SEMICIRCLE_TO_DEG = 180 / 2 ** 31;
const STEP_SPORTS = new Set(["running", "walking", "hiking", "trailRunning", "treadmillRunning", "mountaineering"]);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const round = (v: number | null, digits: number): number | null => {
  if (v === null) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
const ms = (v: unknown): number | null => (v instanceof Date ? v.getTime() : typeof v === "number" ? v : null);
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** Extracts the single .fit from Garmin's download ZIP. Accepts a bare FIT too. */
export function extractFit(bytes: Uint8Array): Uint8Array {
  // ZIP local file header: "PK\x03\x04".
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(bytes, { filter: (f) => f.name.toLowerCase().endsWith(".fit") });
    } catch {
      throw new GarminError("SCHEMA_MISMATCH", "The activity download is not a readable ZIP");
    }
    const first = Object.values(files)[0];
    if (!first) throw new GarminError("NOT_FOUND", "The activity download contains no FIT file");
    return first;
  }
  return bytes;
}

/** Decodes a FIT file (or Garmin's ZIP of one) into a compact columnar form. */
export function parseFit(input: ArrayBuffer | Uint8Array): ParsedActivity {
  const fit = extractFit(input instanceof Uint8Array ? input : new Uint8Array(input));
  const stream = Stream.fromByteArray(fit);
  if (!Decoder.isFIT(stream)) throw new GarminError("SCHEMA_MISMATCH", "The activity file is not a FIT file");
  const { messages } = new Decoder(stream).read({
    applyScaleAndOffset: true,
    expandSubFields: true,
    expandComponents: true,
    convertTypesToStrings: true,
    convertDateTimesToDates: true,
    mergeHeartRates: true,
    includeUnknownData: false,
  });
  const recordMesgs = (messages.recordMesgs ?? []) as AnyMesg[];
  const lapMesgs = (messages.lapMesgs ?? []) as AnyMesg[];
  const sessionMesgs = (messages.sessionMesgs ?? []) as AnyMesg[];
  const fileId = ((messages.fileIdMesgs ?? []) as AnyMesg[])[0];
  const sport0 = ((messages.sportMesgs ?? []) as AnyMesg[])[0];

  const firstRecordMs = recordMesgs.map((r) => ms(r.timestamp)).find((t) => t !== null) ?? null;
  const sessionStartMs = sessionMesgs.map((s) => ms(s.startTime)).find((t) => t !== null) ?? null;
  const start_ms = firstRecordMs ?? sessionStartMs ?? ms(fileId?.timeCreated) ?? 0;
  const rel = (t: unknown) => {
    const v = ms(t);
    return v === null ? null : Math.round((v - start_ms) / 100) / 10;
  };

  const sport = str(sessionMesgs[0]?.sport ?? sport0?.sport);
  const sub_sport = str(sessionMesgs[0]?.subSport ?? sport0?.subSport);
  const stepCadence = sport !== null && STEP_SPORTS.has(sport);

  // Records → columns.
  const t_s: number[] = [];
  const cols: Record<RecordColumn, Series> = {
    distance_m: [],
    hr_bpm: [],
    speed_mps: [],
    power_w: [],
    cadence: [],
    elevation_m: [],
    temperature_c: [],
    lat: [],
    lon: [],
  };
  for (const r of recordMesgs) {
    const t = rel(r.timestamp);
    if (t === null) continue;
    t_s.push(t);
    cols.distance_m.push(round(num(r.distance), 1));
    cols.hr_bpm.push(num(r.heartRate));
    cols.speed_mps.push(round(num(r.enhancedSpeed) ?? num(r.speed), 3));
    cols.power_w.push(num(r.power));
    const cad = num(r.cadence);
    const frac = num(r.fractionalCadence) ?? 0;
    cols.cadence.push(cad === null ? null : round(stepCadence ? (cad + frac) * 2 : cad + frac, 1));
    cols.elevation_m.push(round(num(r.enhancedAltitude) ?? num(r.altitude), 1));
    cols.temperature_c.push(num(r.temperature));
    const lat = num(r.positionLat);
    const lon = num(r.positionLong);
    cols.lat.push(lat === null ? null : round(lat * SEMICIRCLE_TO_DEG, 6));
    cols.lon.push(lon === null ? null : round(lon * SEMICIRCLE_TO_DEG, 6));
  }
  const records: Records = { t_s };
  for (const k of RECORD_COLUMNS) if (cols[k].some((v) => v !== null)) records[k] = cols[k];

  const laps: ParsedLap[] = lapMesgs.map((l, i) => ({
    index: i + 1,
    start_s: rel(l.startTime) ?? 0,
    duration_s: round(num(l.totalTimerTime) ?? num(l.totalElapsedTime) ?? 0, 1)!,
    distance_m: round(num(l.totalDistance), 1),
    avg_hr_bpm: num(l.avgHeartRate),
    max_hr_bpm: num(l.maxHeartRate),
    avg_speed_mps: round(num(l.enhancedAvgSpeed) ?? num(l.avgSpeed), 3),
    avg_power_w: num(l.avgPower),
    elevation_gain_m: num(l.totalAscent),
  }));

  const sessions: ParsedSession[] = sessionMesgs.map((s) => ({
    sport: str(s.sport),
    sub_sport: str(s.subSport),
    start_s: rel(s.startTime) ?? 0,
    duration_s: round(num(s.totalTimerTime), 1),
    elapsed_s: round(num(s.totalElapsedTime), 1),
    distance_m: round(num(s.totalDistance), 1),
    avg_hr_bpm: num(s.avgHeartRate),
    max_hr_bpm: num(s.maxHeartRate),
    avg_speed_mps: round(num(s.enhancedAvgSpeed) ?? num(s.avgSpeed), 3),
    max_speed_mps: round(num(s.enhancedMaxSpeed) ?? num(s.maxSpeed), 3),
    avg_power_w: num(s.avgPower),
    normalized_power_w: num(s.normalizedPower),
    ftp_w: num(s.thresholdPower),
    avg_cadence: num(s.avgCadence),
    elevation_gain_m: num(s.totalAscent),
    elevation_loss_m: num(s.totalDescent),
    calories: num(s.totalCalories),
  }));

  return {
    v: 1,
    start_ms,
    sport,
    sub_sport,
    device: fileId ? { manufacturer: str(fileId.manufacturer), product: str(fileId.garminProduct ?? fileId.product) } : null,
    downsampled: false,
    cadence_unit: stepCadence ? "spm" : "rpm",
    records,
    laps,
    sessions,
  };
}

/** The column LTTB keys on when thinning: the most "shape-defining" stream available. */
export function primaryColumn(records: Records): RecordColumn | null {
  for (const k of ["hr_bpm", "speed_mps", "power_w", "elevation_m", "distance_m"] as const) if (records[k]) return k;
  return null;
}

/** Applies one index selection to every column so arrays stay aligned. */
export function selectRecords(records: Records, idx: number[]): Records {
  const out: Records = { t_s: pick(records.t_s, idx) };
  for (const k of RECORD_COLUMNS) {
    const c = records[k];
    if (c) out[k] = pick(c, idx);
  }
  return out;
}

/** LTTB-downsamples records to `maxPoints`, keyed on `on` (default: the primary column) over `x` (default time). */
export function downsampleRecords(
  records: Records,
  maxPoints: number,
  opts: { on?: RecordColumn | null; x?: "time" | "distance" } = {},
): { records: Records; downsampled: boolean } {
  const n = records.t_s.length;
  if (n <= maxPoints) return { records, downsampled: false };
  const on = opts.on === undefined ? primaryColumn(records) : opts.on;
  const y: Series = (on && records[on]) || records.t_s;
  let x: ArrayLike<number> = records.t_s;
  if (opts.x === "distance" && records.distance_m) {
    // Distance can have nulls; carry forward so x stays monotonic.
    let last = 0;
    x = records.distance_m.map((d) => (d === null ? last : (last = Math.max(last, d))));
  }
  return { records: selectRecords(records, lttbIndices(x, y, maxPoints)), downsampled: true };
}

/** Slices records to samples with start_s <= t_s <= end_s. */
export function windowRecords(records: Records, start_s: number, end_s: number): Records {
  const idx: number[] = [];
  records.t_s.forEach((t, i) => {
    if (t >= start_s && t <= end_s) idx.push(i);
  });
  return selectRecords(records, idx);
}

const CACHE_TTL_MS = 30 * 24 * 3600_000;
/** SQLite Durable Object values are capped at 2 MB; leave headroom. */
const MAX_CACHE_JSON = 1_500_000;

/** Thins records until the JSON fits the cache value limit. */
export function fitForCache(p: ParsedActivity): ParsedActivity {
  let size = JSON.stringify(p).length;
  if (size <= MAX_CACHE_JSON) return p;
  let target = Math.floor((p.records.t_s.length * MAX_CACHE_JSON) / size / 1.1);
  let out = p;
  for (let i = 0; i < 4 && size > MAX_CACHE_JSON; i++) {
    out = { ...p, downsampled: true, records: downsampleRecords(p.records, Math.max(target, 100)).records };
    size = JSON.stringify(out).length;
    target = Math.floor(target * 0.8);
  }
  return out;
}

export const fitCacheKey = (activityId: number) => `fit:${activityId}`;

/**
 * The parsed FIT for an activity: from the vault cache (30 days) when present, else downloaded,
 * parsed and cached. One upstream call on a miss.
 */
export async function getParsedActivity(garmin: GarminService, activityId: number, opts: { fresh?: boolean } = {}): Promise<ParsedActivity> {
  const key = fitCacheKey(activityId);
  if (!opts.fresh) {
    const hit = await garmin.vault.cacheGet(key);
    if (hit && (hit.value as ParsedActivity)?.v === 1) {
      garmin.cacheHits++;
      return hit.value as ParsedActivity;
    }
  }
  const zip = await garmin.downloadActivityFit(activityId);
  const parsed = fitForCache(parseFit(zip));
  await garmin.vault.cachePut(key, parsed, CACHE_TTL_MS);
  return parsed;
}

// ---------- analysis over records ----------

/** Longest gap (s) one sample is allowed to account for; longer gaps are pauses or dropouts. */
const MAX_SAMPLE_DT = 30;

/** Seconds each sample stands for (time to the next sample, capped). */
export function sampleDurations(t_s: number[]): number[] {
  const out = new Array<number>(t_s.length).fill(0);
  for (let i = 0; i < t_s.length - 1; i++) out[i] = Math.min(Math.max(t_s[i + 1]! - t_s[i]!, 0), MAX_SAMPLE_DT);
  if (t_s.length > 1) out[t_s.length - 1] = Math.min(out[t_s.length - 2]!, MAX_SAMPLE_DT);
  else if (t_s.length === 1) out[0] = 1;
  return out;
}

/**
 * Time in zone from a sample series. `floors` are ascending zone lower bounds (zone 1..N); `top` is the
 * upper bound of the last zone (null when open). Time below zone 1 is reported as zone 0 when present.
 */
export function timeInZones(
  t_s: number[],
  values: Series,
  floors: number[],
  top: number | null,
): Array<{ zone: number; low: number; high: number | null; seconds: number }> {
  const dts = sampleDurations(t_s);
  const secs = new Array<number>(floors.length + 1).fill(0);
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null || v === undefined) continue;
    let z = 0;
    for (let k = 0; k < floors.length; k++) if (v >= floors[k]!) z = k + 1;
    secs[z]! += dts[i]!;
  }
  const out: Array<{ zone: number; low: number; high: number | null; seconds: number }> = [];
  if (secs[0]! > 0) out.push({ zone: 0, low: 0, high: floors[0] ?? null, seconds: Math.round(secs[0]!) });
  floors.forEach((low, k) => out.push({ zone: k + 1, low, high: k + 1 < floors.length ? floors[k + 1]! : top, seconds: Math.round(secs[k + 1]!) }));
  return out;
}

/** Monotonic distance (nulls carried forward, never decreasing). Null when the activity has no distance. */
export function monotonicDistance(records: Records): number[] | null {
  const d = records.distance_m;
  if (!d) return null;
  let last = 0;
  return d.map((v) => (v === null ? last : (last = Math.max(last, v))));
}

/** Elapsed seconds at which distance first reaches `target` (linear interpolation), or null. */
export function timeAtDistance(t_s: number[], dist: number[], target: number, from = 0): { t: number; i: number } | null {
  for (let i = Math.max(from, 1); i < dist.length; i++) {
    if (dist[i]! >= target) {
      const d0 = dist[i - 1]!;
      const d1 = dist[i]!;
      const t0 = t_s[i - 1]!;
      const t1 = t_s[i]!;
      const f = d1 > d0 ? (target - d0) / (d1 - d0) : 1;
      return { t: t0 + f * (t1 - t0), i: i - 1 };
    }
  }
  if (dist.length && dist[0]! >= target) return { t: t_s[0]!, i: 0 };
  return null;
}

/** Duration-weighted mean of `values` over samples with ta <= t < tb. */
export function meanBetween(t_s: number[], values: Series | undefined, ta: number, tb: number, dts = sampleDurations(t_s)): number | null {
  if (!values) return null;
  let sum = 0;
  let w = 0;
  for (let i = 0; i < t_s.length; i++) {
    const t = t_s[i]!;
    if (t < ta) continue;
    if (t >= tb) break;
    const v = values[i];
    if (v === null || v === undefined) continue;
    const wi = dts[i]! || 1;
    sum += v * wi;
    w += wi;
  }
  return w ? sum / w : null;
}

/** Sum of positive elevation changes over samples with ta <= t <= tb. */
export function gainBetween(t_s: number[], elev: Series | undefined, ta: number, tb: number): number | null {
  if (!elev) return null;
  let gain = 0;
  let prev: number | null = null;
  for (let i = 0; i < t_s.length; i++) {
    const t = t_s[i]!;
    if (t < ta) continue;
    if (t > tb) break;
    const e = elev[i];
    if (e === null || e === undefined) continue;
    if (prev !== null && e > prev) gain += e - prev;
    prev = e;
  }
  return gain;
}

export interface Split {
  index: number;
  end_distance_m: number;
  duration_s: number;
  avg_speed_mps: number | null;
  avg_hr_bpm: number | null;
  elevation_gain_m: number | null;
}

/** Fixed-distance splits (e.g. per km) from the record streams. The last partial split is included if ≥ 10% long. */
export function distanceSplits(records: Records, splitM: number): Split[] {
  const dist = monotonicDistance(records);
  if (!dist || !dist.length) return [];
  const t = records.t_s;
  const dts = sampleDurations(t);
  const total = dist[dist.length - 1]!;
  const out: Split[] = [];
  let prevT = t[0]!;
  let prevD = 0;
  let from = 0;
  for (let k = 1; prevD < total; k++) {
    let target = k * splitM;
    let at = timeAtDistance(t, dist, target, from);
    if (!at) {
      if (total - prevD < splitM * 0.1) break;
      target = total;
      at = { t: t[t.length - 1]!, i: t.length - 1 };
    }
    const dur = at.t - prevT;
    out.push({
      index: k,
      end_distance_m: Math.round(target),
      duration_s: Math.round(dur * 10) / 10,
      avg_speed_mps: dur > 0 ? Math.round(((target - prevD) / dur) * 1000) / 1000 : null,
      avg_hr_bpm: roundOrNull(meanBetween(t, records.hr_bpm, prevT, at.t, dts), 0),
      elevation_gain_m: roundOrNull(gainBetween(t, records.elevation_m, prevT, at.t), 1),
    });
    prevT = at.t;
    prevD = target;
    from = at.i;
    if (target >= total) break;
  }
  return out;
}

function roundOrNull(v: number | null, digits: number): number | null {
  return v === null ? null : round(v, digits);
}

/** Elapsed time, mean HR and mean speed at each distance in `grid` (bins end at each grid point). */
export function atDistances(records: Records, grid: number[]): { elapsed_s: Series; hr_bpm: Series; speed_mps: Series } {
  const dist = monotonicDistance(records);
  const out = { elapsed_s: [] as Series, hr_bpm: [] as Series, speed_mps: [] as Series };
  if (!dist) {
    for (const _ of grid) (out.elapsed_s.push(null), out.hr_bpm.push(null), out.speed_mps.push(null));
    return out;
  }
  const t = records.t_s;
  const dts = sampleDurations(t);
  let prevT = t[0] ?? 0;
  let prevD = 0;
  let from = 0;
  for (const d of grid) {
    const at = timeAtDistance(t, dist, d, from);
    if (!at) {
      out.elapsed_s.push(null);
      out.hr_bpm.push(null);
      out.speed_mps.push(null);
      continue;
    }
    const dur = at.t - prevT;
    out.elapsed_s.push(Math.round(at.t));
    out.hr_bpm.push(roundOrNull(meanBetween(t, records.hr_bpm, prevT, at.t, dts), 0));
    out.speed_mps.push(dur > 0 ? Math.round(((d - prevD) / dur) * 1000) / 1000 : null);
    prevT = at.t;
    prevD = d;
    from = at.i;
  }
  return out;
}

// ---------- files (also served as garmin://activity/{id}/file.{fit,gpx,csv} and streams.json) ----------

const FILE_MIME = { fit: "application/vnd.ant.fit", gpx: "application/gpx+xml", csv: "text/csv", json: "application/json" } as const;
/** "streams" (alias "json") is the full-resolution streams.json. */
export type ActivityFileFormat = "fit" | "gpx" | "csv" | "streams" | "json";

function toBase64(bytes: Uint8Array): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

export function toGpx(id: number, p: ParsedActivity): string {
  const r = p.records;
  const pts: string[] = [];
  for (let i = 0; i < r.t_s.length; i++) {
    const lat = r.lat?.[i];
    const lon = r.lon?.[i];
    if (lat === null || lat === undefined || lon === null || lon === undefined) continue;
    const ele = r.elevation_m?.[i];
    const hr = r.hr_bpm?.[i];
    const cad = r.cadence?.[i];
    const time = new Date(p.start_ms + r.t_s[i]! * 1000).toISOString();
    const ext =
      (hr ?? null) !== null || (cad ?? null) !== null
        ? `<extensions><gpxtpx:TrackPointExtension>${hr != null ? `<gpxtpx:hr>${Math.round(hr)}</gpxtpx:hr>` : ""}${cad != null ? `<gpxtpx:cad>${Math.round(cad)}</gpxtpx:cad>` : ""}</gpxtpx:TrackPointExtension></extensions>`
        : "";
    pts.push(`<trkpt lat="${lat}" lon="${lon}">${ele != null ? `<ele>${ele}</ele>` : ""}<time>${time}</time>${ext}</trkpt>`);
  }
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="garmin-mcp" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">`,
    `<metadata><time>${new Date(p.start_ms).toISOString()}</time></metadata>`,
    `<trk><name>Garmin activity ${id}</name><type>${xml(p.sport ?? "activity")}</type><trkseg>`,
    ...pts,
    `</trkseg></trk></gpx>`,
    "",
  ].join("\n");
}

export function toCsv(p: ParsedActivity): string {
  const cols = RECORD_COLUMNS.filter((c) => p.records[c]);
  const lines = [["timestamp", "t_s", ...cols].join(",")];
  for (let i = 0; i < p.records.t_s.length; i++) {
    const t = p.records.t_s[i]!;
    lines.push([new Date(p.start_ms + t * 1000).toISOString(), t, ...cols.map((c) => p.records[c]![i] ?? "")].join(","));
  }
  return lines.join("\n") + "\n";
}

/**
 * Contents for `garmin://activity/{id}/file.{fit,gpx,csv}` and (format "streams") `garmin://activity/{id}/streams.json`.
 * "fit" downloads the original file (one upstream call) and refreshes the parsed cache from it; the others
 * are built from the cached parse.
 */
export async function readActivityFile(
  garmin: GarminService,
  id: number,
  format: ActivityFileFormat,
): Promise<{ mimeType: string; text?: string; blob?: string }> {
  if (format === "fit") {
    const zip = new Uint8Array(await garmin.downloadActivityFit(id));
    const fit = extractFit(zip);
    try {
      await garmin.vault.cachePut(fitCacheKey(id), fitForCache(parseFit(fit)), CACHE_TTL_MS);
    } catch {
      /* the raw file is still useful even if our parser can't read it */
    }
    return { mimeType: FILE_MIME.fit, blob: toBase64(fit) };
  }
  const p = await getParsedActivity(garmin, id);
  if (format === "gpx") {
    if (!p.records.lat) throw new ToolError("NOT_FOUND", "This activity has no GPS track, so there is no GPX; use format csv");
    return { mimeType: FILE_MIME.gpx, text: toGpx(id, p) };
  }
  if (format === "csv") return { mimeType: FILE_MIME.csv, text: toCsv(p) };
  return {
    mimeType: FILE_MIME.json,
    text: JSON.stringify({
      activity_id: id,
      downsampled: p.downsampled,
      start_s: p.records.t_s[0] ?? 0,
      end_s: p.records.t_s.at(-1) ?? 0,
      ...p.records,
      cadence_unit: p.cadence_unit,
      start_ms: p.start_ms,
    }),
  };
}


