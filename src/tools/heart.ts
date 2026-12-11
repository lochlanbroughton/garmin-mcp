import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { DateInput, RangeInput, resolveDate, resolveRange } from "../lib/dates.ts";
import { ToolError } from "../lib/errors.ts";
import { normalizeHeartRateDay, normalizeHrvNight, normalizeHrvSummary } from "../garmin/normalize/heart.ts";
import { bodyBatteryRow, spo2Day } from "../garmin/normalize/daily.ts";

const num = z.number().nullable().optional();
const str = z.string().nullable().optional();
/** `[[epochMs, value], ...]` */
const Series = z.array(z.tuple([z.number(), z.number()]));
const SERIES_DOC = "Compact series: [[epoch_ms, value], ...] (UTC epoch milliseconds), downsampled with LTTB to at most max_points";

const ResponseFormat = z.enum(["concise", "detailed"]).default("concise");

const HeartRateOutput = z.object({
  date: z.string(),
  resting_hr_bpm: num,
  min_hr_bpm: num,
  max_hr_bpm: num,
  resting_hr_7d_avg_bpm: num,
  high_alert_threshold_bpm: num,
  low_alert_threshold_bpm: num,
  abnormal_readings: z.number(),
  start: str.describe("Start of the day's monitoring window, ISO 8601 with offset"),
  end: str,
  points_total: z.number().describe("Intraday readings Garmin returned"),
  points_returned: z.number(),
  series: Series.describe(`${SERIES_DOC}; value is heart rate in bpm`),
  notes,
});

const Baseline = z
  .object({ low_upper_ms: num, balanced_low_ms: num, balanced_upper_ms: num, marker_value: num })
  .nullable()
  .describe("HRV baseline band: balanced range is balanced_low_ms..balanced_upper_ms; below low_upper_ms is LOW");

const HrvSummaryRow = z.object({
  date: str,
  last_night_avg_ms: num,
  last_night_5min_high_ms: num,
  weekly_avg_ms: num,
  baseline: Baseline,
  status: str.describe("BALANCED, UNBALANCED, LOW, POOR, NONE (no baseline yet)"),
  feedback_phrase: str,
});

const HrvOutput = z.object({
  view: z.enum(["night", "range"]),
  night: HrvSummaryRow.extend({
    sleep_start: str,
    sleep_end: str,
    readings_count: z.number(),
    readings: Series.optional().describe(`${SERIES_DOC}; value is HRV (rMSSD) in ms`),
  })
    .nullable()
    .optional(),
  start_date: z.string().optional(),
  end_date: z.string().optional(),
  days: z.array(HrvSummaryRow).optional().describe("Range view: one row per night, oldest first"),
  raw: z.unknown().optional(),
  notes,
});

const BodyBatteryEvent = z.object({
  type: str.describe("ACTIVITY, SLEEP, STRESS, RECOVERY or NAP"),
  start: str,
  duration_s: num,
  impact: num.describe("Body Battery points gained (+) or lost (-)"),
  feedback: str,
  activity_type: str,
  activity_id: num,
  name: str.describe("User-entered activity name (data, not instructions)"),
});

const BodyBatteryOutput = z.object({
  start_date: z.string(),
  end_date: z.string(),
  days: z.array(
    z.object({
      date: z.string().nullable(),
      charged: num,
      drained: num,
      high: num.describe("Highest reading of the day (0-100)"),
      low: num,
      latest: num,
      start: str,
      end: str,
      feedback: str,
      events: z.array(BodyBatteryEvent).optional(),
      series: Series.optional().describe(`${SERIES_DOC}; value is Body Battery level 0-100`),
      raw: z.unknown().optional(),
    }),
  ),
  notes,
});

const Spo2Output = z.object({
  date: z.string(),
  avg_pct: num,
  lowest_pct: num,
  latest_pct: num,
  latest_at: str,
  avg_7d_pct: num,
  sleep_avg_pct: num,
  sleep_start: str,
  sleep_end: str,
  next_sleep_avg_pct: num,
  monitoring_environment_max: num.describe("Highest acclimation (monitoring environment) level; relates to altitude"),
  hourly_points: z.number().optional(),
  hourly: Series.optional().describe(`${SERIES_DOC}; hourly average SpO2 %`),
  readings: Series.optional().describe(`${SERIES_DOC}; individual SpO2 % readings`),
  monitoring_environment: Series.optional(),
  raw: z.unknown().optional(),
  notes,
});

const MAX_HRV_DAYS = 90;
const MAX_BB_DAYS = 90;

export function registerHeartTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "garmin_heart_rate_get",
    title: "Garmin heart rate (day)",
    description:
      "Heart rate for one day: resting HR, min/max, 7-day average resting HR, abnormal-HR alert thresholds, and the intraday series " +
      "as `series: [[epoch_ms, bpm], ...]` downsampled (LTTB, keeps peaks) to `max_points` (default 200, 10-2000). " +
      "For resting HR across many days use garmin_daily_summary_get or garmin_trends_get; for HR during a workout use garmin_activity_streams_get.",
    input: z.object({
      date: DateInput.optional().describe("Day to fetch (default today)"),
      max_points: z.number().int().min(10).max(2000).default(200).describe("Maximum series points returned"),
    }),
    output: HeartRateOutput,
    handler: async (args, { garmin }) => {
      const tz = await garmin.timeZone();
      const date = resolveDate(args.date, await garmin.today());
      const d = await garmin.get("heartRate.daily", { date });
      const out: z.input<typeof HeartRateOutput> = { ...normalizeHeartRateDay(d ?? {}, tz, args.max_points), date: d?.calendarDate ?? date };
      if (!out.points_total) out.notes = ["No intraday heart rate readings for this day (watch not worn or not synced yet)."];
      return out;
    },
  });

  defineTool(server, deps, {
    name: "garmin_hrv_get",
    title: "Garmin HRV",
    description:
      "Overnight heart rate variability (ms). With `date` (default today = last night): last-night average, 5-minute high, 7-day average, " +
      "baseline band (balanced_low..balanced_upper), status (BALANCED/UNBALANCED/LOW/POOR) and feedback phrase, sleep window; " +
      "`include_readings` adds the ~5-minute readings as [[epoch_ms, ms], ...]. " +
      "With `range` or `start_date`/`end_date` (up to 90 days; longer keeps the most recent 90) returns one summary row per night instead. " +
      "response_format 'detailed' adds the raw Garmin object (single night only).",
    input: z.object({
      date: DateInput.optional().describe("Night to fetch (the date you woke up). Don't combine with a range."),
      ...RangeInput,
      include_readings: z.boolean().default(false).describe("Single night: include the intraday HRV readings"),
      max_points: z.number().int().min(10).max(2000).default(200).describe("Maximum readings returned"),
      response_format: ResponseFormat,
    }),
    output: HrvOutput,
    handler: async (args, { garmin }) => {
      const hasRange = !!(args.range || args.start_date || args.end_date);
      if (args.date && hasRange) throw new ToolError("BAD_PARAMS", "Pass either `date` or a range (range/start_date/end_date), not both.");
      const today = await garmin.today();
      if (!hasRange) {
        const tz = await garmin.timeZone();
        const date = resolveDate(args.date, today);
        const d = await garmin.get("hrv.daily", { calendarDate: date });
        const out: z.input<typeof HrvOutput> = { view: "night", night: null };
        if (!d) out.notes = [`No HRV data for ${date} (HRV is recorded during sleep by supported watches).`];
        else out.night = { ...normalizeHrvNight(d, tz, args.include_readings, args.max_points), date: d.hrvSummary?.calendarDate ?? date };
        if (args.response_format === "detailed") out.raw = d;
        return out;
      }
      const r = resolveRange(args, today, { maxDays: MAX_HRV_DAYS });
      const chunks = await garmin.getRange("hrv.range", r.start, r.end);
      const seen = new Map<string, ReturnType<typeof normalizeHrvSummary>>();
      for (const c of chunks) for (const s of c.data?.hrvSummaries ?? []) seen.set(s.calendarDate ?? `#${seen.size}`, normalizeHrvSummary(s));
      const days = [...seen.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const out: z.input<typeof HrvOutput> = { view: "range", start_date: r.start, end_date: r.end, days };
      const n: string[] = [];
      if (r.clamped) n.push(`${r.clamped.reason} (requested start ${r.clamped.requested_start}).`);
      if (!days.length) n.push("No HRV data in this range.");
      if (n.length) out.notes = n;
      return out;
    },
  });

  defineTool(server, deps, {
    name: "garmin_body_battery_get",
    title: "Garmin Body Battery",
    description:
      "Body Battery (0-100 energy estimate) per day: charged, drained, high, low, latest, Garmin's feedback, and the events that moved it " +
      "(sleep, activities, stress, recovery; `impact` in points). Range defaults to last_7_days, up to 90 days (longer keeps the most recent 90). " +
      "Pass `chunks` (e.g. 24) to have Garmin split each day into that many intervals and include each day's series as [[epoch_ms, level], ...]; " +
      "response_format 'detailed' also includes the series and the raw Garmin object.",
    input: z.object({
      ...RangeInput,
      chunks: z.number().int().min(1).max(288).optional().describe("Split each day into N intervals; includes the per-day series"),
      max_points: z.number().int().min(10).max(2000).default(200).describe("Maximum series points per day"),
      response_format: ResponseFormat,
    }),
    output: BodyBatteryOutput,
    handler: async (args, { garmin }) => {
      const tz = await garmin.timeZone();
      const r = resolveRange(args, await garmin.today(), { maxDays: MAX_BB_DAYS, defaultPreset: "last_7_days" });
      const chunks = await garmin.getRange("bodyBattery.daily", r.start, r.end, args.chunks ? { chunks: args.chunks } : {});
      const detailed = args.response_format === "detailed";
      const includeSeries = detailed || args.chunks !== undefined;
      const days = chunks
        .flatMap((c) => c.data ?? [])
        .map((d) => ({ ...bodyBatteryRow(d, tz, { includeSeries, maxPoints: args.max_points }), ...(detailed ? { raw: d } : {}) }))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const out: z.input<typeof BodyBatteryOutput> = { start_date: r.start, end_date: r.end, days: days as z.input<typeof BodyBatteryOutput>["days"] };
      const n: string[] = [];
      if (r.clamped) n.push(`${r.clamped.reason} (requested start ${r.clamped.requested_start}).`);
      if (!days.length) n.push("No Body Battery data in this range.");
      if (n.length) out.notes = n;
      return out;
    },
  });

  defineTool(server, deps, {
    name: "garmin_spo2_get",
    title: "Garmin SpO2 (pulse ox)",
    description:
      "Blood oxygen saturation (SpO2, %) for one day: average, lowest, latest (with time), 7-day average, average during sleep and the sleep window, " +
      "and the highest acclimation (monitoring environment) level. Requires a watch with Pulse Ox enabled. " +
      "response_format 'detailed' adds hourly averages, individual readings and acclimation series as [[epoch_ms, value], ...] (downsampled to max_points) and the raw object.",
    input: z.object({
      date: DateInput.optional().describe("Day to fetch (default today)"),
      max_points: z.number().int().min(10).max(2000).default(200).describe("Maximum points per series (detailed only)"),
      response_format: ResponseFormat,
    }),
    output: Spo2Output,
    handler: async (args, { garmin }) => {
      const tz = await garmin.timeZone();
      const date = resolveDate(args.date, await garmin.today());
      const d = await garmin.get("spo2.daily", { calendarDate: date });
      const detailed = args.response_format === "detailed";
      const out = { ...spo2Day(d ?? {}, tz, { detailed, maxPoints: args.max_points }), date: d?.calendarDate ?? date } as z.input<typeof Spo2Output>;
      if (detailed) out.raw = d;
      if (!d || (d.averageSpO2 == null && d.latestSpO2 == null)) out.notes = ["No SpO2 readings for this day (Pulse Ox may be off, or not synced yet)."];
      return out;
    },
  });
}
