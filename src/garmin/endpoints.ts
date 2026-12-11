import { z } from "zod";
import { CalendarDate, DateParams, DateRangeParams, NoParams } from "./schemas/common.ts";
import * as A from "./schemas/activities.ts";
import * as B from "./schemas/body.ts";
import * as M from "./schemas/metrics.ts";
import * as N from "./schemas/nutrition.ts";
import * as S from "./schemas/sleep.ts";
import * as W from "./schemas/wellness.ts";

/**
 * Where an endpoint is known from:
 * - `official`: listed in Garmin's connect-personal-api-python client.
 * - `community`: reported working with a Personal API key by third-party projects.
 */
export type EndpointSource = "official" | "community";

type Query = Record<string, string | number | boolean | undefined>;

export interface EndpointDef<P extends z.ZodType, R extends z.ZodType> {
  params: P;
  response: R;
  path: (p: z.output<P>) => string;
  query?: (p: z.output<P>) => Query;
  /** Largest inclusive date range Garmin accepts in one request. */
  maxRangeDays?: number;
  source: EndpointSource;
}

const def = <P extends z.ZodType, R extends z.ZodType>(d: EndpointDef<P, R>) => d;

const ActivityIdParams = z.object({ activityId: z.number().int().positive() });
const DayViewParams = z.object({ date: CalendarDate, todayDate: CalendarDate });
const BodyBatteryParams = DateRangeParams.extend({ chunks: z.boolean().optional() });
const MaxMetParams = DateRangeParams.extend({ sport: z.string().optional() });

/** Every GET the Personal API exposes, keyed by a stable `endpointKey`. */
export const endpoints = {
  "profile.settings": def({
    params: NoParams,
    response: W.UserProfileSettings,
    path: () => "/userprofile-service/userprofile/settings",
    source: "official",
  }),
  "summary.daily": def({
    params: DateRangeParams,
    response: W.DailySummaries,
    path: () => "/usersummary-service/v2/dailysummaries",
    query: (p) => ({ startDate: p.startDate, endDate: p.endDate }),
    maxRangeDays: 365,
    source: "official",
  }),
  "stats.steps": def({
    params: DateRangeParams,
    response: W.DailyStepsStats,
    path: (p) => `/usersummary-service/stats/steps/daily/${p.startDate}/${p.endDate}`,
    maxRangeDays: 28,
    source: "official",
  }),
  "stats.stress": def({
    params: DateRangeParams,
    response: W.DailyStressStats,
    path: (p) => `/usersummary-service/stats/stress/daily/${p.startDate}/${p.endDate}`,
    maxRangeDays: 28,
    source: "official",
  }),
  "stats.hydration": def({
    params: DateRangeParams,
    response: W.DailyHydrationStats,
    path: (p) => `/usersummary-service/stats/hydration/daily/${p.startDate}/${p.endDate}`,
    maxRangeDays: 31,
    source: "official",
  }),
  "heartRate.daily": def({
    params: DateParams,
    response: W.DailyHeartRate,
    path: () => "/wellness-service/wellness/dailyHeartRate",
    query: (p) => ({ date: p.date }),
    source: "official",
  }),
  "spo2.daily": def({
    params: DateParams,
    response: W.DailySpo2Acclimation,
    path: (p) => `/wellness-service/wellness/daily/spo2acclimation/${p.date}`,
    source: "official",
  }),
  "bodyBattery.daily": def({
    params: BodyBatteryParams,
    response: W.BodyBatteryReport,
    path: () => "/wellness-service/wellness/bodyBattery/reports/daily",
    query: (p) => ({ startDate: p.startDate, endDate: p.endDate, chunks: p.chunks }),
    maxRangeDays: 31,
    source: "official",
  }),
  "sleep.daily": def({
    params: DateParams,
    response: S.DailySleep,
    path: () => "/sleep-service/sleep/dailySleep",
    query: (p) => ({ date: p.date }),
    source: "official",
  }),
  "sleep.summaries": def({
    params: DateRangeParams,
    response: S.DailySleepSummaries,
    path: () => "/sleep-service/sleep/dailySleepSummariesByDate",
    query: (p) => ({ startDate: p.startDate, endDate: p.endDate }),
    maxRangeDays: 31,
    source: "official",
  }),
  "hrv.daily": def({
    params: DateParams,
    response: M.DailyHrv,
    path: (p) => `/hrv-service/hrv/${p.date}`,
    source: "official",
  }),
  "hrv.range": def({
    params: DateRangeParams,
    response: M.HrvRange,
    path: (p) => `/hrv-service/hrv/daily/${p.startDate}/${p.endDate}`,
    maxRangeDays: 31,
    source: "official",
  }),
  "zones.heartRate": def({
    params: NoParams,
    response: M.HeartRateZones,
    path: () => "/biometric-service/heartRateZones/v2",
    source: "official",
  }),
  "fitnessAge.daily": def({
    params: DateParams,
    response: M.FitnessAge,
    path: (p) => `/fitnessage-service/fitnessage/v2/${p.date}`,
    source: "official",
  }),
  "vo2max.daily": def({
    params: MaxMetParams,
    response: M.MaxMetDaily,
    path: (p) => `/metrics-service/metrics/maxmet/daily/${p.startDate}/${p.endDate}`,
    query: (p) => ({ sport: p.sport }),
    source: "community",
  }),
  "weight.range": def({
    params: DateRangeParams,
    response: B.WeightRange,
    path: (p) => `/weight-service/weight/range/${p.startDate}/${p.endDate}`,
    query: () => ({ includeAll: true }),
    source: "official",
  }),
  "weight.goal": def({
    params: DateRangeParams,
    response: B.WeightGoals,
    path: (p) => `/goal-service/goal/user/effective/weightgoal/${p.startDate}/${p.endDate}`,
    source: "official",
  }),
  "nutrition.foodLog": def({
    params: DateParams,
    response: N.DailyFoodLog,
    path: (p) => `/nutrition-service/food/logs/${p.date}`,
    source: "official",
  }),
  "menstrual.summary": def({
    params: DateParams,
    response: N.MenstrualCycleSummary,
    path: (p) => `/periodichealth-service/menstrualcycle/summary/${p.date}`,
    source: "official",
  }),
  "menstrual.dayView": def({
    params: DayViewParams,
    response: N.MenstrualCycleDayView,
    path: (p) => `/periodichealth-service/menstrualcycle/dayview/${p.date}`,
    query: (p) => ({ todayDate: p.todayDate }),
    source: "official",
  }),
  "wellnessActivities.range": def({
    params: DateRangeParams,
    response: W.WellnessActivitySummaries,
    path: (p) => `/wellnessactivity-service/activity/summary/range/${p.startDate}/${p.endDate}`,
    source: "official",
  }),
  "activityTypes.list": def({
    params: NoParams,
    response: A.ActivityTypes,
    path: () => "/activity-service/activity/activityTypes/simple",
    source: "community",
  }),
  "activities.search": def({
    params: A.ActivitySearchParams,
    response: A.ActivitySearchResult,
    path: () => "/activitylist-service/activities/search/activities",
    query: (p) => ({ ...p }),
    source: "official",
  }),
  "activity.get": def({
    params: ActivityIdParams,
    response: A.ActivityDetail,
    path: (p) => `/activity-service/activity/${p.activityId}`,
    source: "official",
  }),
  "activity.workouts": def({
    params: ActivityIdParams,
    response: A.ActivityWorkouts,
    path: (p) => `/activity-service/activity/${p.activityId}/workouts`,
    source: "official",
  }),
} as const;

export type Endpoints = typeof endpoints;
export type EndpointKey = keyof Endpoints;
/** What callers pass (defaults applied by the schema). */
export type ParamsOf<K extends EndpointKey> = z.input<Endpoints[K]["params"]>;
/** Parsed, normalised response. */
export type ResponseOf<K extends EndpointKey> = z.output<Endpoints[K]["response"]>;

/** Binary download, not JSON: returns the activity's original FIT file inside a ZIP. */
export const ACTIVITY_FIT_PATH = (activityId: number) => `/download-service/files/activity/${activityId}`;
export const TOKEN_EXCHANGE_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
