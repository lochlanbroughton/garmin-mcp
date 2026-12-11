import { z } from "zod";
import { CalendarDate, GmtTimestamp, listOf, num, str } from "./common.ts";

/** Weights and masses are in grams; convert at the edge (`weight_kg`). */
export const WeightEntry = z.looseObject({
  samplePk: num,
  date: GmtTimestamp.nullish(),
  calendarDate: CalendarDate.nullish(),
  weight: num, // g
  bmi: num,
  bodyFat: num, // %
  bodyWater: num, // %
  boneMass: num, // g
  muscleMass: num, // g
  physiqueRating: num,
  visceralFat: num,
  metabolicAge: num,
  sourceType: str,
  timestampGMT: GmtTimestamp.nullish(),
  weightDelta: num,
});
export type WeightEntry = z.infer<typeof WeightEntry>;

export const DailyWeightSummary = z.looseObject({
  summaryDate: CalendarDate,
  numOfWeightEntries: num,
  minWeight: num,
  maxWeight: num,
  latestWeight: WeightEntry.nullish(),
  allWeightMetrics: z.array(WeightEntry).nullish(),
});

/** `/weight-service/weight/range/{from}/{to}?includeAll=true` */
export const WeightRange = z.looseObject({
  dailyWeightSummaries: z.array(DailyWeightSummary),
  totalAverage: z
    .looseObject({
      from: num,
      until: num,
      weight: num,
      bmi: num,
      bodyFat: num,
      bodyWater: num,
      boneMass: num,
      muscleMass: num,
      physiqueRating: num,
      visceralFat: num,
      metabolicAge: num,
    })
    .nullish(),
  previousDateWeight: WeightEntry.nullish(),
  nextDateWeight: WeightEntry.nullish(),
});
export type WeightRange = z.infer<typeof WeightRange>;

/** `/goal-service/goal/user/effective/weightgoal/{from}/{to}` */
export const WeightGoal = z.looseObject({
  userGoalPk: num,
  goalType: str,
  goalValue: num, // g
  startDate: str,
  endDate: str,
  createDate: str,
});
export type WeightGoal = z.infer<typeof WeightGoal>;
export const WeightGoals = listOf(WeightGoal, ["goals", "weightGoals", "items"]);
