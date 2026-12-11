import type { ResponseOf } from "../endpoints.ts";

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export interface Vo2Row {
  date: string;
  sport: string;
  sub_sport: string | null;
  vo2max: number | null;
  vo2max_precise: number | null;
}

/** Flattens MaxMetDTO entries ({generic, cycling, rowing}) into one row per date and sport. */
export function vo2Rows(data: ResponseOf<"vo2max.daily"> | null | undefined): Vo2Row[] {
  const rows: Vo2Row[] = [];
  for (const m of data ?? []) {
    for (const [slot, v] of Object.entries(m ?? {})) {
      if (!v || typeof v !== "object") continue;
      const dto = v as { calendarDate?: string | null; vo2MaxValue?: number | null; vo2MaxPreciseValue?: number | null; sport?: string | null; subSport?: string | null };
      if (!dto.calendarDate) continue;
      if (n(dto.vo2MaxValue) === null && n(dto.vo2MaxPreciseValue) === null) continue;
      rows.push({
        date: dto.calendarDate,
        sport: dto.sport ?? slot.toUpperCase(),
        sub_sport: dto.subSport ?? null,
        vo2max: n(dto.vo2MaxValue),
        vo2max_precise: n(dto.vo2MaxPreciseValue),
      });
    }
  }
  const seen = new Set<string>();
  return rows
    .filter((r) => {
      const k = `${r.date}|${r.sport}|${r.sub_sport}`;
      return seen.has(k) ? false : (seen.add(k), true);
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.sport.localeCompare(b.sport));
}

/** Latest value and change (latest minus first) per sport. */
export function vo2Summary(rows: Vo2Row[]) {
  const by = new Map<string, Vo2Row[]>();
  for (const r of rows) by.set(r.sport, [...(by.get(r.sport) ?? []), r]);
  return [...by.entries()].map(([sport, rs]) => {
    const first = rs[0]!;
    const last = rs[rs.length - 1]!;
    const fv = first.vo2max_precise ?? first.vo2max;
    const lv = last.vo2max_precise ?? last.vo2max;
    return {
      sport,
      latest_date: last.date,
      latest: last.vo2max,
      latest_precise: last.vo2max_precise,
      change: fv !== null && lv !== null ? Math.round((lv - fv) * 10) / 10 : null,
      readings: rs.length,
    };
  });
}

export function fitnessAge(d: ResponseOf<"fitnessAge.daily"> | null | undefined) {
  const comps = Object.entries(d?.components ?? {}).map(([key, c]) => ({
    key,
    value: n(c?.value),
    target_value: n(c?.targetValue),
    improvement_value: n(c?.improvementValue),
    potential_age: n(c?.potentialAge),
    priority: n(c?.priority),
    stale: c?.stale ?? null,
    last_measurement_date: c?.lastMeasurementDate ?? null,
  }));
  comps.sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99) || a.key.localeCompare(b.key));
  return {
    fitness_age: n(d?.fitnessAge),
    chronological_age: n(d?.chronologicalAge),
    achievable_fitness_age: n(d?.achievableFitnessAge),
    previous_fitness_age: n(d?.previousFitnessAge),
    last_updated: d?.lastUpdated ?? null,
    invalid_reason: d?.invalidReason ?? null,
    components: comps,
  };
}

export function hrZones(list: ResponseOf<"zones.heartRate"> | null | undefined) {
  return (list ?? []).map((z) => {
    const floors = [z.zone1Floor, z.zone2Floor, z.zone3Floor, z.zone4Floor, z.zone5Floor].map(n);
    const max = n(z.maxHeartRateUsed);
    return {
      sport: z.sport ?? "DEFAULT",
      method: z.trainingMethod ?? null,
      max_hr_bpm: max,
      resting_hr_bpm: n(z.restingHeartRateUsed),
      lthr_bpm: n(z.lactateThresholdHeartRateUsed),
      resting_hr_auto_update: z.restingHrAutoUpdateUsed ?? null,
      zones: floors.map((floor, i) => {
        const next = floors[i + 1];
        return {
          zone: i + 1,
          floor_bpm: floor,
          ceiling_bpm: i < 4 ? (next !== null && next !== undefined ? next - 1 : null) : max,
        };
      }),
    };
  });
}
