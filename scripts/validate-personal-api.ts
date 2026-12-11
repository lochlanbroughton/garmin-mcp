/**
 * Calls every Personal API endpoint with a real key and checks each response against its schema.
 *
 *   GARMIN_KEY=... npm run validate                # report only
 *   GARMIN_KEY=... npm run validate -- --record    # also save raw responses to tests/fixtures/raw/ (gitignored)
 *
 * Read-only: GET requests plus the key-to-token exchange. Never prints the key, token or health values;
 * only endpoint names, status, schema issues (paths + messages) and the top-level keys Garmin returned.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { GarminClient, GarminError } from "../src/garmin/client.ts";
import { endpoints, type EndpointKey } from "../src/garmin/endpoints.ts";
import { undeclaredKeys } from "./lib/undeclared.ts";

const apiKey = process.env.GARMIN_KEY ?? process.env.GARMIN_PERSONAL_API_KEY;
if (!apiKey) {
  console.error("Set GARMIN_KEY (or GARMIN_PERSONAL_API_KEY).");
  process.exit(2);
}
const record = process.argv.includes("--record");
const region = (process.env.GARMIN_REGION as "com" | "cn" | undefined) ?? "com";

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const today = day(0);
const yesterday = day(-1);

const client = new GarminClient({ apiKey, region });

const shape = (v: unknown): string =>
  Array.isArray(v) ? `array(${v.length})${v[0] && typeof v[0] === "object" ? ` of {${Object.keys(v[0]).slice(0, 12).join(",")}…}` : ""}` : v && typeof v === "object" ? `{${Object.keys(v).slice(0, 15).join(",")}…}` : typeof v;

const results: { key: string; ok: boolean; note: string }[] = [];

/** PASS needs a successful parse and no keys the schema leaves untyped. */
const check = (key: string, schema: z.ZodType, raw: unknown) => {
  const r = schema.safeParse(raw);
  const extra = r.success ? undeclaredKeys(schema, raw) : [];
  const ok = r.success && extra.length === 0;
  const detail = !r.success
    ? z.prettifyError(r.error).split("\n").slice(0, 12)
    : extra.length
      ? [`untyped keys: ${extra.slice(0, 15).join(", ")}${extra.length > 15 ? ` (+${extra.length - 15})` : ""}`]
      : [];
  results.push({ key, ok, note: [shape(raw), ...detail].join("\n    ") });
};

const monthAgo = day(-27); // 28 days inclusive of today, the smallest range limit

const paramsFor = (key: EndpointKey): Record<string, unknown> | undefined => {
  const def = endpoints[key];
  if (key === "activity.get" || key === "activity.workouts") return activityIds[0] ? { activityId: activityIds[0] } : undefined;
  if (key === "activities.search") return { start: 0, limit: 30 };
  if (key === "menstrual.dayView") return { calendarDate: yesterday, todayDate: today };
  if (def.range) return { [def.range.from]: monthAgo, [def.range.to]: today };
  const shape = (def.params as z.ZodObject).shape as Record<string, unknown>;
  const p: Record<string, unknown> = {};
  for (const k of ["date", "calendarDate"]) if (k in shape) p[k] = yesterday;
  for (const [a, b] of [["startDate", "endDate"], ["fromDate", "toDate"], ["fromDate", "untilDate"]] as const)
    if (a in shape && b in shape) Object.assign(p, { [a]: monthAgo, [b]: today });
  return p;
};

/** Activity ids to record in detail: the most recent of each activity type. */
let activityIds: number[] = [];

if (record) mkdirSync("tests/fixtures/raw", { recursive: true });

for (const key of Object.keys(endpoints) as EndpointKey[]) {
  const params = paramsFor(key);
  if (params === undefined) {
    results.push({ key, ok: false, note: "skipped: no activity found to test with" });
    continue;
  }
  try {
    const raw = await client.getRaw(key, params);
    if (record) writeFileSync(`tests/fixtures/raw/${key}.json`, JSON.stringify(raw, null, 2));
    if (key === "activities.search" && Array.isArray(raw)) {
      const byType = new Map<string, number>();
      for (const a of raw as { activityId?: number; activityType?: { typeKey?: string } }[])
        if (a.activityId && !byType.has(a.activityType?.typeKey ?? "?")) byType.set(a.activityType?.typeKey ?? "?", a.activityId);
      activityIds = [...byType.values()].slice(0, 8);
    }
    check(key, endpoints[key].response as z.ZodType, raw);
  } catch (e) {
    results.push({ key, ok: false, note: e instanceof GarminError ? `${e.code} ${e.details.status ?? ""}` : String(e) });
  }
}

// The remaining activities (one per type) exercise more of the activity detail schema.
for (const [i, activityId] of activityIds.slice(1).entries()) {
  for (const key of ["activity.get", "activity.workouts"] as const) {
    const name = `${key}~${i + 1}`;
    try {
      const raw = await client.getRaw(key, { activityId });
      if (record) writeFileSync(`tests/fixtures/raw/${name}.json`, JSON.stringify(raw, null, 2));
      check(name, endpoints[key].response as z.ZodType, raw);
    } catch (e) {
      results.push({ key: name, ok: false, note: e instanceof GarminError ? `${e.code} ${e.details.status ?? ""}` : String(e) });
    }
  }
}

const activityId = activityIds[0];
if (activityId) {
  try {
    const buf = await client.downloadActivityFit(activityId);
    const zip = new Uint8Array(buf.slice(0, 2));
    results.push({ key: "activity.fit", ok: zip[0] === 0x50 && zip[1] === 0x4b, note: `${buf.byteLength} bytes${zip[0] === 0x50 ? " (zip)" : ""}` });
  } catch (e) {
    results.push({ key: "activity.fit", ok: false, note: e instanceof GarminError ? `${e.code} ${e.details.status ?? ""}` : String(e) });
  }
}

for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.key.padEnd(26)} ${r.note}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed${record ? "; raw responses in tests/fixtures/raw/" : ""}`);
process.exit(failed ? 1 : 0);
