/**
 * Generates src/garmin/schemas/generated.ts from Garmin's published OpenAPI spec.
 *
 *   npm run gen:schemas
 *
 * Source: spec/garmin-personal-api.openapi.json, extracted from
 * https://developer.garmin.com/gc-developer-program/personal/swagger-docs/ (embedded in the page bundle).
 *
 * The spec is close to what the live API returns but not exact. `patches` below corrects it; every
 * patch was confirmed against real responses with `npm run validate -- --record`.
 *
 * Generation rules:
 * - Every object is loose (Garmin adds fields without notice) and every property is `.nullish()`
 *   (Garmin returns null or omits fields freely, including ones the spec marks required).
 * - Enums are open: known values give autocomplete, unknown strings still parse.
 * - `pattern` is ignored (the spec often puts an example there, not a regex); `format` and units stay in descriptions.
 */
import { readFileSync, writeFileSync } from "node:fs";

type Schema = {
  $ref?: string;
  type?: string;
  format?: string;
  description?: string;
  enum?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: Schema | boolean;
  items?: Schema;
  allOf?: Schema[];
  example?: unknown;
  [k: string]: unknown;
};
type Param = { name: string; in: "path" | "query"; required?: boolean; description?: string; schema: Schema };
type Operation = {
  summary?: string;
  description?: string;
  parameters?: Param[];
  responses: Record<string, { content?: Record<string, { schema?: Schema }> }>;
};
type Spec = { paths: Record<string, { get: Operation }>; components: { schemas: Record<string, Schema> } };

const SPEC = "spec/garmin-personal-api.openapi.json";
const OUT = "src/garmin/schemas/generated.ts";

const spec = JSON.parse(readFileSync(SPEC, "utf8")) as Spec;
const S = spec.components.schemas;

const prop = (name: string, key: string): Schema => {
  const p = S[name]?.properties?.[key];
  if (!p) throw new Error(`patch target ${name}.${key} not in spec`);
  return p;
};
const addProp = (name: string, key: string, schema: Schema) => {
  const s = S[name];
  if (!s?.properties) throw new Error(`patch target ${name} not in spec`);
  if (s.properties[key]) throw new Error(`${name}.${key} already in spec; drop this patch`);
  s.properties[key] = schema;
};
/** Row cell inside `[[...], ...]` series; the spec types cells as `object`. */
const CELL: Schema = { "x-cell": true };

const patches: { why: string; apply: () => void }[] = [
  {
    why: "ConnectDate, ConnectTimestamp and LocalTime are serialised as strings, not objects",
    apply: () => {
      S.ConnectDate = { type: "string", description: "Calendar date, YYYY-MM-DD." };
      S.ConnectTimestamp = { type: "string", description: "ISO 8601 timestamp without offset, e.g. 2026-12-10T06:12:00.0." };
      S.LocalTime = { type: "string", description: "Time of day, HH:mm[:ss]." };
    },
  },
  {
    why: "series rows (`[[epochMs, value, ...]]`) hold numbers, strings or null, not objects",
    apply: () => {
      for (const [n, k] of [
        ["DailyHeartRateDTO", "heartRateValues"],
        ["DailySpO2AndAcclimationDTO", "spO2HourlyAverages"],
        ["DailySpO2AndAcclimationDTO", "spO2SingleValues"],
        ["DailySpO2AndAcclimationDTO", "monitoringEnvironmentValues"],
        ["BodyBatteryDailyReportDTO", "bodyBatteryValuesArray"],
      ] as const) {
        const p = prop(n, k);
        if (p.items?.items?.type !== "object") throw new Error(`${n}.${k} no longer typed as object rows`);
        p.items.items = CELL;
      }
    },
  },
  {
    why: "sleep window timestamps are epoch milliseconds (the descriptions say so), not date-time strings",
    apply: () => {
      for (const k of ["sleepStartTimestampGMT", "sleepEndTimestampGMT", "sleepStartTimestampLocal", "sleepEndTimestampLocal"]) {
        const p = prop("DailySleepDTO", k);
        p.type = "integer";
        p.format = "int64";
      }
      for (const k of ["autoSleepStartTimestampGMT", "autoSleepEndTimestampGMT"]) {
        const p = S.DailySleepDTO?.properties?.[k];
        if (p?.format === "date-time") {
          p.type = "integer";
          p.format = "int64";
        }
      }
    },
  },
  {
    why: "fields the live API returns that the spec omits",
    apply: () => {
      addProp("DailySleepDTO", "retro", { type: "boolean", description: "Sleep was entered or edited after the fact." });
      addProp("HydrationV2DTO", "consumedInMl", { type: "number", description: "Fluid consumed, in millilitres." });
      addProp("VO2MaxDTO", "sport", { type: "string", description: "Sport this VO2 max applies to, e.g. RUNNING." });
      addProp("VO2MaxDTO", "subSport", { type: "string", description: "Sub-sport, e.g. GENERIC." });
      addProp("GradeValueDTO", "sortOrder", { type: "integer" });
      addProp("UserInfoDto", "userPro", { type: "boolean" });
      addProp("DateWeightDTO", "samplePk", { type: "integer", description: "Id of this weight entry." });
      addProp("DateWeightDTO", "sourceType", { type: "string", description: "Where the entry came from, e.g. MANUAL or INDEX_SCALE." });
      addProp("BodyBatteryActivityEventDTO", "activityId", { type: "integer", description: "Activity that caused this event, if any." });
      addProp("BodyBatteryActivityEventDTO", "activityName", { type: "string" });
      addProp("BodyBatteryActivityEventDTO", "activityType", { type: "string", description: "Activity type key, e.g. running." });
      addProp("BodyBatteryActivityEventDTO", "deviceId", { type: "integer" });
      addProp("BodyBatteryActivityEventDTO", "eventUpdateTimeGmt", { type: "string", description: "When Garmin last updated this event, GMT, without offset." });
    },
  },
];

/** Corrections to whole responses, keyed by path. */
const responsePatches: Record<string, { why: string; apply: (s: Schema) => Schema }> = {
  "/fitnessage-service/fitnessage/v2/{calendarDate}": {
    why: "returns a single object, not an array",
    apply: (s) => s.items!,
  },
};
/** Responses that come back empty (204 or a JSON `null`) when there is no data for the user or date. */
const nullableResponses = new Set([
  "/hrv-service/hrv/{calendarDate}",
  "/hrv-service/hrv/daily/{fromDate}/{toDate}",
  "/periodichealth-service/menstrualcycle/summary/{calendarDate}",
  "/periodichealth-service/menstrualcycle/dayview/{calendarDate}",
]);
/**
 * Query params the spec marks optional but that we always send, because the endpoint is meaningless
 * without them (Garmin otherwise falls back to "today" or errors).
 */
const requiredQuery = (path: string, name: string) =>
  !path.startsWith("/activitylist-service/") && ["date", "calendarDate", "startDate", "endDate"].includes(name);

for (const p of patches) p.apply();

// ---------- emit ----------

const refName = (ref: string) => ref.split("/").pop()!;
const deps = (s: unknown, out = new Set<string>()): Set<string> => {
  if (Array.isArray(s)) s.forEach((x) => deps(x, out));
  else if (s && typeof s === "object") {
    for (const [k, v] of Object.entries(s)) {
      if (k === "$ref" && typeof v === "string") out.add(refName(v));
      else deps(v, out);
    }
  }
  return out;
};

const order: string[] = [];
const state = new Map<string, "visiting" | "done">();
const visit = (n: string, path: string[]) => {
  if (state.get(n) === "done") return;
  if (state.get(n) === "visiting") throw new Error(`cycle: ${[...path, n].join(" -> ")}`);
  if (!S[n]) throw new Error(`missing schema ${n}`);
  state.set(n, "visiting");
  for (const d of deps(S[n])) visit(d, [...path, n]);
  state.set(n, "done");
  order.push(n);
};
for (const n of Object.keys(S).sort()) visit(n, []);

const q = (s: string) => JSON.stringify(s);
const clean = (d?: string) => d?.replace(/\s+/g, " ").trim();

function expr(s: Schema): string {
  if (s["x-cell"]) return "SeriesCell";
  if (s.$ref) return refName(s.$ref);
  if (s.allOf) {
    if (s.allOf.length !== 1) throw new Error("allOf with more than one member is not supported");
    return expr(s.allOf[0]!);
  }
  if (s.enum) return `openEnum([${s.enum.map(q).join(", ")}])`;
  const type = s.type ?? (s.properties ? "object" : undefined);
  switch (type) {
    case "string":
      return "z.string()";
    case "integer":
    case "number":
      return "z.number()";
    case "boolean":
      return "z.boolean()";
    case "array":
      return `z.array(${s.items ? expr(s.items) : "z.unknown()"})`;
    case "object": {
      if (s.properties) {
        const fields = Object.entries(s.properties).map(([k, v]) => {
          const d = clean(v.description);
          return `  ${/^[A-Za-z_$][\w$]*$/.test(k) ? k : q(k)}: ${expr(v)}.nullish()${d ? `.describe(${q(d)})` : ""},`;
        });
        return `z.looseObject({\n${fields.join("\n")}\n})`;
      }
      if (s.additionalProperties && typeof s.additionalProperties === "object")
        return `z.record(z.string(), ${expr(s.additionalProperties)})`;
      return "z.record(z.string(), z.unknown())";
    }
    default:
      return "z.unknown()";
  }
}

const lines: string[] = [
  "// GENERATED by scripts/gen-schemas.ts from spec/garmin-personal-api.openapi.json. Do not edit; change the generator's patches.",
  'import { z } from "zod";',
  "",
  "/** A string enum that also accepts values Garmin adds later. Known values autocomplete. */",
  "const openEnum = <const T extends readonly string[]>(values: T) =>",
  '  z.string().meta({ description: `Known values: ${values.join(", ")}` }) as unknown as z.ZodType<T[number] | (string & {}), string>;',
  "",
  "/** One cell in a `[[epochMs, value, ...]]` series row; the matching descriptor list names each column. */",
  "export const SeriesCell = z.union([z.number(), z.string(), z.null()]);",
  "export type SeriesCell = z.infer<typeof SeriesCell>;",
  "",
];
for (const n of order) {
  const s = S[n]!;
  const d = clean(s.description);
  if (d) lines.push(`/** ${d.replace(/\*\//g, "* /")} */`);
  lines.push(`export const ${n} = ${expr(s)};`);
  lines.push(`export type ${n} = z.infer<typeof ${n}>;`, "");
}
const paramExpr = (s: Schema): string => {
  if (s.format === "date") return "CalendarDate";
  if (s.type === "array") return `z.array(${paramExpr(s.items ?? {})})`;
  if (s.type === "integer") return "z.number().int()";
  if (s.type === "number") return "z.number()";
  if (s.type === "boolean") return "z.boolean()";
  if (s.type === "string") return "z.string()";
  throw new Error(`unsupported param type ${JSON.stringify(s)}`);
};

lines.push(
  "/** `YYYY-MM-DD` in the user's local calendar. */",
  'export const CalendarDate = z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/, "expected YYYY-MM-DD");',
  "",
  "/** Every GET operation in the spec: description, params (path and query) and the 200 response. */",
  "export const operations = {",
);
let ops = 0;
for (const [path, item] of Object.entries(spec.paths).sort(([a], [b]) => a.localeCompare(b))) {
  const op = item.get;
  const content = op.responses["200"]?.content ?? {};
  const json = content["application/json"]?.schema;
  if (!json) continue; // binary downloads (FIT) are handled by the client directly
  let resp = json;
  if (responsePatches[path]) resp = responsePatches[path].apply(resp);
  const params = (op.parameters ?? []).map((p) => {
    const required = p.in === "path" || p.required || requiredQuery(path, p.name);
    const d = clean(p.description);
    return `      ${p.name}: ${paramExpr(p.schema)}${required ? "" : ".optional()"}${d ? `.describe(${q(d)})` : ""},`;
  });
  lines.push(
    `  ${q(path)}: {`,
    `    description: ${q(clean([op.summary, op.description].filter(Boolean).join(". ")) ?? "")},`,
    `    pathParams: [${(op.parameters ?? []).filter((p) => p.in === "path").map((p) => q(p.name)).join(", ")}] as const,`,
    `    params: z.object({${params.length ? "\n" + params.join("\n") + "\n    " : ""}}),`,
    `    response: ${expr(resp)}${nullableResponses.has(path) ? ".nullable()" : ""},`,
    "  },",
  );
  ops++;
}
lines.push("} as const;", "");
writeFileSync(OUT, lines.join("\n"));
console.log(`wrote ${OUT}: ${order.length} schemas, ${ops} operations, ${patches.length} patches`);
