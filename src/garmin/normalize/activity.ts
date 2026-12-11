import type { ActivitySummaryDTO, ActivityWorkoutDTO, SummarizedActivityDTO } from "../schemas/generated.ts";
import type { ActivitySummary } from "../../apps/contract.ts";
import { userText } from "../../lib/untrusted.ts";

const n = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r = (v: number | null | undefined, digits = 1): number | null => {
  const x = n(v);
  if (x === null) return null;
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

/**
 * Garmin gives start time as two offset-less strings, local and GMT ("2026-01-02 03:04:05" or
 * "2026-01-02T03:04:05.0"). Their difference is the UTC offset in effect at the activity, which is
 * more accurate than the profile timezone for activities recorded while travelling.
 */
export function localIso(local: string | null | undefined, gmt: string | null | undefined): { iso: string; date: string; epoch_ms: number | null } | null {
  if (!local) return null;
  const l = parseNaive(local);
  if (l === null) return null;
  const base = new Date(l).toISOString().slice(0, 19);
  const g = gmt ? parseNaive(gmt) : null;
  if (g === null) return { iso: base, date: base.slice(0, 10), epoch_ms: null };
  const offMin = Math.round((l - g) / 60_000);
  const sign = offMin >= 0 ? "+" : "-";
  const abs = Math.abs(offMin);
  const off = `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  return { iso: base + off, date: base.slice(0, 10), epoch_ms: g };
}

function parseNaive(s: string): number | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(s);
  if (!m) return null;
  const t = Date.parse(`${m[1]}T${m[2]}Z`);
  return Number.isFinite(t) ? t : null;
}

/** One concise row for garmin_activities_search. */
export function normalizeActivityRow(a: SummarizedActivityDTO) {
  const start = localIso(a.startTimeLocal, a.startTimeGMT);
  return {
    id: a.activityId ?? 0,
    name: userText(a.activityName),
    type_key: a.activityType?.typeKey ?? "unknown",
    start_local: start?.iso ?? null,
    date: start?.date ?? null,
    duration_s: r(a.duration),
    distance_m: r(a.distance),
    avg_hr_bpm: r(a.averageHR, 0),
    elevation_gain_m: r(a.elevationGain),
    calories: r(a.calories, 0),
    aerobic_te: r(a.aerobicTrainingEffect),
  };
}
export type ActivityRow = ReturnType<typeof normalizeActivityRow>;

/** Contract `ActivitySummary` from the activity.get DTO. */
export function normalizeActivitySummary(a: ActivitySummaryDTO): ActivitySummary {
  const s = a.summaryDTO ?? {};
  const start = localIso(s.startTimeLocal, s.startTimeGMT);
  return {
    id: a.activityId ?? 0,
    name: userText(a.activityName),
    type_key: a.activityTypeDTO?.typeKey ?? "unknown",
    start_local: start?.iso ?? "",
    duration_s: r(s.duration) ?? 0,
    moving_duration_s: r(s.movingDuration),
    distance_m: r(s.distance),
    elevation_gain_m: r(s.elevationGain),
    elevation_loss_m: r(s.elevationLoss),
    avg_hr_bpm: r(s.averageHR, 0),
    max_hr_bpm: r(s.maxHR, 0),
    avg_speed_mps: r(s.averageSpeed, 3),
    max_speed_mps: r(s.maxSpeed, 3),
    avg_power_w: r(s.averagePower, 0),
    avg_cadence: r(s.averageRunCadence ?? s.averageBikeCadence ?? s.averageSwimCadence, 1),
    calories: r(s.calories, 0),
    aerobic_te: r(s.trainingEffect),
    anaerobic_te: r(s.anaerobicTrainingEffect),
  };
}

/** FTP Garmin recorded with the activity, if any (watts). */
export function activityFtp(a: ActivitySummaryDTO): number | null {
  return n(a.summaryDTO?.functionalThresholdPower);
}

/** Decodes Garmin's workout target encoding (HR: %max or bpm+100; power: %FTP or W+1000). */
function target(type: string | null | undefined, v: number | null | undefined): { value: number; unit: string } | null {
  const x = n(v);
  if (x === null || !type) return null;
  switch (type.toUpperCase()) {
    case "HEART_RATE":
      return x > 100 ? { value: x - 100, unit: "bpm" } : { value: x, unit: "pct_max_hr" };
    case "POWER":
      return x > 1000 ? { value: x - 1000, unit: "w" } : { value: x, unit: "pct_ftp" };
    case "SPEED":
      return { value: Math.round(x * 1000) / 1000, unit: "mps" };
    case "CADENCE":
      return { value: x, unit: "per_min" };
    default:
      return { value: x, unit: "" };
  }
}

export function normalizeWorkouts(list: ActivityWorkoutDTO[]) {
  return list.map((w) => ({
    name: userText(w.workoutName),
    sport: w.sport ?? null,
    steps: (w.steps ?? []).map((s) => ({
      index: s.stepIndex ?? null,
      intensity: s.intensity ?? null,
      name: userText(s.name),
      duration_type: s.durationType ?? null,
      duration_value: n(s.durationValue),
      target_type: s.targetType ?? null,
      target_low: target(s.targetType, s.targetValueLow),
      target_high: target(s.targetType, s.targetValueHigh),
      notes: userText(s.notes),
    })),
  }));
}
