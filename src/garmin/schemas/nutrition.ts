import { z } from "zod";
import { CalendarDate, num, str } from "./common.ts";

/**
 * Nutrition and women's health shapes are the least documented. Known fields are typed;
 * everything else passes through. Tighten after recording fixtures with a real key.
 */
const Macros = z.looseObject({
  calories: num,
  protein: num,
  carbs: num,
  fat: num,
  fiber: num,
  sugar: num,
  sodium: num,
});

export const LoggedFood = z.looseObject({
  logId: z.union([z.string(), z.number()]).nullish(),
  foodId: z.union([z.string(), z.number()]).nullish(),
  foodName: str,
  brandName: str,
  mealName: str,
  servingQty: num,
  servingUnit: str,
  nutritionContent: Macros.nullish(),
});

/** `/nutrition-service/food/logs/{date}` */
export const DailyFoodLog = z.looseObject({
  calendarDate: CalendarDate.nullish(),
  dailyNutritionGoals: Macros.nullish(),
  dailyNutritionContent: Macros.nullish(),
  mealDetails: z
    .array(z.looseObject({ mealName: str, mealId: num, loggedFoods: z.array(LoggedFood).nullish(), nutritionContent: Macros.nullish() }))
    .nullish(),
  loggedFoods: z.array(LoggedFood).nullish(),
});
export type DailyFoodLog = z.infer<typeof DailyFoodLog>;

/** `/periodichealth-service/menstrualcycle/summary/{date}` */
export const MenstrualCycleSummary = z.looseObject({
  startDate: str,
  endDate: str,
  cycleNumber: num,
  cycleType: str,
  averageCycleLength: num,
  averagePeriodLength: num,
  predictedCycleLength: num,
  currentPhase: z.union([z.string(), z.number()]).nullish(),
  dayInCycle: num,
});
export type MenstrualCycleSummary = z.infer<typeof MenstrualCycleSummary>;

/** `/periodichealth-service/menstrualcycle/dayview/{date}?todayDate=` */
export const MenstrualCycleDayView = z.looseObject({
  calendarDate: CalendarDate.nullish(),
  daySummary: z
    .looseObject({
      dayInCycle: num,
      currentPhase: z.union([z.string(), z.number()]).nullish(),
      cycleLength: num,
      predictedCycleLength: num,
      daysUntilNextPhase: num,
      fertileWindowStart: num,
      lengthOfFertileWindow: num,
      pregnancyCycle: z.boolean().nullish(),
    })
    .nullish(),
  dailyLog: z.looseObject({ flow: str, symptoms: z.array(z.unknown()).nullish() }).nullish(),
});
export type MenstrualCycleDayView = z.infer<typeof MenstrualCycleDayView>;
