import { z } from "zod";
import { CalendarDate, LocalTimestamp, TypeRef, bool, listOf, num, str } from "./common.ts";

/** `/activity-service/activity/activityTypes/simple` */
export const ActivityType = TypeRef;
export type ActivityType = z.infer<typeof ActivityType>;
export const ActivityTypes = z.array(ActivityType);

/** Units: distance m, duration s, speed m/s, elevation m, calories kcal. */
export const ActivitySummary = z.looseObject({
  activityId: z.number(),
  activityName: str,
  description: str,
  startTimeLocal: LocalTimestamp.nullish(),
  startTimeGMT: z.string().nullish(),
  beginTimestamp: num,
  activityType: TypeRef.nullish(),
  eventType: TypeRef.nullish(),
  sportTypeId: num,
  distance: num,
  duration: num,
  elapsedDuration: num,
  movingDuration: num,
  elevationGain: num,
  elevationLoss: num,
  minElevation: num,
  maxElevation: num,
  averageSpeed: num,
  maxSpeed: num,
  startLatitude: num,
  startLongitude: num,
  endLatitude: num,
  endLongitude: num,
  hasPolyline: bool,
  locationName: str,
  ownerId: num,
  deviceId: num,
  manufacturer: str,
  calories: num,
  bmrCalories: num,
  averageHR: num,
  maxHR: num,
  averageRunningCadenceInStepsPerMinute: num,
  maxRunningCadenceInStepsPerMinute: num,
  averageBikingCadenceInRevPerMinute: num,
  steps: num,
  avgStrideLength: num,
  avgVerticalOscillation: num,
  avgGroundContactTime: num,
  avgPower: num,
  maxPower: num,
  normPower: num,
  aerobicTrainingEffect: num,
  anaerobicTrainingEffect: num,
  trainingEffectLabel: str,
  activityTrainingLoad: num,
  vO2MaxValue: num,
  minTemperature: num,
  maxTemperature: num,
  lapCount: num,
  hrTimeInZone_1: num,
  hrTimeInZone_2: num,
  hrTimeInZone_3: num,
  hrTimeInZone_4: num,
  hrTimeInZone_5: num,
  powerTimeInZone_1: num,
  powerTimeInZone_2: num,
  powerTimeInZone_3: num,
  powerTimeInZone_4: num,
  powerTimeInZone_5: num,
  moderateIntensityMinutes: num,
  vigorousIntensityMinutes: num,
  favorite: bool,
  pr: bool,
  manualActivity: bool,
});
export type ActivitySummary = z.infer<typeof ActivitySummary>;

/** `/activitylist-service/activities/search/activities` */
export const ActivitySearchResult = listOf(ActivitySummary, ["activityList", "activities", "items"]);

export const ActivitySearchParams = z.object({
  start: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(1000).default(20),
  startDate: CalendarDate.optional(),
  endDate: CalendarDate.optional(),
  activityType: z.string().optional(),
  activitySubType: z.string().optional(),
});
export type ActivitySearchParams = z.input<typeof ActivitySearchParams>;

const ActivityDetailSummary = z.looseObject({
  startTimeLocal: LocalTimestamp.nullish(),
  startTimeGMT: z.string().nullish(),
  startLatitude: num,
  startLongitude: num,
  distance: num,
  duration: num,
  movingDuration: num,
  elapsedDuration: num,
  elevationGain: num,
  elevationLoss: num,
  maxElevation: num,
  minElevation: num,
  averageSpeed: num,
  averageMovingSpeed: num,
  maxSpeed: num,
  calories: num,
  bmrCalories: num,
  averageHR: num,
  maxHR: num,
  minHR: num,
  averageRunCadence: num,
  maxRunCadence: num,
  averageBikeCadence: num,
  averagePower: num,
  maxPower: num,
  normalizedPower: num,
  trainingEffect: num,
  anaerobicTrainingEffect: num,
  trainingEffectLabel: str,
  activityTrainingLoad: num,
  steps: num,
  strideLength: num,
  groundContactTime: num,
  verticalOscillation: num,
  averageTemperature: num,
  maxTemperature: num,
  minTemperature: num,
  recoveryHeartRate: num,
  moderateIntensityMinutes: num,
  vigorousIntensityMinutes: num,
});

/** `/activity-service/activity/{id}` */
export const ActivityDetail = z.looseObject({
  activityId: z.number(),
  activityUUID: str,
  activityName: str,
  description: str,
  userProfileId: num,
  isMultiSportParent: bool,
  locationName: str,
  activityTypeDTO: TypeRef.nullish(),
  eventTypeDTO: TypeRef.nullish(),
  timeZoneUnitDTO: z.looseObject({ unitId: num, unitKey: str, factor: num, timeZone: str }).nullish(),
  metadataDTO: z
    .looseObject({
      hasPolyline: bool,
      hasHrTimeInZones: bool,
      hasPowerTimeInZones: bool,
      hasSplits: bool,
      lapCount: num,
      manualActivity: bool,
      favorite: bool,
      personalRecord: bool,
      deviceMetaDataDTO: z.looseObject({ deviceId: z.union([z.string(), z.number()]).nullish(), deviceTypePk: num }).nullish(),
    })
    .nullish(),
  summaryDTO: ActivityDetailSummary.nullish(),
  splitSummaries: z
    .array(z.looseObject({ splitType: str, noOfSplits: num, distance: num, duration: num, averageSpeed: num, averageHR: num }))
    .nullish(),
});
export type ActivityDetail = z.infer<typeof ActivityDetail>;

/** `/activity-service/activity/{id}/workouts` (structured workout the activity followed, if any). */
export const ActivityWorkout = z.looseObject({
  workoutId: num,
  workoutName: str,
  description: str,
  sportType: z.looseObject({ sportTypeId: num, sportTypeKey: str }).nullish(),
  estimatedDurationInSecs: num,
  estimatedDistanceInMeters: num,
  workoutSegments: z.array(z.looseObject({})).nullish(),
});
export type ActivityWorkout = z.infer<typeof ActivityWorkout>;
export const ActivityWorkouts = listOf(ActivityWorkout, ["workouts", "items"]);
