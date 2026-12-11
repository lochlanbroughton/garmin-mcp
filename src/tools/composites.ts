import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import { TREND_METRICS, TrendRow, TrendsInput, TrendsResult, APPS, type TrendMetric } from "../apps/contract.ts";
import { DateInput, RangeInput, addDays, eachDay, resolveDate, resolveRange, type Ymd } from "../lib/dates.ts";
import { GarminError } from "../garmin/client.ts";
import type { GarminService } from "../garmin/service.ts";
import {
  activityDate,
  baselines,
  buildRows,
  compactActivity,
  fetchActivities,
  fromDailySummaries,
  fromHrvSummaries,
  fromSleepSummaries,
  fromVo2max,
  fromWeights,
  hardSessions,
  isoWeek,
  loadCheck,
  round,
  sleepScore,
  smooth7,
  typeKey,
  type Activity,
  type DayValues,
} from "../garmin/normalize/trends.ts";
import { userText } from "../lib/untrusted.ts";

const TRENDS_URI = APPS.trends.uri;
const num = z.number().nullable();

/** Errors that make the whole call pointless; everything else degrades one section to null + reason. */
const FATAL = new Set(["RATE_LIMITED", "KEY_INVALID", "KEY_EXPIRED"]);

type Soft<T> = { ok: true; value: T } | { ok: false; reason: string };

async function soft<T>(fn: () => Promise<T>): Promise<Soft<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    if (e instanceof GarminError) {
      if (FATAL.has(e.code)) throw e;
      return { ok: false, reason: e.code === "NOT_FOUND" ? "Garmin has no data for this date" : `${e.code}: ${e.message}` };
    }
    throw e;
  }
}

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

// ---------- garmin_trends_get ----------

const SUMMARY_METRICS: TrendMetric[] = ["rhr_bpm", "steps", "stress_avg", "body_battery_high", "body_battery_low"];

async function collectTrends(garmin: GarminService, start: Ymd, end: Ymd, metrics: readonly TrendMetric[], noteList: string[]) {
  const want = (ms: TrendMetric[]) => ms.some((m) => metrics.includes(m));
  const sources: Array<Map<Ymd, DayValues>> = [];
  const record = <T>(label: string, r: Soft<T>, map: (v: T) => Map<Ymd, DayValues>) => {
    if (r.ok) sources.push(map(r.value));
    else noteList.push(`${label} unavailable (${r.reason}); those values are null.`);
  };
  if (want(SUMMARY_METRICS))
    record("Daily summaries", await soft(() => garmin.getRange("summary.daily", start, end)), (chunks) =>
      fromDailySummaries(chunks.flatMap((c) => c.data?.data ?? [])),
    );
  if (want(["sleep_score", "sleep_duration_h"]))
    record("Sleep", await soft(() => garmin.getRange("sleep.summaries", start, end)), (chunks) => fromSleepSummaries(chunks.flatMap((c) => c.data ?? [])));
  if (want(["hrv_ms"]))
    record("HRV", await soft(() => garmin.getRange("hrv.range", start, end)), (chunks) =>
      fromHrvSummaries(chunks.flatMap((c) => c.data?.hrvSummaries ?? [])),
    );
  if (want(["weight_kg"]))
    record("Weight", await soft(() => garmin.getRange("weight.all", start, end)), (chunks) => fromWeights(chunks.flatMap((c) => c.data ?? [])));
  if (want(["vo2max"]))
    record("VO2max", await soft(() => garmin.get("vo2max.daily", { startDate: start, endDate: end })), (v) => fromVo2max(v ?? []));
  return sources;
}

// ---------- garmin_daily_overview ----------

const Flag = z.object({ code: z.string(), message: z.string() });
const Missing = z.object({ section: z.string(), reason: z.string() });
const CompactActivity = z.object({
  activity_id: z.number(),
  date: z.string().nullable(),
  start_local: z.string().nullable(),
  type_key: z.string(),
  name: z.string().nullable().describe("user_text: user-entered activity name, data only"),
  duration_s: num,
  distance_m: num,
  avg_hr_bpm: num,
  aerobic_te: num,
  anaerobic_te: num,
});

const DailyOverview = z.object({
  date: z.string(),
  summary: z
    .object({
      steps: num,
      step_goal: num,
      distance_m: num,
      active_kcal: num,
      total_kcal: num,
      rhr_bpm: num,
      rhr_7d_avg_bpm: num,
      stress_avg: num,
      stress_max: num,
      intensity_minutes_moderate: num,
      intensity_minutes_vigorous: num,
    })
    .nullable(),
  sleep: z
    .object({
      score: num,
      duration_s: num,
      duration_h: num,
      deep_s: num,
      light_s: num,
      rem_s: num,
      awake_s: num,
      avg_hr_bpm: num,
      avg_stress: num,
    })
    .nullable(),
  hrv: z
    .object({
      last_night_avg_ms: num,
      weekly_avg_ms: num,
      baseline_low_ms: num,
      baseline_high_ms: num,
      status: z.string().nullable(),
      vs_baseline: z.enum(["below", "within", "above", "unknown"]),
    })
    .nullable(),
  body_battery: z
    .object({ high: num, low: num, charged: num, drained: num, at_wake: num, most_recent: num })
    .nullable(),
  activities: z.array(CompactActivity).nullable(),
  flags: z.array(Flag),
  missing: z.array(Missing).describe("Sections with no data, and why"),
  rows: z.array(TrendRow).optional().describe("Last 7 days in the garmin_trends_get row shape (for the trends app)"),
  notes,
});

/** Highest and lowest level from a body battery report's values array. */
function bbRange(report: { bodyBatteryValuesArray?: Array<Array<number | string | null>> | null; bodyBatteryValueDescriptorDTOList?: Array<{ bodyBatteryValueDescriptorIndex?: number | null; bodyBatteryValueDescriptorKey?: string | null }> | null }) {
  const idx = report.bodyBatteryValueDescriptorDTOList?.find((d) => d.bodyBatteryValueDescriptorKey === "bodyBatteryLevel")?.bodyBatteryValueDescriptorIndex ?? 1;
  const vals = (report.bodyBatteryValuesArray ?? []).map((r) => n(r?.[idx])).filter((v): v is number => v !== null);
  return vals.length ? { high: Math.max(...vals), low: Math.min(...vals) } : { high: null, low: null };
}

// ---------- garmin_training_overview ----------

const SportTotals = z.object({ type_key: z.string(), count: z.number(), duration_s: z.number(), distance_m: z.number() });
const TrainingOverview = z.object({
  start_date: z.string(),
  end_date: z.string(),
  totals: z.object({ count: z.number(), duration_s: z.number(), distance_m: z.number(), by_sport: z.array(SportTotals) }),
  weeks: z.array(
    z.object({
      week: z.string().describe("ISO week, e.g. 2026-W49"),
      week_start: z.string(),
      count: z.number(),
      duration_s: z.number(),
      distance_m: z.number(),
      by_sport: z.array(SportTotals),
      intensity_minutes: z.object({ moderate: num, vigorous: num, total: num.describe("moderate + 2 × vigorous, as Garmin counts them") }),
      aerobic_te_sum: z.number(),
      anaerobic_te_sum: z.number(),
      longest: z
        .object({ activity_id: z.number(), date: z.string().nullable(), type_key: z.string(), name: z.string().nullable(), duration_s: z.number() })
        .nullable(),
    }),
  ),
  vo2max: z
    .object({ first: z.object({ date: z.string(), value: z.number() }), last: z.object({ date: z.string(), value: z.number() }), change: z.number() })
    .nullable(),
  load_check: z.object({
    basis: z.literal("duration"),
    acute_7d_duration_s: z.number(),
    chronic_weekly_avg_duration_s: z.number(),
    ratio: num,
    flag: z.enum(["insufficient_data", "low", "ok", "high", "very_high"]),
    message: z.string(),
  }),
  notes,
});

function sportTotals(list: Activity[]) {
  const m = new Map<string, { type_key: string; count: number; duration_s: number; distance_m: number }>();
  for (const a of list) {
    const k = typeKey(a);
    const t = m.get(k) ?? { type_key: k, count: 0, duration_s: 0, distance_m: 0 };
    t.count++;
    t.duration_s += n(a.duration) ?? 0;
    t.distance_m += n(a.distance) ?? 0;
    m.set(k, t);
  }
  return [...m.values()]
    .map((t) => ({ ...t, duration_s: Math.round(t.duration_s), distance_m: Math.round(t.distance_m) }))
    .sort((a, b) => b.duration_s - a.duration_s);
}

export function registerCompositesTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "garmin_trends_get",
    title: "Health trends",
    description:
      "Aligned day-by-day table of recovery and wellness metrics: sleep_score, sleep_duration_h, hrv_ms (with the HRV baseline band), rhr_bpm, body_battery_high/low, stress_avg (0–100), steps, weight_kg and vo2max. " +
      "Adds a trailing 7-day mean (smoothed_7d), per-metric baselines (mean, sd) over the range, and hard_sessions (aerobic TE ≥ 3.5, anaerobic TE ≥ 2.0, or ≥ 90 min). " +
      "Default last_30_days; at most 365 days. Pass `metrics` to fetch only what you need. Missing days are null. For one day in detail use garmin_daily_overview.",
    input: TrendsInput,
    output: TrendsResult.extend({ notes }),
    appUri: TRENDS_URI,
    handler: async (args, { garmin }) => {
      const today = await garmin.today();
      const r = resolveRange({ range: args.preset, start_date: args.start_date, end_date: args.end_date }, today, {
        defaultPreset: "last_30_days",
        maxDays: 365,
      });
      const metrics: TrendMetric[] = args.metrics?.length ? [...new Set(args.metrics)] : [...TREND_METRICS];
      const noteList: string[] = [];
      const sources = await collectTrends(garmin, r.start, r.end, metrics, noteList);
      const rows = buildRows(eachDay(r.start, r.end), metrics, sources);

      let hard: ReturnType<typeof hardSessions> | undefined;
      const acts = await soft(() => fetchActivities(garmin, r.start, r.end, 5));
      if (acts.ok) {
        hard = hardSessions(acts.value.activities);
        if (acts.value.truncated) noteList.push("Only the first 500 activities in the range were checked for hard sessions.");
      } else noteList.push(`Activities unavailable (${acts.reason}); hard_sessions omitted.`);

      const clamped = r.clamped ? `${r.clamped.reason} (requested start ${r.clamped.requested_start}).` : undefined;
      if (clamped) noteList.unshift(clamped);
      return {
        start_date: r.start,
        end_date: r.end,
        ...(clamped ? { clamped } : {}),
        metrics,
        rows,
        smoothed_7d: smooth7(rows, metrics),
        baselines: baselines(rows, metrics),
        ...(hard ? { hard_sessions: hard } : {}),
        ...(noteList.length ? { notes: noteList } : {}),
      };
    },
  });

  defineTool(server, deps, {
    name: "garmin_daily_overview",
    title: "Daily overview",
    description:
      "One day at a glance: daily summary (steps, calories, RHR, average stress, intensity minutes), the previous night's sleep (score, duration, stages), HRV against its baseline band, body battery (high, low, charged, drained), the day's activities, and plain-language flags " +
      "(HRV below baseline for 3+ days, RHR 5+ bpm above the 7-day average, sleep under 6 h, body battery peaking under 50). Sections without data are null and listed in `missing`. " +
      "Also returns the last 7 days as `rows` for the trends app. Default today. For multi-day trends use garmin_trends_get.",
    input: z.object({ date: DateInput.optional().describe("Day to summarise (default today)") }),
    output: DailyOverview,
    appUri: TRENDS_URI,
    handler: async (args, { garmin }) => {
      const today = await garmin.today();
      const date = resolveDate(args.date, today);
      const weekStart = addDays(date, -6);
      const missing: Array<{ section: string; reason: string }> = [];
      const flags: Array<{ code: string; message: string }> = [];
      const noteList: string[] = [];

      // Summary
      const day = await soft(() => garmin.get("summary.day", { calendarDate: date }));
      let summary: z.input<typeof DailyOverview>["summary"] = null;
      if (day.ok && day.value) {
        const s = day.value;
        summary = {
          steps: n(s.totalSteps),
          step_goal: n(s.dailyStepGoal),
          distance_m: n(s.totalDistanceMeters),
          active_kcal: n(s.activeKilocalories),
          total_kcal: n(s.totalKilocalories),
          rhr_bpm: n(s.restingHeartRate),
          rhr_7d_avg_bpm: n(s.lastSevenDaysAvgRestingHeartRate),
          stress_avg: n(s.averageStressLevel),
          stress_max: n(s.maxStressLevel),
          intensity_minutes_moderate: n(s.moderateIntensityMinutes),
          intensity_minutes_vigorous: n(s.vigorousIntensityMinutes),
        };
      } else missing.push({ section: "summary", reason: day.ok ? "No summary for this date" : day.reason });

      // Sleep (Garmin files last night's sleep under the wake-up date)
      const sl = await soft(() => garmin.get("sleep.daily", { date }));
      let sleep: z.input<typeof DailyOverview>["sleep"] = null;
      if (sl.ok && sl.value && n(sl.value.sleepTimeSeconds) !== null) {
        const s = sl.value;
        const secs = n(s.sleepTimeSeconds);
        sleep = {
          score: sleepScore(s),
          duration_s: secs,
          duration_h: secs === null ? null : round(secs / 3600),
          deep_s: n(s.deepSleepSeconds),
          light_s: n(s.lightSleepSeconds),
          rem_s: n(s.remSleepSeconds),
          awake_s: n(s.awakeSleepSeconds),
          avg_hr_bpm: n(s.avgHeartRate),
          avg_stress: n(s.avgSleepStress),
        };
      } else missing.push({ section: "sleep", reason: sl.ok ? "No sleep recorded for this night" : sl.reason });

      // HRV: one range call covers today and the 3-day check
      const hr = await soft(() => garmin.get("hrv.range", { fromDate: weekStart, toDate: date }));
      const hrvList = hr.ok ? (hr.value?.hrvSummaries ?? []) : [];
      const hrvByDate = new Map(hrvList.filter((h) => h.calendarDate).map((h) => [h.calendarDate!.slice(0, 10), h]));
      let hrv: z.input<typeof DailyOverview>["hrv"] = null;
      const todayHrv = hrvByDate.get(date);
      if (todayHrv && n(todayHrv.lastNightAvg) !== null) {
        const v = n(todayHrv.lastNightAvg)!;
        const lo = n(todayHrv.baseline?.balancedLow);
        const hi = n(todayHrv.baseline?.balancedUpper);
        hrv = {
          last_night_avg_ms: v,
          weekly_avg_ms: n(todayHrv.weeklyAvg),
          baseline_low_ms: lo,
          baseline_high_ms: hi,
          status: todayHrv.status ?? null,
          vs_baseline: lo === null || hi === null ? "unknown" : v < lo ? "below" : v > hi ? "above" : "within",
        };
      } else missing.push({ section: "hrv", reason: hr.ok ? "No overnight HRV for this date" : hr.reason });
      let below = 0;
      for (let i = 0; i < 7; i++) {
        const h = hrvByDate.get(addDays(date, -i));
        const v = n(h?.lastNightAvg);
        const lo = n(h?.baseline?.balancedLow);
        if (v === null || lo === null || v >= lo) break;
        below++;
      }
      if (below >= 3) flags.push({ code: "hrv_below_baseline", message: `HRV below baseline for ${below} consecutive days` });

      // Body battery
      const bb = await soft(() => garmin.get("bodyBattery.daily", { startDate: date, endDate: date }));
      let bodyBattery: z.input<typeof DailyOverview>["body_battery"] = null;
      const report = bb.ok ? (bb.value ?? []).find((x) => !x.date || x.date.slice(0, 10) === date) : undefined;
      const s = day.ok ? day.value : null;
      if (report || n(s?.bodyBatteryHighestValue) !== null) {
        const range = report ? bbRange(report) : { high: null, low: null };
        bodyBattery = {
          high: n(s?.bodyBatteryHighestValue) ?? range.high,
          low: n(s?.bodyBatteryLowestValue) ?? range.low,
          charged: n(report?.charged) ?? n(s?.bodyBatteryChargedValue),
          drained: n(report?.drained) ?? n(s?.bodyBatteryDrainedValue),
          at_wake: n(s?.bodyBatteryAtWakeTime),
          most_recent: n(s?.bodyBatteryMostRecentValue),
        };
      } else missing.push({ section: "body_battery", reason: bb.ok ? "No body battery data for this date" : bb.reason });

      // Activities
      const acts = await soft(() => garmin.get("activities.search", { startDate: date, endDate: date, limit: 20 }));
      const activities = acts.ok ? (acts.value ?? []).map(compactActivity) : null;
      if (!acts.ok) missing.push({ section: "activities", reason: acts.reason });

      // Flags
      if (summary?.rhr_bpm != null && summary.rhr_7d_avg_bpm != null && summary.rhr_bpm - summary.rhr_7d_avg_bpm >= 5)
        flags.push({
          code: "rhr_elevated",
          message: `Resting HR ${summary.rhr_bpm} bpm is ${summary.rhr_bpm - summary.rhr_7d_avg_bpm} bpm above the 7-day average`,
        });
      if (sleep?.duration_s != null && sleep.duration_s < 6 * 3600)
        flags.push({ code: "short_sleep", message: `Slept ${sleep.duration_h} h (under 6 h)` });
      if (bodyBattery?.high != null && bodyBattery.high < 50)
        flags.push({ code: "low_body_battery", message: `Body battery peaked at ${bodyBattery.high} (under 50)` });

      // Last 7 days for the trends app: summaries + sleep in two calls, HRV reused.
      let rows: TrendRow[] | undefined;
      const sum7 = await soft(() => garmin.get("summary.daily", { startDate: weekStart, endDate: date }));
      const sleep7 = await soft(() => garmin.get("sleep.summaries", { startDate: weekStart, endDate: date }));
      if (sum7.ok || sleep7.ok) {
        const metrics = TREND_METRICS.filter((m) => m !== "weight_kg" && m !== "vo2max");
        rows = buildRows(eachDay(weekStart, date), metrics, [
          sum7.ok ? fromDailySummaries(sum7.value?.data) : new Map(),
          sleep7.ok ? fromSleepSummaries(sleep7.value) : new Map(),
          fromHrvSummaries(hrvList),
        ]);
      } else noteList.push("The 7-day rows could not be loaded; use garmin_trends_get for trends.");

      return {
        date,
        summary,
        sleep,
        hrv,
        body_battery: bodyBattery,
        activities,
        flags,
        missing,
        ...(rows ? { rows } : {}),
        ...(noteList.length ? { notes: noteList } : {}),
      };
    },
  });

  defineTool(server, deps, {
    name: "garmin_training_overview",
    title: "Training overview",
    description:
      "Training summary per ISO week: activity count, duration_s and distance_m by sport (type_key), intensity minutes, summed aerobic/anaerobic training effect, and the longest session. " +
      "Also the VO2max change over the range and a load check (last 7 days of training time vs the weekly average of the 28 days before; ratio > 1.3 is a spike). " +
      "Default last_30_days; at most 180 days; reads up to 500 activities. For individual activities use garmin_activities_search.",
    input: z.object(RangeInput),
    output: TrainingOverview,
    handler: async (args, { garmin }) => {
      const today = await garmin.today();
      const r = resolveRange(args, today, { defaultPreset: "last_30_days", maxDays: 180 });
      const noteList: string[] = [];
      if (r.clamped) noteList.push(`${r.clamped.reason} (requested start ${r.clamped.requested_start}).`);

      // Fetch far enough back for the 28-day chronic window of the load check.
      const fetchStart = [r.start, addDays(r.end, -34)].sort()[0]!;
      const { activities: all, truncated } = await fetchActivities(garmin, fetchStart, r.end, 5);
      if (truncated) noteList.push("More than 500 activities: only the most recent 500 were counted.");
      const inRange = all.filter((a) => {
        const d = activityDate(a);
        return d !== null && d >= r.start && d <= r.end;
      });

      const summ = await soft(() => garmin.getRange("summary.daily", r.start, r.end));
      const intensity = new Map<Ymd, { mod: number | null; vig: number | null }>();
      if (summ.ok) {
        for (const d of summ.value.flatMap((c) => c.data?.data ?? []))
          if (d.calendarDate) intensity.set(d.calendarDate.slice(0, 10), { mod: n(d.intensityMinutes?.moderate), vig: n(d.intensityMinutes?.vigorous) });
      } else noteList.push(`Intensity minutes unavailable (${summ.reason}).`);

      const weekMap = new Map<string, { week_start: Ymd; acts: Activity[]; days: Ymd[] }>();
      for (const d of eachDay(r.start, r.end)) {
        const w = isoWeek(d);
        const e = weekMap.get(w.week) ?? { week_start: w.week_start, acts: [], days: [] };
        e.days.push(d);
        weekMap.set(w.week, e);
      }
      for (const a of inRange) weekMap.get(isoWeek(activityDate(a)!).week)?.acts.push(a);

      const weeks = [...weekMap.entries()].map(([week, e]) => {
        let mod: number | null = null;
        let vig: number | null = null;
        for (const d of e.days) {
          const im = intensity.get(d);
          if (im?.mod != null) mod = (mod ?? 0) + im.mod;
          if (im?.vig != null) vig = (vig ?? 0) + im.vig;
        }
        const longest = e.acts.reduce<Activity | null>((best, a) => ((n(a.duration) ?? 0) > (n(best?.duration) ?? -1) ? a : best), null);
        const sports = sportTotals(e.acts);
        return {
          week,
          week_start: e.week_start,
          count: e.acts.length,
          duration_s: sports.reduce((s, x) => s + x.duration_s, 0),
          distance_m: sports.reduce((s, x) => s + x.distance_m, 0),
          by_sport: sports,
          intensity_minutes: { moderate: mod, vigorous: vig, total: mod === null && vig === null ? null : (mod ?? 0) + 2 * (vig ?? 0) },
          aerobic_te_sum: round(e.acts.reduce((s, a) => s + (n(a.aerobicTrainingEffect) ?? 0), 0), 1)!,
          anaerobic_te_sum: round(e.acts.reduce((s, a) => s + (n(a.anaerobicTrainingEffect) ?? 0), 0), 1)!,
          longest: longest
            ? {
                activity_id: longest.activityId ?? 0,
                date: activityDate(longest),
                type_key: typeKey(longest),
                name: userText(longest.activityName),
                duration_s: Math.round(n(longest.duration) ?? 0),
              }
            : null,
        };
      });

      let vo2max: z.input<typeof TrainingOverview>["vo2max"] = null;
      const vo = await soft(() => garmin.get("vo2max.daily", { startDate: r.start, endDate: r.end }));
      if (vo.ok) {
        const pts = [...fromVo2max(vo.value).entries()]
          .filter(([, v]) => typeof v.vo2max === "number")
          .map(([date, v]) => ({ date, value: v.vo2max as number }))
          .sort((a, b) => a.date.localeCompare(b.date));
        if (pts.length) vo2max = { first: pts[0]!, last: pts.at(-1)!, change: round(pts.at(-1)!.value - pts[0]!.value, 1)! };
      } else noteList.push(`VO2max unavailable (${vo.reason}).`);

      const sports = sportTotals(inRange);
      return {
        start_date: r.start,
        end_date: r.end,
        totals: {
          count: inRange.length,
          duration_s: sports.reduce((s, x) => s + x.duration_s, 0),
          distance_m: sports.reduce((s, x) => s + x.distance_m, 0),
          by_sport: sports,
        },
        weeks,
        vo2max,
        load_check: loadCheck(all, r.end),
        ...(noteList.length ? { notes: noteList } : {}),
      };
    },
  });
}

