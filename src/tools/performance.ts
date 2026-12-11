import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { DateInput, RangeInput, chunkRange, resolveDate, resolveRange } from "../lib/dates.ts";
import { ToolError } from "../lib/errors.ts";
import { fitnessAge, hrZones, vo2Rows, vo2Summary } from "../garmin/normalize/performance.ts";

const num = z.number().nullable();
/** vo2max.daily has no documented range limit: clamp the request and split it into conservative chunks. */
const VO2_MAX_DAYS = 365;
const VO2_CHUNK_DAYS = 183;

const PerformanceOutput = z.object({
  metric: z.enum(["vo2max", "fitness_age", "hr_zones"]),
  // vo2max
  start_date: z.string().optional(),
  end_date: z.string().optional(),
  rows: z
    .array(z.object({ date: z.string(), sport: z.string(), sub_sport: z.string().nullable(), vo2max: num, vo2max_precise: num }))
    .optional(),
  by_sport: z
    .array(
      z.object({
        sport: z.string(),
        latest_date: z.string(),
        latest: num,
        latest_precise: num,
        change: num.describe("latest minus first in range (precise values)"),
        readings: z.number(),
      }),
    )
    .optional(),
  // fitness_age
  date: z.string().optional(),
  fitness_age: num.optional(),
  chronological_age: num.optional(),
  achievable_fitness_age: num.optional(),
  previous_fitness_age: num.optional(),
  last_updated: z.string().nullable().optional(),
  invalid_reason: z.string().nullable().optional(),
  components: z
    .array(
      z.object({
        key: z.string(),
        value: num,
        target_value: num,
        improvement_value: num,
        potential_age: num,
        priority: num,
        stale: z.boolean().nullable(),
        last_measurement_date: z.string().nullable(),
      }),
    )
    .optional(),
  // hr_zones
  zones: z
    .array(
      z.object({
        sport: z.string(),
        method: z.string().nullable(),
        max_hr_bpm: num,
        resting_hr_bpm: num,
        lthr_bpm: num,
        resting_hr_auto_update: z.boolean().nullable(),
        zones: z.array(z.object({ zone: z.number(), floor_bpm: num, ceiling_bpm: num })),
      }),
    )
    .optional(),
  notes,
});

export function registerPerformanceTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "garmin_performance_get",
    title: "VO2max, fitness age or HR zones",
    description: [
      "Garmin performance metrics; pick one with `metric`.",
      "vo2max: daily VO2max readings (rounded and precise, ml/kg/min) per sport over a range (default last_90_days, up to 365 days; longer ranges keep the most recent 365), with latest and change per sport. `sport` filters by FIT sport names, e.g. RUNNING, CYCLING.",
      "fitness_age: fitness age vs chronological age, achievable fitness age, and the components behind it (vigorous days/minutes, resting HR, BMI or body fat) as of `date` (default today).",
      "hr_zones: configured heart-rate zones per sport: method, max/resting/lactate-threshold HR and zone floors/ceilings in bpm.",
      "Training status, readiness, load, race predictions and FTP are not available from Garmin's Personal API.",
    ].join(" "),
    input: z.object({
      metric: z.enum(["vo2max", "fitness_age", "hr_zones"]),
      date: DateInput.optional().describe("fitness_age: as-of date. vo2max: a single day (use range/start_date for history)."),
      ...RangeInput,
      sport: z.array(z.string().regex(/^[A-Z_]+$/)).optional().describe("vo2max only: FIT sport names, e.g. ['RUNNING','CYCLING']"),
    }),
    output: PerformanceOutput,
    handler: async (args, { garmin }) => {
      const today = await garmin.today();
      if (args.metric === "hr_zones") {
        const list = await garmin.get("zones.heartRate", {});
        const zones = hrZones(list);
        return { metric: "hr_zones" as const, zones, ...(zones.length ? {} : { notes: ["No heart-rate zones configured."] }) };
      }
      if (args.metric === "fitness_age") {
        const date = resolveDate(args.date ?? args.end_date, today);
        const d = await garmin.get("fitnessAge.daily", { calendarDate: date });
        const fa = fitnessAge(d);
        const out: string[] = [];
        if (fa.invalid_reason) out.push(`Garmin has no fitness age: ${fa.invalid_reason}.`);
        return { metric: "fitness_age" as const, date, ...fa, ...(out.length ? { notes: out } : {}) };
      }
      // vo2max
      if (args.sport && args.sport.length > 10) throw new ToolError("BAD_PARAMS", "Pass at most 10 sports");
      const useDate = args.date && !args.range && !args.start_date;
      const r = useDate
        ? { start: resolveDate(args.date, today), end: resolveDate(args.date, today), clamped: undefined }
        : resolveRange(args, today, { defaultPreset: "last_90_days", maxDays: VO2_MAX_DAYS });
      const out: string[] = [];
      if (r.clamped) out.push(`${r.clamped.reason} (requested start ${r.clamped.requested_start}).`);
      const data = [];
      for (const c of chunkRange(r.start, r.end, VO2_CHUNK_DAYS)) {
        const res = await garmin.get("vo2max.daily", { startDate: c.start, endDate: c.end, ...(args.sport?.length ? { sport: args.sport } : {}) });
        data.push(...(res ?? []));
      }
      const rows = vo2Rows(data).filter((x) => x.date >= r.start && x.date <= r.end);
      if (!rows.length) out.push("No VO2max readings in this range.");
      return {
        metric: "vo2max" as const,
        start_date: r.start,
        end_date: r.end,
        rows,
        by_sport: vo2Summary(rows),
        ...(out.length ? { notes: out } : {}),
      };
    },
  });
}
