import { z } from "zod";
import { CalendarDate, GmtTimestamp, QualifiedScore, ValueAtGmt, bool, listOf, num, str } from "./common.ts";

/** `activityLevel` in `sleepLevels`: 0 deep, 1 light, 2 REM, 3 awake. */
export const SLEEP_STAGE = { 0: "deep", 1: "light", 2: "rem", 3: "awake" } as const;

export const SleepScores = z.looseObject({
  overall: QualifiedScore.nullish(),
  totalDuration: QualifiedScore.nullish(),
  stress: QualifiedScore.nullish(),
  awakeCount: QualifiedScore.nullish(),
  remPercentage: QualifiedScore.nullish(),
  lightPercentage: QualifiedScore.nullish(),
  deepPercentage: QualifiedScore.nullish(),
  restlessness: QualifiedScore.nullish(),
});

export const SleepNeed = z.looseObject({
  calendarDate: CalendarDate.nullish(),
  baseline: num,
  actual: num,
  feedback: str,
  sleepHistoryAdjustment: str,
  hrvAdjustment: str,
  napAdjustment: str,
});

export const DailySleepDto = z.looseObject({
  id: num,
  userProfilePK: num,
  calendarDate: CalendarDate.nullish(),
  sleepTimeSeconds: num,
  napTimeSeconds: num,
  sleepWindowConfirmed: bool,
  sleepWindowConfirmationType: str,
  sleepStartTimestampGMT: GmtTimestamp.nullish(),
  sleepEndTimestampGMT: GmtTimestamp.nullish(),
  sleepStartTimestampLocal: GmtTimestamp.nullish(),
  sleepEndTimestampLocal: GmtTimestamp.nullish(),
  unmeasurableSleepSeconds: num,
  deepSleepSeconds: num,
  lightSleepSeconds: num,
  remSleepSeconds: num,
  awakeSleepSeconds: num,
  deviceRemCapable: bool,
  sleepFromDevice: bool,
  averageSpO2Value: num,
  lowestSpO2Value: num,
  highestSpO2Value: num,
  averageSpO2HRSleep: num,
  averageRespirationValue: num,
  lowestRespirationValue: num,
  highestRespirationValue: num,
  awakeCount: num,
  avgSleepStress: num,
  avgHeartRate: num,
  sleepScoreFeedback: str,
  sleepScoreInsight: str,
  sleepScorePersonalizedInsight: str,
  sleepScores: SleepScores.nullish(),
  sleepNeed: SleepNeed.nullish(),
  nextSleepNeed: SleepNeed.nullish(),
});
export type DailySleepDto = z.infer<typeof DailySleepDto>;

const SleepInterval = z.looseObject({ startGMT: GmtTimestamp, endGMT: GmtTimestamp, activityLevel: z.number() });

/** `/sleep-service/sleep/dailySleep?date=` */
export const DailySleep = z.looseObject({
  dailySleepDTO: DailySleepDto.nullish(),
  sleepLevels: z.array(SleepInterval).nullish(),
  sleepMovement: z.array(SleepInterval).nullish(),
  remSleepData: bool,
  sleepRestlessMoments: z.array(ValueAtGmt).nullish(),
  restlessMomentsCount: num,
  sleepHeartRate: z.array(ValueAtGmt).nullish(),
  sleepStress: z.array(ValueAtGmt).nullish(),
  sleepBodyBattery: z.array(ValueAtGmt).nullish(),
  hrvData: z.array(ValueAtGmt).nullish(),
  wellnessEpochRespirationDataDTOList: z
    .array(z.looseObject({ startTimeGMT: GmtTimestamp, respirationValue: num }))
    .nullish(),
  wellnessEpochSPO2DataDTOList: z
    .array(
      z.looseObject({
        epochTimestamp: GmtTimestamp,
        calendarDate: str,
        epochDuration: num,
        spo2Reading: num,
        readingConfidence: num,
      }),
    )
    .nullish(),
  wellnessSpO2SleepSummaryDTO: z.looseObject({}).nullish(),
  avgOvernightHrv: num,
  hrvStatus: str,
  bodyBatteryChange: num,
  restingHeartRate: num,
});
export type DailySleep = z.infer<typeof DailySleep>;

/** `/sleep-service/sleep/dailySleepSummariesByDate?startDate&endDate` */
export const DailySleepSummaries = listOf(DailySleepDto, ["dailySleepDTOList", "summaries", "items"]);

