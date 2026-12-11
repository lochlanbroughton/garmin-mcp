/**
 * Live smoke test: runs a handful of tools in process against the real Personal API (GARMIN_KEY).
 * Prints only tool names, ok/error codes, output keys and contract checks; never values.
 * Uses ~25 upstream calls; don't run it more than a couple of times in 15 minutes (Garmin rate limits).
 */
import { GarminClient, MemoryTokenStore } from "../src/garmin/client.ts";
import { GarminService } from "../src/garmin/service.ts";
import { ActivityResult, SleepNightResult, StreamsResult, TrendsResult } from "../src/apps/contract.ts";
import type { VaultApi } from "../src/vault/types.ts";
import { FakeVault } from "../tests/helpers/fakes.ts";
import { callTool } from "../tests/helpers/mcp.ts";
import type { ServerDeps } from "../src/server/register.ts";
import type { Env } from "../src/env.ts";

const apiKey = process.env.GARMIN_KEY;
if (!apiKey) throw new Error("Set GARMIN_KEY");
const tokenClient = new GarminClient({ apiKey, tokenStore: new MemoryTokenStore() });
const vault: VaultApi = Object.assign(new FakeVault(), { bearer: (force: boolean) => tokenClient.bearer(force) });
const deps: ServerDeps = {
  env: { GARMIN_REGION: "com" } as Env,
  vault,
  cid: "smoke",
  makeService: (tool) => new GarminService(vault, { cid: "smoke", tool }),
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const checks: Record<string, { safeParse(v: unknown): { success: boolean; error?: { issues: unknown[] } } }> = {
  garmin_sleep_get: SleepNightResult,
  garmin_activity_get: ActivityResult,
  garmin_activity_streams_get: StreamsResult,
  garmin_trends_get: TrendsResult,
};

async function run(name: string, args: Record<string, unknown>) {
  const r = await callTool(deps, name, args);
  if (r.isError) {
    { const e = JSON.parse(r.content[0].text).error; console.log(`✗ ${name}: ${e.code} ${e.message.slice(0, 160)}`); }
    return null;
  }
  const sc = r.structuredContent;
  const check = checks[name]?.safeParse(sc);
  const contract = check ? (check.success ? " contract:ok" : ` contract:FAIL ${JSON.stringify(check.error?.issues.map((i: any) => i.path.join(".")))}`) : "";
  console.log(`✓ ${name}: keys=${Object.keys(sc).join(",")} notes=${(sc.notes ?? []).length}${contract}`);
  await sleep(2500);
  return sc;
}

await run("garmin_connection_status", {});
await run("garmin_profile_get", {});
await run("garmin_daily_overview", {});
await run("garmin_sleep_get", { view: "night", date: "yesterday" });
await run("garmin_trends_get", { preset: "last_7_days" });
await run("garmin_weight_get", { range: "last_30_days" });
await run("garmin_performance_get", { metric: "vo2max" });
const search = await run("garmin_activities_search", { limit: 3 });
const id = search?.activities?.[0]?.id;
if (id) {
  await run("garmin_activity_get", { activity_id: id, include: ["laps", "hr_zones"] });
  await run("garmin_activity_streams_get", { activity_id: id, max_points: 200 });
}
