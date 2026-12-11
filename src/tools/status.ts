import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { defineTool, notes, type ServerDeps } from "../server/register.ts";
import type { VaultStatus } from "../vault/types.ts";
import { normalizeActivityTypes, normalizeProfile } from "../garmin/normalize/profile.ts";

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const NEXT_STEP: Record<VaultStatus["state"], string | null> = {
  unconfigured: "No Garmin Personal API key is stored. Create one in Garmin Connect and upload it at /admin on this server.",
  key_invalid: "Garmin rejected the stored key. Create a new Personal API key in Garmin Connect and upload it at /admin.",
  key_expired: "The Garmin Personal API key has expired. Create a new key in Garmin Connect and upload it at /admin.",
  degraded: "Recent Garmin calls failed. Data tools may still work from cache; try again in a few minutes.",
  healthy: null,
};

export function statusPayload(s: VaultStatus, now = Date.now()) {
  const limited = s.rateLimitedUntil !== null && s.rateLimitedUntil > now;
  const retryAfter = limited ? Math.ceil((s.rateLimitedUntil! - now) / 1000) : null;
  let next = NEXT_STEP[s.state];
  if (!next && limited) next = `Garmin is rate limiting this server; wait ${retryAfter} s before calling data tools.`;
  if (!next && s.keyExpiringSoon) next = "Create a new Personal API key in Garmin Connect and upload it at /admin before the current one expires.";

  const parts: string[] = [];
  parts.push(
    {
      unconfigured: "Not configured: no Garmin API key.",
      healthy: "Connected to Garmin.",
      degraded: `Connected, but recent Garmin calls failed${s.lastErrorCode ? ` (${s.lastErrorCode})` : ""}.`,
      key_invalid: "Garmin rejected the API key.",
      key_expired: "The Garmin API key has expired.",
    }[s.state],
  );
  if (s.keyExpiresInDays !== null && s.state !== "unconfigured")
    parts.push(s.keyExpiresInDays >= 0 ? `Key expires in ${s.keyExpiresInDays} day(s).` : "Key expiry date has passed.");
  if (limited) parts.push(`Rate limited for ${retryAfter} s.`);

  return {
    state: s.state,
    healthy: s.state === "healthy" && !limited,
    summary: parts.join(" "),
    ...(next ? { next_step: next } : {}),
    key: {
      configured: s.state !== "unconfigured",
      expires_at: iso(s.keyExpiresAt),
      expires_in_days: s.keyExpiresInDays,
      expiring_soon: s.keyExpiringSoon,
      updated_at: iso(s.keyUpdatedAt),
    },
    last_success_at: iso(s.lastSuccessAt),
    last_error_at: iso(s.lastErrorAt),
    last_error_code: s.lastErrorCode,
    rate_limited_until: limited ? iso(s.rateLimitedUntil) : null,
    retry_after_sec: retryAfter,
    cache: { entries: s.cacheEntries, oldest_entry_at: iso(s.oldestCacheEntryAt) },
  };
}

const StatusOutput = z.object({
  state: z.enum(["unconfigured", "healthy", "degraded", "key_invalid", "key_expired"]),
  healthy: z.boolean(),
  summary: z.string().describe("One-line human summary"),
  next_step: z.string().optional().describe("What to do when not healthy"),
  key: z.object({
    configured: z.boolean(),
    expires_at: z.string().nullable(),
    expires_in_days: z.number().nullable(),
    expiring_soon: z.boolean(),
    updated_at: z.string().nullable(),
  }),
  last_success_at: z.string().nullable(),
  last_error_at: z.string().nullable(),
  last_error_code: z.string().nullable(),
  rate_limited_until: z.string().nullable(),
  retry_after_sec: z.number().nullable(),
  cache: z.object({ entries: z.number(), oldest_entry_at: z.string().nullable() }),
});

const ResponseFormat = z.enum(["concise", "detailed"]).default("concise").describe("'detailed' adds the raw Garmin object as `raw`");

const ProfileOutput = z.object({
  profile: z.object({
    display_name: z.string().optional(),
    locale: z.string().optional(),
    measurement_system: z.string().optional().describe("e.g. metric or statute_us; tool outputs are always metric"),
    time_zone: z.string().optional().describe("IANA zone used to resolve 'today' and timestamp offsets"),
    first_day_of_week: z.string().optional(),
    time_format: z.string().optional(),
    date_format: z.string().optional(),
    number_format: z.string().optional(),
    hydration_unit: z.string().optional(),
    glucose_unit: z.string().optional(),
    wheelchair_mode: z.boolean().optional(),
    available_training_days: z.array(z.string()).optional(),
    preferred_long_training_days: z.array(z.string()).optional(),
    hydration_containers: z
      .array(z.object({ name: z.string().nullable().optional(), volume: z.number().optional(), unit: z.string().optional() }))
      .optional()
      .describe("`name` is user-entered text"),
  }),
  raw: z.unknown().optional(),
  notes,
});

const TypesOutput = z.object({
  count: z.number(),
  types: z.array(z.object({ type_key: z.string(), parent_type_key: z.string().nullable() })),
  notes,
});

export function registerStatusTools(server: McpServer, deps: ServerDeps): void {
  defineTool(server, deps, {
    name: "garmin_connection_status",
    title: "Garmin connection status",
    description:
      "Health of this server's link to Garmin, without calling Garmin: state (healthy, degraded, unconfigured, key_invalid, key_expired), " +
      "API key expiry (ISO date, days left, expiring_soon within 14 days), last success/error, any rate-limit window (retry_after_sec), and cache size. " +
      "`summary` is a one-line description and `next_step` says how to fix an unhealthy state (usually: upload a new key at /admin). " +
      "Call this first when other Garmin tools fail with KEY_INVALID, KEY_EXPIRED or RATE_LIMITED.",
    input: z.object({}),
    output: StatusOutput,
    handler: async (_args, { vault }) => statusPayload(await vault.status()),
  });

  defineTool(server, deps, {
    name: "garmin_profile_get",
    title: "Garmin profile settings",
    description:
      "The owner's Garmin Connect profile settings: display name, locale, measurement system, IANA time zone (all dates and offsets in other tools use it), " +
      "first day of week, time/date formats, hydration and glucose units, wheelchair mode, training-day preferences and hydration containers. " +
      "Does not include height, weight, age or HR zones (use garmin_weight_get and garmin_performance_get with metric hr_zones). " +
      "response_format 'detailed' adds the raw Garmin object.",
    input: z.object({ response_format: ResponseFormat }),
    output: ProfileOutput,
    handler: async (args, { garmin }) => {
      const p = await garmin.get("profile.settings", {});
      return { profile: normalizeProfile(p) as z.input<typeof ProfileOutput>["profile"], ...(args.response_format === "detailed" ? { raw: p } : {}) };
    },
  });

  defineTool(server, deps, {
    name: "garmin_activity_types_get",
    title: "Garmin activity types",
    description:
      "All Garmin activity type keys (e.g. running, trail_running, road_biking) with their parent type key (null for top-level types). " +
      "Use these keys for the activity_type filter of garmin_activities_search, which accepts parent types. " +
      "Optional `parent` returns only that parent and its subtypes.",
    input: z.object({
      parent: z.string().min(1).optional().describe("Parent type key, e.g. 'running' or 'cycling'"),
    }),
    output: TypesOutput,
    handler: async (args, { garmin }) => {
      const list = await garmin.get("activityTypes.list", {});
      const types = normalizeActivityTypes(list ?? [], args.parent);
      const out: z.input<typeof TypesOutput> = { count: types.length, types };
      if (args.parent && types.length === 0) out.notes = [`No activity types match parent '${args.parent}'. Call without parent to list all keys.`];
      return out;
    },
  });
}
