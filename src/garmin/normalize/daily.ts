import type {
  BodyBatteryDailyReportDTO,
  DailySpO2AndAcclimationDTO,
  MultiValueWellnessChartItemDTO,
  StepsDailyStatDTO,
  UserDailyHydrationDTO,
  UserDailySummaryDto,
  UserDailySummaryV2DTO,
} from "../schemas/generated.ts";
import { userText } from "../../lib/untrusted.ts";
import { gmtToIso, gmtToMs, lttb, seriesPoints, type Point } from "./heart.ts";

/** Drops null/undefined keys so long lists stay small in the model's context. */
export function compact<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined) out[k] = v;
  return out as Partial<T>;
}

const ms2s = (v: number | null | undefined) => (typeof v === "number" ? Math.round(v / 1000) : null);
const round = (v: number | null | undefined, dp = 0) => (typeof v === "number" ? Math.round(v * 10 ** dp) / 10 ** dp : null);

/** One day of the daily summary, the same shape whichever endpoint it came from. */
export interface DailyRow {
  date: string | null;
  steps?: number | null;
  step_goal?: number | null;
  distance_m?: number | null;
  floors_ascended?: number | null;
  floors_descended?: number | null;
  total_kcal?: number | null;
  active_kcal?: number | null;
  bmr_kcal?: number | null;
  consumed_kcal?: number | null;
  resting_hr_bpm?: number | null;
  min_hr_bpm?: number | null;
  max_hr_bpm?: number | null;
  resting_hr_7d_avg_bpm?: number | null;
  avg_stress?: number | null;
  max_stress?: number | null;
  stress_qualifier?: string | null;
  body_battery_high?: number | null;
  body_battery_low?: number | null;
  body_battery_charged?: number | null;
  body_battery_drained?: number | null;
  body_battery_latest?: number | null;
  body_battery_at_wake?: number | null;
  intensity_minutes_moderate?: number | null;
  intensity_minutes_vigorous?: number | null;
  intensity_minutes_weekly_goal?: number | null;
  sleep_s?: number | null;
  highly_active_s?: number | null;
  active_s?: number | null;
  sedentary_s?: number | null;
  spo2_avg_pct?: number | null;
  spo2_lowest_pct?: number | null;
  respiration_avg_brpm?: number | null;
  respiration_min_brpm?: number | null;
  respiration_max_brpm?: number | null;
  hydration_ml?: number | null;
  hydration_goal_ml?: number | null;
  abnormal_hr_alerts?: number | null;
}

/** `usersummary/daily` (single day). */
export function dailyRowFromDay(d: UserDailySummaryDto): DailyRow {
  return compact({
    date: d.calendarDate ?? null,
    steps: d.totalSteps,
    step_goal: d.dailyStepGoal,
    distance_m: d.totalDistanceMeters,
    floors_ascended: round(d.floorsAscended, 1),
    floors_descended: round(d.floorsDescended, 1),
    total_kcal: d.totalKilocalories,
    active_kcal: d.activeKilocalories,
    bmr_kcal: d.bmrKilocalories,
    consumed_kcal: d.consumedKilocalories,
    resting_hr_bpm: d.restingHeartRate,
    min_hr_bpm: d.minHeartRate,
    max_hr_bpm: d.maxHeartRate,
    resting_hr_7d_avg_bpm: d.lastSevenDaysAvgRestingHeartRate,
    avg_stress: d.averageStressLevel,
    max_stress: d.maxStressLevel,
    stress_qualifier: d.stressQualifier,
    body_battery_high: d.bodyBatteryHighestValue,
    body_battery_low: d.bodyBatteryLowestValue,
    body_battery_charged: d.bodyBatteryChargedValue,
    body_battery_drained: d.bodyBatteryDrainedValue,
    body_battery_latest: d.bodyBatteryMostRecentValue,
    body_battery_at_wake: d.bodyBatteryAtWakeTime,
    intensity_minutes_moderate: d.moderateIntensityMinutes,
    intensity_minutes_vigorous: d.vigorousIntensityMinutes,
    intensity_minutes_weekly_goal: d.intensityMinutesGoal,
    sleep_s: d.sleepingSeconds,
    highly_active_s: d.highlyActiveSeconds,
    active_s: d.activeSeconds,
    sedentary_s: d.sedentarySeconds,
    spo2_avg_pct: d.averageSpo2,
    spo2_lowest_pct: d.lowestSpo2,
    respiration_avg_brpm: d.avgWakingRespirationValue,
    respiration_min_brpm: d.lowestRespirationValue,
    respiration_max_brpm: d.highestRespirationValue,
    hydration_ml: d.hydrationValueInML,
    hydration_goal_ml: d.hydrationGoalInML,
    abnormal_hr_alerts: d.abnormalHeartRateAlertsCount,
  }) as DailyRow;
}

/** `v2/dailysummaries` (range). */
export function dailyRowFromV2(d: UserDailySummaryV2DTO): DailyRow {
  const m = d.movement;
  return compact({
    date: d.calendarDate ?? null,
    steps: m?.steps?.value,
    step_goal: m?.steps?.goal,
    distance_m: m?.steps?.distanceInMeters,
    floors_ascended: round(m?.floorsAscended?.value, 1),
    floors_descended: round(m?.floorsDescended?.value, 1),
    total_kcal: d.calories?.burnedTotal,
    active_kcal: d.calories?.burnedActive,
    bmr_kcal: d.calories?.burnedResting,
    consumed_kcal: d.calories?.consumedValue,
    resting_hr_bpm: d.heartRate?.restingValue,
    min_hr_bpm: d.heartRate?.minValue,
    max_hr_bpm: d.heartRate?.maxValue,
    avg_stress: d.stress?.avgLevel,
    max_stress: d.stress?.maxLevel,
    stress_qualifier: d.stress?.qualifier,
    body_battery_high: d.bodyBattery?.maxValue,
    body_battery_low: d.bodyBattery?.minValue,
    body_battery_charged: d.bodyBattery?.chargedValue,
    body_battery_drained: d.bodyBattery?.drainedValue,
    body_battery_latest: d.bodyBattery?.latestValue,
    intensity_minutes_moderate: d.intensityMinutes?.moderate,
    intensity_minutes_vigorous: d.intensityMinutes?.vigorous,
    intensity_minutes_weekly_goal: d.intensityMinutes?.goal,
    spo2_avg_pct: d.pulseOx?.avgValue,
    spo2_lowest_pct: d.pulseOx?.minValue,
    respiration_avg_brpm: d.respiration?.avgValue,
    respiration_min_brpm: d.respiration?.minValue,
    respiration_max_brpm: d.respiration?.maxValue,
    hydration_ml: d.hydration?.consumedInMl,
    hydration_goal_ml: d.hydration?.goalInMl,
    abnormal_hr_alerts: d.heartRate?.alertCount,
  }) as DailyRow;
}

const mean = (xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};
const sum = (xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) : null;
};

/** Averages over a range of daily rows (days without the metric are skipped). */
export function dailyAverages(rows: DailyRow[]) {
  return compact({
    days_with_data: rows.filter((r) => r.steps != null || r.resting_hr_bpm != null).length,
    avg_steps: mean(rows.map((r) => r.steps)),
    total_steps: sum(rows.map((r) => r.steps)),
    avg_resting_hr_bpm: mean(rows.map((r) => r.resting_hr_bpm)),
    avg_stress: mean(rows.map((r) => r.avg_stress)),
    avg_body_battery_high: mean(rows.map((r) => r.body_battery_high)),
    avg_body_battery_low: mean(rows.map((r) => r.body_battery_low)),
    avg_active_kcal: mean(rows.map((r) => r.active_kcal)),
    total_intensity_minutes_weighted: sum(rows.map((r) => (r.intensity_minutes_moderate ?? 0) + 2 * (r.intensity_minutes_vigorous ?? 0) || null)),
  });
}

const max = (xs: Array<number | null | undefined>) => {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  return v.length ? Math.max(...v) : null;
};

// ---- wellness stats -------------------------------------------------------------------------------------

/** De-duplicates by date (last one wins) and sorts ascending. */
function byDate<T extends { date: string | null }>(rows: T[]): T[] {
  const m = new Map<string, T>();
  for (const r of rows) if (r.date) m.set(r.date, r);
  return [...m.values()].sort((a, b) => (a.date! < b.date! ? -1 : 1));
}

export function stepsRows(items: StepsDailyStatDTO[]) {
  return byDate(
    items.map((s) =>
      compact({
        date: s.calendarDate ?? null,
        steps: s.totalSteps,
        step_goal: s.stepGoal,
        distance_m: s.totalDistance,
        goal_met: typeof s.totalSteps === "number" && typeof s.stepGoal === "number" ? s.totalSteps >= s.stepGoal : null,
      }) as { date: string | null; steps?: number; step_goal?: number; distance_m?: number; goal_met?: boolean },
    ),
  );
}

export function stressRows(items: MultiValueWellnessChartItemDTO[]) {
  return byDate(
    items.map((s) => {
      const v = s.values ?? {};
      return compact({
        date: s.calendarDate ?? null,
        avg_stress: v.overallStressLevel,
        high_stress_s: v.highStressDuration,
        medium_stress_s: v.mediumStressDuration,
        low_stress_s: v.lowStressDuration,
        rest_s: v.restStressDuration,
      }) as { date: string | null; avg_stress?: number; high_stress_s?: number; medium_stress_s?: number; low_stress_s?: number; rest_s?: number };
    }),
  );
}

export function hydrationRows(items: UserDailyHydrationDTO[]) {
  return byDate(
    items.map((s) =>
      compact({
        date: s.calendarDate ?? null,
        intake_ml: round(s.valueInML),
        goal_ml: round(s.goalInML),
      }) as { date: string | null; intake_ml?: number; goal_ml?: number },
    ),
  );
}

export function statsSummary(metric: "steps" | "stress" | "hydration", rows: Array<Record<string, unknown>>) {
  const col = (k: string) => rows.map((r) => r[k] as number | undefined);
  if (metric === "steps")
    return compact({
      days_with_data: rows.filter((r) => r.steps != null).length,
      avg_steps: mean(col("steps")),
      total_steps: sum(col("steps")),
      days_goal_met: rows.filter((r) => r.goal_met === true).length,
    });
  if (metric === "stress")
    return compact({
      days_with_data: rows.filter((r) => r.avg_stress != null).length,
      avg_stress: mean(col("avg_stress")),
      max_daily_avg_stress: max(col("avg_stress")),
      avg_high_stress_s: mean(col("high_stress_s")),
    });
  return compact({
    days_with_data: rows.filter((r) => (r.intake_ml as number | undefined) != null && (r.intake_ml as number) > 0).length,
    avg_intake_ml: mean(col("intake_ml")),
    total_intake_ml: sum(col("intake_ml")),
  });
}

// ---- body battery ---------------------------------------------------------------------------------------

export function bodyBatteryRow(r: BodyBatteryDailyReportDTO, tz: string, opts: { includeSeries: boolean; maxPoints: number }) {
  const pts: Point[] = seriesPoints(
    r.bodyBatteryValuesArray,
    r.bodyBatteryValueDescriptorDTOList?.map((d) => ({ index: d.bodyBatteryValueDescriptorIndex, key: d.bodyBatteryValueDescriptorKey })),
    "bodyBatteryLevel",
  );
  const levels = pts.map((p) => p[1]);
  const events = (r.bodyBatteryActivityEvent ?? []).map((e) => {
    const startMs = gmtToMs(e.eventStartTimeGmt);
    return compact({
      type: e.eventType,
      start: startMs === null ? null : gmtToIso(e.eventStartTimeGmt, tz),
      duration_s: ms2s(e.durationInMilliseconds),
      impact: e.bodyBatteryImpact,
      feedback: e.shortFeedback ?? e.feedbackType,
      activity_type: e.activityType,
      activity_id: e.activityId,
      name: userText(e.activityName),
    });
  });
  const fb = r.endOfDayBodyBatteryDynamicFeedbackEvent ?? r.bodyBatteryDynamicFeedbackEvent;
  return compact({
    date: r.date ?? null,
    charged: r.charged,
    drained: r.drained,
    high: levels.length ? Math.max(...levels) : null,
    low: levels.length ? Math.min(...levels) : null,
    latest: pts.length ? pts[pts.length - 1]![1] : null,
    start: gmtToIso(r.startTimestampGMT, tz),
    end: gmtToIso(r.endTimestampGMT, tz),
    feedback: fb?.feedbackLongType ?? fb?.feedbackShortType,
    events: events.length ? events : null,
    series: opts.includeSeries && pts.length ? lttb(pts, opts.maxPoints) : null,
  });
}

// ---- SpO2 -----------------------------------------------------------------------------------------------

export function spo2Day(d: DailySpO2AndAcclimationDTO, tz: string, opts: { detailed: boolean; maxPoints: number }) {
  const hourly = seriesPoints(
    d.spO2HourlyAverages,
    d.spO2HourlyAveragesDescriptorList?.map((x) => ({ index: x.spo2ValueDescIndex, key: x.spo2ValueDescKey })),
    "spo2Level",
  );
  const single = seriesPoints(
    d.spO2SingleValues,
    d.spO2SingleValuesDescriptorList?.map((x) => ({ index: x.spo2ValueDescriptorIndex, key: x.spo2ValueDescriptorKey })),
    "spo2Reading",
  );
  const env = seriesPoints(
    d.monitoringEnvironmentValues,
    d.monitoringEnvironmentValuesDescriptorList?.map((x) => ({ index: x.monEnvValueDescIndex, key: x.monEnvValueDescKey })),
    "monitoringEnvironmentLevel",
  );
  const envLevels = env.map((p) => p[1]);
  return compact({
    date: d.calendarDate ?? null,
    avg_pct: d.averageSpO2,
    lowest_pct: d.lowestSpO2,
    latest_pct: d.latestSpO2,
    latest_at: gmtToIso(d.latestSpO2TimestampGMT, tz),
    avg_7d_pct: round(d.lastSevenDaysAvgSpO2, 1),
    sleep_avg_pct: d.avgSleepSpO2,
    sleep_start: gmtToIso(d.sleepStartTimestampGMT, tz),
    sleep_end: gmtToIso(d.sleepEndTimestampGMT, tz),
    next_sleep_avg_pct: d.avgTomorrowSleepSpO2,
    monitoring_environment_max: envLevels.length ? Math.max(...envLevels) : null,
    hourly_points: hourly.length,
    hourly: opts.detailed && hourly.length ? lttb(hourly, opts.maxPoints) : null,
    readings: opts.detailed && single.length ? lttb(single, opts.maxPoints) : null,
    monitoring_environment: opts.detailed && env.length ? lttb(env, opts.maxPoints) : null,
  });
}
