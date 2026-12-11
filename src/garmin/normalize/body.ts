import type { ResponseOf } from "../endpoints.ts";
import { toIsoWithOffset } from "../../lib/dates.ts";
import { userText } from "../../lib/untrusted.ts";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const r1 = (v: number | null, d = 2) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

/**
 * Garmin sends body mass in grams (the spec text says kilograms; the live API and goal DTOs use grams).
 * Values below 1000 are treated as already in kilograms, which no plausible gram value is.
 */
export function gramsToKg(v: unknown, digits = 2): number | null {
  const x = n(v);
  if (x === null) return null;
  return r1(x >= 1000 ? x / 1000 : x, digits);
}

type DateWeight = ResponseOf<"weight.all">[number];

export function weightEntry(w: DateWeight, tz: string) {
  const ts = n(w.timestampGMT) ?? n(w.date);
  return {
    date: w.calendarDate ?? (ts !== null ? (toIsoWithOffset(ts, tz)?.slice(0, 10) ?? null) : null),
    timestamp: toIsoWithOffset(ts, tz),
    weight_kg: gramsToKg(w.weight),
    bmi: r1(n(w.bmi), 1),
    body_fat_pct: r1(n(w.bodyFat), 1),
    body_water_pct: r1(n(w.bodyWater), 1),
    bone_mass_kg: gramsToKg(w.boneMass),
    muscle_mass_kg: gramsToKg(w.muscleMass),
    visceral_fat: n(w.visceralFat),
    metabolic_age: n(w.metabolicAge),
    source: w.sourceType ?? null,
    id: n(w.samplePk),
  };
}
export type WeightEntry = ReturnType<typeof weightEntry>;

export function weightSummary(entries: WeightEntry[]) {
  const withW = entries.filter((e) => e.weight_kg !== null);
  if (!withW.length) return null;
  const first = withW[0]!;
  const latest = withW[withW.length - 1]!;
  let min = first;
  let max = first;
  for (const e of withW) {
    if (e.weight_kg! < min.weight_kg!) min = e;
    if (e.weight_kg! > max.weight_kg!) max = e;
  }
  const avg = withW.reduce((a, e) => a + e.weight_kg!, 0) / withW.length;
  return {
    latest: { date: latest.date, timestamp: latest.timestamp, weight_kg: latest.weight_kg, body_fat_pct: latest.body_fat_pct, bmi: latest.bmi },
    min: { date: min.date, weight_kg: min.weight_kg },
    max: { date: max.date, weight_kg: max.weight_kg },
    avg_weight_kg: r1(avg),
    change_kg: r1(latest.weight_kg! - first.weight_kg!),
    first: { date: first.date, weight_kg: first.weight_kg },
    entries: withW.length,
  };
}

export function weightDays(range: ResponseOf<"weight.range"> | null | undefined) {
  return (range?.dailyWeightSummaries ?? []).map((d) => ({
    date: d.summaryDate ?? null,
    entries: n(d.numOfWeightEntries),
    min_kg: gramsToKg(d.minWeight),
    max_kg: gramsToKg(d.maxWeight),
    latest_kg: gramsToKg(d.latestWeight?.weight),
  }));
}

export function weightGoal(g: ResponseOf<"weight.goal"> | null | undefined) {
  const goals = [...(g?.userGoals ?? [])].sort((a, b) => String(a.startDate ?? "").localeCompare(String(b.startDate ?? "")));
  const goal = goals.at(-1);
  const ranges = [...(g?.userGoalRanges ?? [])].sort((a, b) => String(a.startDate ?? "").localeCompare(String(b.startDate ?? "")));
  const range = ranges.at(-1);
  if (!goal && !range) return null;
  return {
    goal_weight_kg: gramsToKg(goal?.goalValue),
    start_date: goal?.startDate ?? range?.startDate ?? null,
    end_date: goal?.endDate ?? range?.endDate ?? null,
    category: goal?.userGoalCategory ?? range?.userGoalCategory ?? null,
    range_low_kg: gramsToKg(range?.lowWeightGoalInGrams),
    range_high_kg: gramsToKg(range?.highWeightGoalInGrams),
  };
}

// ---------- nutrition ----------

type FoodLog = ResponseOf<"nutrition.foodLog">;
type Content = {
  calories?: number | null;
  protein?: number | null;
  carbs?: number | null;
  fat?: number | null;
  [k: string]: unknown;
};

export function macros(c: Content | null | undefined) {
  return {
    kcal: r1(n(c?.calories), 0),
    protein_g: r1(n(c?.protein), 1),
    carbs_g: r1(n(c?.carbs), 1),
    fat_g: r1(n(c?.fat), 1),
  };
}

/** Micronutrients per item, unit in the key (Garmin's nutritionContent units). */
const MICROS: Array<[string, string]> = [
  ["fiber", "fiber_g"],
  ["sugar", "sugar_g"],
  ["addedSugars", "added_sugars_g"],
  ["saturatedFat", "saturated_fat_g"],
  ["monounsaturatedFat", "monounsaturated_fat_g"],
  ["polyunsaturatedFat", "polyunsaturated_fat_g"],
  ["transFat", "trans_fat_g"],
  ["cholesterol", "cholesterol_mg"],
  ["sodium", "sodium_mg"],
  ["potassium", "potassium_mg"],
  ["calcium", "calcium_mg"],
  ["iron", "iron_mg"],
  ["vitaminA", "vitamin_a_mcg"],
  ["vitaminC", "vitamin_c_mg"],
  ["vitaminD", "vitamin_d_mcg"],
];

function scale(c: Content | null | undefined, factor: number): Content {
  const out: Content = {};
  for (const [k, v] of Object.entries(c ?? {})) if (typeof v === "number") out[k] = v * factor;
  return out;
}

export function goals(g: FoodLog["dailyNutritionGoals"]) {
  if (!g) return null;
  return {
    kcal: n(g.calories),
    protein_g: n(g.protein),
    carbs_g: n(g.carbs),
    fat_g: n(g.fat),
    adjusted_kcal: n(g.adjustedCalories),
    adjusted_protein_g: n(g.adjustedProtein),
    adjusted_carbs_g: n(g.adjustedCarbs),
    adjusted_fat_g: n(g.adjustedFat),
  };
}

/**
 * Garmin documents `nutritionContent` as one serving and `servingQty` as a multiplier. Per meal we check
 * which reading (multiplied or as-is) matches the meal's own calorie total, defaulting to multiplied.
 */
function servingsMultiply(foods: NonNullable<NonNullable<FoodLog["mealDetails"]>[number]["loggedFoods"]>, mealKcal: number | null): boolean {
  if (mealKcal === null) return true;
  let asIs = 0;
  let mult = 0;
  for (const f of foods) {
    const c = n(f.nutritionContent?.calories) ?? 0;
    asIs += c;
    mult += c * (n(f.servingQty) ?? 1);
  }
  return Math.abs(mult - mealKcal) <= Math.abs(asIs - mealKcal);
}

export function nutritionDay(log: FoodLog, detailed: boolean) {
  const meals = (log.mealDetails ?? []).map((m) => {
    const foods = m.loggedFoods ?? [];
    const multiply = servingsMultiply(foods, n(m.mealNutritionContent?.calories));
    return {
      meal_id: n(m.meal?.mealId),
      name: userText(m.meal?.mealName ?? m.meal?.defaultMealName ?? null),
      totals: macros(m.mealNutritionContent),
      foods: foods.map((f) => {
        const qty = n(f.servingQty) ?? 1;
        const c = multiply ? scale(f.nutritionContent, qty) : (f.nutritionContent ?? {});
        const item: Record<string, unknown> = {
          name: userText(f.foodMetaData?.foodName ?? null),
          brand: userText(f.foodMetaData?.brandName ?? null),
          servings: qty,
          serving_unit: f.nutritionContent?.servingUnit ?? null,
          logged_at: f.mealDateTimeWithOffset ?? null,
          ...macros(c),
        };
        if (detailed) for (const [k, key] of MICROS) item[key] = typeof c[k] === "number" ? r1(c[k] as number, 1) : null;
        return item;
      }),
    };
  });
  const daily = log.dailyNutritionContent;
  const summed = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  for (const m of meals) {
    summed.calories += m.totals.kcal ?? 0;
    summed.protein += m.totals.protein_g ?? 0;
    summed.carbs += m.totals.carbs_g ?? 0;
    summed.fat += m.totals.fat_g ?? 0;
  }
  return {
    totals: daily ? macros(daily) : meals.length ? macros(summed) : null,
    goals: goals(log.dailyNutritionGoals),
    meals,
  };
}
