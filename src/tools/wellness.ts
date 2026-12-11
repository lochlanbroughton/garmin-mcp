import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { DateInput, RangeInput, resolveDate, resolveRange } from "../lib/dates.ts";
import { ToolError } from "../lib/errors.ts";
import {
  dailyAverages,
  dailyRowFromDay,
  dailyRowFromV2,
  hydrationRows,
  statsSummary,
  stepsRows,
  stressRows,
} from "../garmin/normalize/daily.ts";

const num = z.number().nullable().optional();
const str = z.string().nullable().optional();

const DailyRowSchema = z.object({
  date: z.string().nullable(),
  steps: num,
  step_goal: num,
  distance_m: num,
  floors_ascended: num,
  floors_descended: num,
  total_kcal: num,
  active_kcal: num,
  bmr_kcal: num,
  consumed_kcal: num,
  resting_hr_bpm: num,
  min_hr_bpm: num,
  max_hr_bpm: num,
  resting_hr_7d_avg_bpm: num,
  avg_stress: num.describe("Garmin stress 0-100"),
  max_stress: num,
  stress_qualifier: str,
  body_battery_high: num,
  body_battery_low: num,
  body_battery_charged: num,
  body_battery_drained: num,
  body_battery_latest: num,
  body_battery_at_wake: num,
  intensity_minutes_moderate: num,
  intensity_minutes_vigorous: num,
  intensity_minutes_weekly_goal: num,
  sleep_s: num,
  highly_active_s: num,
  active_s: num,
  sedentary_s: num,
  spo2_avg_pct: num,
  spo2_lowest_pct: num,
  respiration_avg_brpm: num,
  respiration_min_brpm: num,
  respiration_max_brpm: num,
  hydration_ml: num,
  hydration_goal_ml: num,
  abnormal_hr_alerts: num,
  raw: z.unknown().optional(),
});

const DailyOutput = z.object({
  start_date: z.string(),
  end_date: z.string(),
  days: z.array(DailyRowSchema).describe("One row per day, oldest first; fields without data are omitted"),
  summary: z.record(z.string(), z.number()).optional().describe("Averages/totals across the range (range requests only)"),
  notes,
});

const ResponseFormat = z
  .enum(["concise", "detailed"])
  .default("concise")
  .describe("'detailed' adds each day's raw Garmin object as `raw`");

const MAX_SUMMARY_DAYS = 365;
const MAX_STATS_DAYS = 365;

export function registerWellnessTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "garmin_daily_summary_get",
    title: "Garmin daily summary",
    description:
      "Daily wellness totals per day: steps and goal, distance_m, floors, calories (total/active/BMR kcal), resting/min/max HR (bpm), " +
      "average/max stress (0-100), Body Battery high/low/charged/drained, intensity minutes (moderate, vigorous, weekly goal), " +
      "SpO2 and respiration averages, hydration_ml, and (single day only) sleep_s and active/sedentary seconds. " +
      "Pass `date` for one day, or `range` / `start_date`+`end_date` for up to 365 days (longer ranges keep the most recent 365, with a note); " +
      "ranges also return `summary` averages. Defaults to today. For sleep detail use garmin_sleep_get; for intraday HR use garmin_heart_rate_get; " +
      "for a multi-metric trend table use garmin_trends_get.",
    input: z.object({
      date: DateInput.optional().describe("A single day (YYYY-MM-DD, 'today' or 'yesterday'). Don't combine with a range."),
      ...RangeInput,
      response_format: ResponseFormat,
    }),
    output: DailyOutput,
    handler: async (args, { garmin }) => {
      const hasRange = !!(args.range || args.start_date || args.end_date);
      if (args.date && hasRange) throw new ToolError("BAD_PARAMS", "Pass either `date` or a range (range/start_date/end_date), not both.");
      const today = await garmin.today();
      const detailed = args.response_format === "detailed";
      if (!hasRange) {
        const date = resolveDate(args.date, today);
        const d = await garmin.get("summary.day", { calendarDate: date });
        const row = { ...dailyRowFromDay(d ?? {}), date: d?.calendarDate ?? date, ...(detailed ? { raw: d } : {}) };
        return { start_date: date, end_date: date, days: [row] };
      }
      const r = resolveRange(args, today, { maxDays: MAX_SUMMARY_DAYS });
      const chunks = await garmin.getRange("summary.daily", r.start, r.end);
      const rows = chunks
        .flatMap((c) => c.data?.data ?? [])
        .map((d) => ({ ...dailyRowFromV2(d), ...(detailed ? { raw: d } : {}) }))
        .sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const out: z.input<typeof DailyOutput> = {
        start_date: r.start,
        end_date: r.end,
        days: rows,
        summary: dailyAverages(rows) as Record<string, number>,
      };
      const n: string[] = [];
      if (r.clamped) n.push(`${r.clamped.reason} (requested start ${r.clamped.requested_start}).`);
      if (!rows.length) n.push("Garmin returned no daily summaries for this range.");
      if (n.length) out.notes = n;
      return out;
    },
  });

  const StepsRow = z.object({ date: z.string().nullable(), steps: num, step_goal: num, distance_m: num, goal_met: z.boolean().nullable().optional() });
  const StressRow = z.object({
    date: z.string().nullable(),
    avg_stress: num.describe("Average stress 0-100"),
    high_stress_s: num,
    medium_stress_s: num,
    low_stress_s: num,
    rest_s: num,
  });
  const HydrationRow = z.object({ date: z.string().nullable(), intake_ml: num, goal_ml: num });

  const StatsOutput = z.object({
    metric: z.enum(["steps", "stress", "hydration"]),
    start_date: z.string(),
    end_date: z.string(),
    days: z.array(z.union([StepsRow, StressRow, HydrationRow])).describe("One row per day with data, oldest first"),
    summary: z.record(z.string(), z.number()),
    notes,
  });

  defineTool(server, deps, {
    name: "garmin_wellness_stats_get",
    title: "Garmin daily wellness stats",
    description:
      "One metric per day over a range, lighter than garmin_daily_summary_get. `metric`: " +
      "'steps' → steps, step_goal, distance_m, goal_met; 'stress' → avg_stress (0-100) and seconds in high/medium/low stress and rest; " +
      "'hydration' → intake_ml and goal_ml. Plus a `summary` (averages/totals). Range defaults to last_7_days; up to 365 days " +
      "(longer ranges keep the most recent 365, with a note). Garmin limits each request to 28 days (31 for hydration); longer ranges are fetched in chunks automatically.",
    input: z.object({
      metric: z.enum(["steps", "stress", "hydration"]).describe("Which daily stat to return"),
      ...RangeInput,
    }),
    output: StatsOutput,
    handler: async (args, { garmin }) => {
      const today = await garmin.today();
      const r = resolveRange(args, today, { maxDays: MAX_STATS_DAYS, defaultPreset: "last_7_days" });
      let days: Array<Record<string, unknown> & { date: string | null }>;
      if (args.metric === "steps") days = stepsRows((await garmin.getRange("stats.steps", r.start, r.end)).flatMap((c) => c.data ?? []));
      else if (args.metric === "stress") days = stressRows((await garmin.getRange("stats.stress", r.start, r.end)).flatMap((c) => c.data ?? []));
      else days = hydrationRows((await garmin.getRange("stats.hydration", r.start, r.end)).flatMap((c) => c.data ?? []));
      const out: z.input<typeof StatsOutput> = {
        metric: args.metric,
        start_date: r.start,
        end_date: r.end,
        days,
        summary: statsSummary(args.metric, days) as Record<string, number>,
      };
      const n: string[] = [];
      if (r.clamped) n.push(`${r.clamped.reason} (requested start ${r.clamped.requested_start}).`);
      if (!days.length) n.push(`Garmin returned no ${args.metric} data for this range.`);
      if (n.length) out.notes = n;
      return out;
    },
  });
}
