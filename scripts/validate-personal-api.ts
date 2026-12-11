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
const weekAgo = day(-7);

const client = new GarminClient({ apiKey, region });

const shape = (v: unknown): string =>
  Array.isArray(v) ? `array(${v.length})${v[0] && typeof v[0] === "object" ? ` of {${Object.keys(v[0]).slice(0, 12).join(",")}…}` : ""}` : v && typeof v === "object" ? `{${Object.keys(v).slice(0, 15).join(",")}…}` : typeof v;

const results: { key: string; ok: boolean; note: string }[] = [];
let activityId: number | undefined;

const paramsFor = (key: EndpointKey): unknown => {
  switch (key) {
    case "profile.settings":
    case "zones.heartRate":
    case "activityTypes.list":
      return {};
    case "summary.daily":
    case "stats.steps":
    case "stats.stress":
    case "stats.hydration":
    case "bodyBattery.daily":
    case "sleep.summaries":
    case "hrv.range":
    case "vo2max.daily":
    case "weight.range":
    case "weight.goal":
    case "wellnessActivities.range":
      return { startDate: weekAgo, endDate: yesterday };
    case "menstrual.dayView":
      return { date: yesterday, todayDate: today };
    case "activities.search":
      return { start: 0, limit: 5 };
    case "activity.get":
    case "activity.workouts":
      return activityId ? { activityId } : undefined;
    default:
      return { date: yesterday };
  }
};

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
    if (key === "activities.search") {
      const list = Array.isArray(raw) ? raw : ((raw as Record<string, unknown>)?.activityList as unknown[]);
      activityId = (list?.[0] as { activityId?: number } | undefined)?.activityId;
    }
    const r = (endpoints[key].response as z.ZodType).safeParse(raw);
    results.push({
      key,
      ok: r.success,
      note: r.success ? shape(raw) : `${shape(raw)}\n    ${z.prettifyError(r.error).split("\n").slice(0, 12).join("\n    ")}`,
    });
  } catch (e) {
    results.push({ key, ok: false, note: e instanceof GarminError ? `${e.code} ${e.details.status ?? ""}` : String(e) });
  }
}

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
