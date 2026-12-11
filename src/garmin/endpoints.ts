import type { z } from "zod";
import { operations } from "./schemas/generated.ts";

/**
 * Friendly keys for every GET in Garmin's Personal API spec. Params, responses and descriptions come
 * from the generated `operations` (see scripts/gen-schemas.ts); this file only adds names and range limits.
 */
type Path = keyof typeof operations;

export interface EndpointMeta<P extends Path = Path> {
  path: P;
  /** Inclusive date range params and the largest span (days) Garmin accepts in one request. */
  range?: { from: string; to: string; maxDays: number };
}

const ep = <P extends Path>(path: P, range?: EndpointMeta["range"]) => ({ path, range, ...operations[path] });
const dates = (maxDays: number) => ({ from: "startDate", to: "endDate", maxDays });

export const endpoints = {
  "profile.settings": ep("/userprofile-service/userprofile/settings"),
  "summary.day": ep("/usersummary-service/usersummary/daily"),
  "summary.daily": ep("/usersummary-service/v2/dailysummaries", dates(365)),
  "stats.steps": ep("/usersummary-service/stats/steps/daily/{startDate}/{endDate}", dates(28)),
  "stats.stress": ep("/usersummary-service/stats/stress/daily/{startDate}/{endDate}", dates(28)),
  "stats.hydration": ep("/usersummary-service/stats/hydration/daily/{startDate}/{endDate}", dates(31)),
  "heartRate.daily": ep("/wellness-service/wellness/dailyHeartRate"),
  "spo2.daily": ep("/wellness-service/wellness/daily/spo2acclimation/{calendarDate}"),
  "bodyBattery.daily": ep("/wellness-service/wellness/bodyBattery/reports/daily", dates(31)),
  "sleep.daily": ep("/sleep-service/sleep/dailySleep"),
  "sleep.summaries": ep("/sleep-service/sleep/dailySleepSummariesByDate", dates(31)),
  "hrv.daily": ep("/hrv-service/hrv/{calendarDate}"),
  // Range limit not documented; 31 matches the other daily-range endpoints.
  "hrv.range": ep("/hrv-service/hrv/daily/{fromDate}/{toDate}", { from: "fromDate", to: "toDate", maxDays: 31 }),
  "zones.heartRate": ep("/biometric-service/heartRateZones/v2"),
  "fitnessAge.daily": ep("/fitnessage-service/fitnessage/v2/{calendarDate}"),
  "vo2max.daily": ep("/metrics-service/metrics/maxmet/daily/{startDate}/{endDate}"),
  "weight.range": ep("/weight-service/weight/range/{startDate}/{endDate}"),
  "weight.all": ep("/weight-service/weight/all/{startDate}/{endDate}", dates(364)),
  "weight.goal": ep("/goal-service/goal/user/effective/weightgoal/{startDate}/{endDate}"),
  "nutrition.foodLog": ep("/nutrition-service/food/logs/{date}"),
  "menstrual.summary": ep("/periodichealth-service/menstrualcycle/summary/{calendarDate}"),
  "menstrual.dayView": ep("/periodichealth-service/menstrualcycle/dayview/{calendarDate}"),
  "wellnessActivities.range": ep("/wellnessactivity-service/activity/summary/range/{fromDate}/{untilDate}"),
  "activityTypes.list": ep("/activity-service/activity/activityTypes/simple"),
  "activities.search": ep("/activitylist-service/activities/search/activities"),
  "activity.get": ep("/activity-service/activity/{activityId}"),
  "activity.workouts": ep("/activity-service/activity/{activityId}/workouts"),
} as const;

export type Endpoints = typeof endpoints;
export type EndpointKey = keyof Endpoints;
/** What callers pass. */
export type ParamsOf<K extends EndpointKey> = z.input<Endpoints[K]["params"]>;
/** Parsed response. */
export type ResponseOf<K extends EndpointKey> = z.output<Endpoints[K]["response"]>;

/** Splits validated params into the request path and query string values. */
export function buildRequest(key: EndpointKey, params: Record<string, unknown>): { path: string; query: Record<string, unknown> } {
  const def = endpoints[key];
  const query: Record<string, unknown> = { ...params };
  let path: string = def.path;
  for (const name of def.pathParams) {
    path = path.replace(`{${name}}`, encodeURIComponent(String(params[name])));
    delete query[name];
  }
  return { path, query };
}

/** Binary download, not JSON: returns the activity's original FIT file inside a ZIP. */
export const ACTIVITY_FIT_PATH = (activityId: number) => `/download-service/files/activity/${activityId}`;
export const TOKEN_EXCHANGE_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
