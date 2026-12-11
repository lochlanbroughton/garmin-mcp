import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { APPS, SleepNightResult } from "../apps/contract.ts";
import { DateInput, RangeInput, addDays, resolveDate, resolveRange, toIsoWithOffset } from "../lib/dates.ts";
import { GarminError } from "../garmin/client.ts";
import {
  bodyBatteryPoints,
  downsample,
  hasSleep,
  heartRatePoints,
  hrvPoints,
  hrvSummary,
  mean,
  nightBase,
  nightExtras,
  rangeRow,
  within,
} from "../garmin/normalize/sleep.ts";

const MAX_RANGE_DAYS = 90;
const MAX_SERIES_POINTS = 300;

const INCLUDE = ["stages", "hr", "hrv", "body_battery", "spo2", "respiration", "movement"] as const;
type Include = (typeof INCLUDE)[number];
const DEFAULT_INCLUDE: Include[] = ["stages", "hr", "hrv", "body_battery"];

const num = z.number().nullable();

const SleepNightOutput = SleepNightResult.extend({
  nap_s: num.optional(),
  insight: z.string().nullable().optional().describe("Garmin's sleep-score insight key"),
  sleep_need_min: num.optional(),
  breathing_disruption: z.string().nullable().optional(),
  window_confirmation: z.string().nullable().optional(),
  notes,
});

const SleepRangeRow = z.object({
  date: z.string(),
  sleep_start: z.string().nullable(),
  sleep_end: z.string().nullable(),
  duration_s: num,
  deep_s: num,
  light_s: num,
  rem_s: num,
  awake_s: num,
  score: num,
  qualifier: z.string().nullable(),
  avg_hr_bpm: num,
  avg_spo2_pct: num,
  avg_respiration_brpm: num,
  avg_stress: num,
  awake_count: num,
  nap_s: num,
});

const SleepRangeOutput = z.object({
  view: z.literal("range"),
  start_date: z.string(),
  end_date: z.string(),
  nights: z.number().describe("Nights with recorded sleep"),
  rows: z.array(SleepRangeRow),
  averages: z.object({ duration_s: num, deep_s: num, light_s: num, rem_s: num, awake_s: num, score: num }),
  notes,
});

export const SleepOutput = z.discriminatedUnion("view", [SleepNightOutput, SleepRangeOutput]);

const SleepToolInput = z.object({
  view: z.enum(["night", "range"]).optional().describe("'night' (default): one night in detail. 'range': one row per night."),
  date: DateInput.optional().describe(
    "night view: the calendar date Garmin files the sleep under, i.e. the day you woke up (default 'today' = last night). YYYY-MM-DD, 'today' or 'yesterday'.",
  ),
  ...RangeInput,
  include: z
    .array(z.enum(INCLUDE))
    .optional()
    .describe(
      "night view: what to add. Stage totals are always returned. Default hr, hrv, body_battery (intraday series inside the sleep window). spo2/respiration/movement series are not in Garmin's Personal API; their night averages are always returned.",
    ),
});

/** Errors that mean "this overlay is unavailable", not "the call failed". */
function isSoft(e: unknown): boolean {
  return e instanceof GarminError && ["NOT_FOUND", "SCHEMA_MISMATCH", "BAD_PARAMS", "BACKEND_UNAVAILABLE"].includes(e.code);
}

export function registerSleepTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "garmin_sleep_get",
    title: "Sleep (night or range)",
    appUri: APPS.sleep.uri,
    description: [
      "Garmin sleep data.",
      "view 'night' (default): one night filed under `date` (the wake-up day; 'today' = last night): sleep start/end (ISO with offset and epoch ms), duration, stage totals in seconds (deep/light/REM/awake; Garmin's Personal API has no per-minute hypnogram), sleep score with components and qualifiers, feedback key, averages (HR bpm, SpO2 %, respiration brpm, stress, awake count), overnight HRV vs baseline, and [epoch_ms, value] series for heart rate, HRV and body battery inside the sleep window (≤300 points each).",
      "view 'range': one row per night (duration, stages, score, averages) for a preset or start_date/end_date, up to 90 nights (longer ranges keep the most recent 90 and say so in notes).",
      "For multi-metric day-by-day trends use garmin_trends_get; for HRV history use garmin_hrv_get.",
    ].join(" "),
    input: SleepToolInput,
    output: SleepOutput,
    handler: async (args, { garmin }) => {
      const tz = await garmin.timeZone();
      const today = await garmin.today();

      if (args.view === "range") {
        const r = resolveRange(args, today, { defaultPreset: "last_30_days", maxDays: MAX_RANGE_DAYS });
        const out: string[] = [];
        if (r.clamped) out.push(`${r.clamped.reason} (requested start ${r.clamped.requested_start}).`);
        const chunks = await garmin.getRange("sleep.summaries", r.start, r.end);
        const byDate = new Map<string, ReturnType<typeof rangeRow>>();
        for (const c of chunks) for (const s of c.data ?? []) if (s?.calendarDate && hasSleep(s)) byDate.set(s.calendarDate, rangeRow(s, tz));
        const rows = [...byDate.values()].filter((x) => x.date >= r.start && x.date <= r.end).sort((a, b) => a.date.localeCompare(b.date));
        if (!rows.length) out.push("No sleep recorded in this range.");
        return {
          view: "range" as const,
          start_date: r.start,
          end_date: r.end,
          nights: rows.length,
          rows,
          averages: {
            duration_s: mean(rows.map((x) => x.duration_s)),
            deep_s: mean(rows.map((x) => x.deep_s)),
            light_s: mean(rows.map((x) => x.light_s)),
            rem_s: mean(rows.map((x) => x.rem_s)),
            awake_s: mean(rows.map((x) => x.awake_s)),
            score: mean(rows.map((x) => x.score)),
          },
          ...(out.length ? { notes: out } : {}),
        };
      }

      const date = resolveDate(args.date, today);
      const include = new Set<Include>(args.include?.length ? args.include : DEFAULT_INCLUDE);
      const out: string[] = [];
      const s = await garmin.get("sleep.daily", { date });
      const has = hasSleep(s);
      const base = nightBase(date, has ? s : null, tz);
      const night: z.input<typeof SleepNightOutput> = { ...base, ...nightExtras(has ? s : null), series: {} };
      if (!has) {
        out.push(`No sleep recorded for ${date} (sleep is filed under the wake-up day).`);
        return { ...night, notes: out };
      }

      const start = base.sleep_start_ms;
      const end = base.sleep_end_ms;
      // Local days the window touches (usually the evening before and the wake-up day).
      const startDay = start !== null ? (toIsoWithOffset(start, tz)?.slice(0, 10) ?? addDays(date, -1)) : addDays(date, -1);
      const days = startDay < date ? [startDay, date] : [date];

      const soft = async <T>(label: string, fn: () => Promise<T>): Promise<T | null> => {
        try {
          return await fn();
        } catch (e) {
          if (!isSoft(e)) throw e;
          out.push(`${label} unavailable for this night.`);
          return null;
        }
      };

      if (include.has("hrv")) {
        const h = await soft("HRV", () => garmin.get("hrv.daily", { calendarDate: date }));
        night.hrv = hrvSummary(h);
        const pts = downsample(within(hrvPoints(h), start, end), MAX_SERIES_POINTS);
        if (pts.length) night.series.hrv_ms = pts;
      }
      if (include.has("hr")) {
        const pts = [];
        for (const d of days) {
          const hr = await soft(`Heart rate for ${d}`, () => garmin.get("heartRate.daily", { date: d }));
          pts.push(...heartRatePoints(hr));
        }
        pts.sort((a, b) => a[0] - b[0]);
        const w = downsample(within(pts, start, end), MAX_SERIES_POINTS);
        if (w.length) night.series.hr_bpm = w;
      }
      if (include.has("body_battery")) {
        const bb = await soft("Body battery", () => garmin.get("bodyBattery.daily", { startDate: days[0]!, endDate: date, chunks: 96 }));
        const w = downsample(within(bodyBatteryPoints(bb), start, end), MAX_SERIES_POINTS);
        if (w.length) night.series.body_battery = w;
      }
      const unsupported = (["spo2", "respiration", "movement"] as const).filter((k) => include.has(k));
      if (unsupported.length)
        out.push(`Intraday ${unsupported.join(", ")} during sleep is not available from Garmin's Personal API; night averages are in 'averages'.`);
      return out.length ? { ...night, notes: out } : night;
    },
  });
}
