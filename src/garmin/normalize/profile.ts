import type { SimpleActivityTypeDTO, UserSettingsDTO } from "../schemas/generated.ts";
import { userText } from "../../lib/untrusted.ts";
import { compact } from "./daily.ts";

/** Curated profile settings: what matters when interpreting other tools' numbers. */
export function normalizeProfile(p: UserSettingsDTO) {
  return compact({
    display_name: p.displayName,
    locale: p.preferredLocale,
    measurement_system: p.measurementSystem,
    time_zone: p.timeZone,
    first_day_of_week: p.firstDayOfWeek?.dayName,
    time_format: p.timeFormat?.formatKey,
    date_format: p.dateFormat?.formatKey,
    number_format: p.numberFormat,
    hydration_unit: p.hydrationMeasurementUnit,
    glucose_unit: p.glucoseMeasurementUnit,
    wheelchair_mode: p.wheelchairModeEnabled,
    available_training_days: p.availableTrainingDays?.length ? p.availableTrainingDays : null,
    preferred_long_training_days: p.preferredLongTrainingDays?.length ? p.preferredLongTrainingDays : null,
    hydration_containers: p.hydrationContainers?.length
      ? p.hydrationContainers.map((c) => compact({ name: userText(c.name), volume: c.volume, unit: (c as { unit?: string | null }).unit }))
      : null,
  });
}

export function normalizeActivityTypes(list: SimpleActivityTypeDTO[], parent?: string) {
  const all = list
    .filter((t): t is SimpleActivityTypeDTO & { key: string } => typeof t.key === "string" && t.key.length > 0)
    .map((t) => ({ type_key: t.key, parent_type_key: t.parent ?? null }));
  return parent ? all.filter((t) => t.parent_type_key === parent || t.type_key === parent) : all;
}
