import { z } from "zod";
import { CalendarDate, GmtTimestamp, LocalTimestamp, TimeValuePair, bool, listOf, num, str } from "./common.ts";

/** `/userprofile-service/userprofile/settings` */
export const UserProfileSettings = z.looseObject({
  id: num,
  userData: z
    .looseObject({
      gender: str,
      weight: num, // grams
      height: num, // centimetres
      timeFormat: str,
      birthDate: str,
      measurementSystem: str, // "metric" | "statute_us" | "statute_uk"
      activityLevel: num,
      handedness: str,
      powerFormat: z.looseObject({ formatKey: str, formatId: num }).nullish(),
      heartRateFormat: z.looseObject({ formatKey: str, formatId: num }).nullish(),
      firstDayOfWeek: z.looseObject({ dayId: num, dayName: str, sortOrder: num }).nullish(),
      vo2MaxRunning: num,
      vo2MaxCycling: num,
      lactateThresholdSpeed: num,
      lactateThresholdHeartRate: num,
      thresholdHeartRateAutoDetected: bool,
      intensityMinutesCalcMethod: str,
      moderateIntensityMinutesHrZone: num,
      vigorousIntensityMinutesHrZone: num,
      hydrationMeasurementUnit: str,
      hydrationAutoGoalEnabled: bool,
    })
    .nullish(),
  userSleep: z
    .looseObject({ sleepTime: num, defaultSleepTime: bool, wakeTime: num, defaultWakeTime: bool })
    .nullish(),
  connectDate: str,
  sourceType: str,
});
export type UserProfileSettings = z.infer<typeof UserProfileSettings>;

/** One day from `/usersummary-service/v2/dailysummaries`. Field names follow the Connect daily summary. */
export const DailySummary = z.looseObject({
  calendarDate: CalendarDate.nullish(),
  userProfileId: num,
  totalKilocalories: num,
  activeKilocalories: num,
  bmrKilocalories: num,
  wellnessKilocalories: num,
  totalSteps: num,
  dailyStepGoal: num,
  totalDistanceMeters: num,
  wellnessDistanceMeters: num,
  highlyActiveSeconds: num,
  activeSeconds: num,
  sedentarySeconds: num,
  sleepingSeconds: num,
  moderateIntensityMinutes: num,
  vigorousIntensityMinutes: num,
  intensityMinutesGoal: num,
  floorsAscended: num,
  floorsDescended: num,
  userFloorsAscendedGoal: num,
  minHeartRate: num,
  maxHeartRate: num,
  restingHeartRate: num,
  lastSevenDaysAvgRestingHeartRate: num,
  averageStressLevel: num,
  maxStressLevel: num,
  stressDuration: num,
  restStressDuration: num,
  activityStressDuration: num,
  lowStressDuration: num,
  mediumStressDuration: num,
  highStressDuration: num,
  stressQualifier: str,
  bodyBatteryChargedValue: num,
  bodyBatteryDrainedValue: num,
  bodyBatteryHighestValue: num,
  bodyBatteryLowestValue: num,
  bodyBatteryMostRecentValue: num,
  bodyBatteryAtWakeTime: num,
  averageSpo2: num,
  lowestSpo2: num,
  latestSpo2: num,
  avgWakingRespirationValue: num,
  highestRespirationValue: num,
  lowestRespirationValue: num,
  wellnessStartTimeLocal: LocalTimestamp.nullish(),
  wellnessEndTimeLocal: LocalTimestamp.nullish(),
});
export type DailySummary = z.infer<typeof DailySummary>;
export const DailySummaries = listOf(DailySummary, ["dailySummaries", "summaries", "items"]);

/** `/usersummary-service/stats/steps/daily/{from}/{to}` */
export const DailyStepsStat = z.looseObject({
  calendarDate: CalendarDate,
  totalSteps: num,
  stepGoal: num,
  totalDistance: num, // metres
});
export const DailyStepsStats = z.array(DailyStepsStat);

/** `/usersummary-service/stats/stress/daily/{from}/{to}` */
export const DailyStressStat = z.looseObject({
  calendarDate: CalendarDate,
  values: z
    .looseObject({
      overallStressLevel: num,
      restStressDuration: num,
      lowStressDuration: num,
      mediumStressDuration: num,
      highStressDuration: num,
    })
    .nullish(),
});
export const DailyStressStats = z.array(DailyStressStat);

/** `/usersummary-service/stats/hydration/daily/{from}/{to}` */
export const DailyHydrationStat = z.looseObject({
  calendarDate: CalendarDate,
  values: z.looseObject({ goalInML: num, valueInML: num, sweatLossInML: num }).nullish(),
});
export const DailyHydrationStats = z.array(DailyHydrationStat);

/** `/wellness-service/wellness/dailyHeartRate?date=` */
export const DailyHeartRate = z.looseObject({
  userProfilePK: num,
  calendarDate: CalendarDate.nullish(),
  startTimestampGMT: GmtTimestamp.nullish(),
  endTimestampGMT: GmtTimestamp.nullish(),
  startTimestampLocal: LocalTimestamp.nullish(),
  endTimestampLocal: LocalTimestamp.nullish(),
  maxHeartRate: num,
  minHeartRate: num,
  restingHeartRate: num,
  lastSevenDaysAvgRestingHeartRate: num,
  heartRateValueDescriptors: z.array(z.looseObject({ key: z.string(), index: z.number() })).nullish(),
  heartRateValues: z.array(TimeValuePair).nullish(),
});
export type DailyHeartRate = z.infer<typeof DailyHeartRate>;

/** `/wellness-service/wellness/daily/spo2acclimation/{date}` (shape least certain of the set). */
export const DailySpo2Acclimation = z.looseObject({
  userProfilePK: num,
  calendarDate: CalendarDate.nullish(),
  averageSpO2: num,
  lowestSpO2: num,
  latestSpO2: num,
  latestSpO2TimestampGMT: GmtTimestamp.nullish(),
  avgSleepSpO2: num,
  averageAltitude: num,
  acclimationPercentage: num,
  spO2HourlyAverages: z.array(TimeValuePair).nullish(),
});
export type DailySpo2Acclimation = z.infer<typeof DailySpo2Acclimation>;

/** One day from `/wellness-service/wellness/bodyBattery/reports/daily`. */
export const BodyBatteryDay = z.looseObject({
  date: CalendarDate,
  charged: num,
  drained: num,
  startTimestampGMT: GmtTimestamp.nullish(),
  endTimestampGMT: GmtTimestamp.nullish(),
  startTimestampLocal: LocalTimestamp.nullish(),
  endTimestampLocal: LocalTimestamp.nullish(),
  /** Rows of `[epochMillis, level]` or `[epochMillis, status, level, version]`; see descriptors. */
  bodyBatteryValuesArray: z.array(z.array(z.union([z.number(), z.string(), z.null()]))).nullish(),
  bodyBatteryValueDescriptorDTOList: z
    .array(z.looseObject({ bodyBatteryValueDescriptorIndex: z.number(), bodyBatteryValueDescriptorKey: z.string() }))
    .nullish(),
  bodyBatteryDynamicFeedbackEvent: z.looseObject({ eventTimestampGmt: str, bodyBatteryLevel: str, feedbackShortType: str, feedbackLongType: str }).nullish(),
  endOfDayBodyBatteryDynamicFeedbackEvent: z.looseObject({}).nullish(),
  bodyBatteryActivityEvent: z
    .array(
      z.looseObject({
        eventType: str,
        eventStartTimeGmt: str,
        timezoneOffset: num,
        durationInMilliseconds: num,
        bodyBatteryImpact: num,
        feedbackType: str,
        shortFeedback: str,
      }),
    )
    .nullish(),
});
export type BodyBatteryDay = z.infer<typeof BodyBatteryDay>;
export const BodyBatteryReport = z.array(BodyBatteryDay);

/** `/wellnessactivity-service/activity/summary/range/{from}/{to}` (health snapshots and similar). */
export const WellnessActivitySummary = z.looseObject({
  activityId: num,
  activityType: str,
  calendarDate: CalendarDate.nullish(),
  startTimeGMT: GmtTimestamp.nullish(),
  startTimeLocal: LocalTimestamp.nullish(),
  duration: num,
  summaryTypeDataList: z.array(z.looseObject({ summaryType: str, minValue: num, maxValue: num, avgValue: num })).nullish(),
});
export const WellnessActivitySummaries = listOf(WellnessActivitySummary, ["summaries", "activities", "items"]);
