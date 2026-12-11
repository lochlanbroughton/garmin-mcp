import { z } from "zod";

/**
 * Garmin returns many fields as null or omits them, and adds fields without notice.
 * Every response object is loose (unknown keys pass through) and most fields are nullish.
 */
export const num = z.number().nullish();
export const str = z.string().nullish();
export const bool = z.boolean().nullish();

/** `YYYY-MM-DD` in the user's local calendar. */
export const CalendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");
export type CalendarDate = z.infer<typeof CalendarDate>;

/** Garmin local timestamps look like `2026-12-10T06:12:00.0` (no offset). */
export const LocalTimestamp = z.string();
/** Garmin GMT timestamps: either ISO-ish strings without offset or epoch millis. */
export const GmtTimestamp = z.union([z.string(), z.number()]);

/** `[epochMillis, value]` pairs used by heart rate, stress and similar series. */
export const TimeValuePair = z.tuple([z.number(), z.number().nullable()]);

/** `{ value, startGMT }` points used inside sleep payloads. */
export const ValueAtGmt = z.looseObject({ value: num, startGMT: GmtTimestamp.nullish() });

/** Shared `{ value, qualifierKey, optimalStart, optimalEnd }` score shape. */
export const QualifiedScore = z.looseObject({
  value: num,
  qualifierKey: str,
  optimalStart: num,
  optimalEnd: num,
  idealStartInSeconds: num,
  idealEndInSeconds: num,
});

export const TypeRef = z.looseObject({
  typeId: num,
  typeKey: str,
  parentTypeId: num,
  sortOrder: num,
  isHidden: bool,
  restricted: bool,
  trimmable: bool,
});

export const DateRangeParams = z.object({ startDate: CalendarDate, endDate: CalendarDate });
export type DateRangeParams = z.infer<typeof DateRangeParams>;
export const DateParams = z.object({ date: CalendarDate });
export type DateParams = z.infer<typeof DateParams>;
export const NoParams = z.object({});
export type NoParams = z.infer<typeof NoParams>;

/** Accept a bare array, or an object wrapping it under one of `keys`. Normalised to the array. */
export function listOf<T extends z.ZodType>(item: T, keys: string[]) {
  return z.union([z.array(item), z.looseObject({})]).transform((v, ctx): z.infer<T>[] => {
    if (Array.isArray(v)) return v as z.infer<T>[];
    for (const k of keys) {
      const inner = (v as Record<string, unknown>)[k];
      if (Array.isArray(inner)) {
        const parsed = z.array(item).safeParse(inner);
        if (parsed.success) return parsed.data as z.infer<T>[];
        for (const issue of parsed.error.issues) ctx.addIssue({ ...issue, path: [k, ...issue.path] } as never);
        return z.NEVER;
      }
    }
    ctx.addIssue({ code: "custom", message: `expected an array or an object with one of: ${keys.join(", ")}` });
    return z.NEVER;
  });
}
