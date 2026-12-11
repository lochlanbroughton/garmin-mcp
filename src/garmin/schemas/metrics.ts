import { z } from "zod";
import { CalendarDate, GmtTimestamp, LocalTimestamp, bool, listOf, num, str } from "./common.ts";

export const HrvStatus = z.enum(["BALANCED", "UNBALANCED", "LOW", "POOR", "NONE"]).or(z.string());

export const HrvSummary = z.looseObject({
  calendarDate: CalendarDate,
  weeklyAvg: num,
  lastNightAvg: num,
  lastNight5MinHigh: num,
  baseline: z
    .looseObject({ lowUpper: num, balancedLow: num, balancedUpper: num, markerValue: num })
    .nullish(),
  status: HrvStatus.nullish(),
  feedbackPhrase: str,
  createTimeStamp: str,
});
export type HrvSummary = z.infer<typeof HrvSummary>;

/** `/hrv-service/hrv/{date}` */
export const DailyHrv = z.looseObject({
  userProfilePk: num,
  hrvSummary: HrvSummary.nullish(),
  hrvReadings: z
    .array(z.looseObject({ hrvValue: num, readingTimeGMT: GmtTimestamp, readingTimeLocal: LocalTimestamp.nullish() }))
    .nullish(),
  startTimestampGMT: GmtTimestamp.nullish(),
  endTimestampGMT: GmtTimestamp.nullish(),
  startTimestampLocal: LocalTimestamp.nullish(),
  endTimestampLocal: LocalTimestamp.nullish(),
  sleepStartTimestampGMT: GmtTimestamp.nullish(),
  sleepEndTimestampGMT: GmtTimestamp.nullish(),
});
export type DailyHrv = z.infer<typeof DailyHrv>;

/** `/hrv-service/hrv/daily/{from}/{to}` */
export const HrvRange = z.looseObject({ userProfilePk: num, hrvSummaries: z.array(HrvSummary) });
export type HrvRange = z.infer<typeof HrvRange>;

/** One sport entry from `/biometric-service/heartRateZones/v2`. */
export const HeartRateZoneSet = z.looseObject({
  sport: str, // "DEFAULT" | "RUNNING" | "CYCLING" | ...
  trainingMethod: str, // "HR_MAX" | "HR_RESERVE" | "LACTATE_THRESHOLD"
  zone1Floor: num,
  zone2Floor: num,
  zone3Floor: num,
  zone4Floor: num,
  zone5Floor: num,
  maxHeartRateUsed: num,
  restingHeartRateUsed: num,
  lactateThresholdHeartRateUsed: num,
  restingHrAutoUpdateUsed: bool,
  changeState: str,
});
export type HeartRateZoneSet = z.infer<typeof HeartRateZoneSet>;
export const HeartRateZones = listOf(HeartRateZoneSet, ["zones", "heartRateZones", "sportZones"]);

const FitnessAgeComponent = z.looseObject({
  value: num,
  targetValue: num,
  improvementValue: num,
  priority: num,
  stale: bool,
});

/** `/fitnessage-service/fitnessage/v2/{date}` */
export const FitnessAge = z.looseObject({
  chronologicalAge: num,
  fitnessAge: num,
  achievableFitnessAge: num,
  previousFitnessAge: num,
  components: z
    .looseObject({
      vigorousDaysAvg: FitnessAgeComponent.nullish(),
      vigorousMinutesAvg: FitnessAgeComponent.nullish(),
      rhr: FitnessAgeComponent.nullish(),
      bmi: FitnessAgeComponent.nullish(),
      bodyFat: FitnessAgeComponent.nullish(),
    })
    .nullish(),
  lastUpdated: str,
});
export type FitnessAge = z.infer<typeof FitnessAge>;

const MaxMetEntry = z.looseObject({
  calendarDate: CalendarDate.nullish(),
  vo2MaxPreciseValue: num,
  vo2MaxValue: num,
  fitnessAge: num,
  fitnessAgeDescription: str,
  maxMetCategory: num,
});

/** One day from `/metrics-service/metrics/maxmet/daily/{from}/{to}`. */
export const MaxMetDay = z.looseObject({
  userId: num,
  generic: MaxMetEntry.nullish(),
  cycling: MaxMetEntry.nullish(),
  heatAltitudeAcclimation: z
    .looseObject({
      calendarDate: CalendarDate.nullish(),
      heatAcclimationPercentage: num,
      altitudeAcclimation: num,
      currentAltitude: num,
      heatTrend: str,
      altitudeTrend: str,
    })
    .nullish(),
});
export type MaxMetDay = z.infer<typeof MaxMetDay>;
export const MaxMetDaily = z.array(MaxMetDay);
