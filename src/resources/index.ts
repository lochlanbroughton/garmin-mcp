import { ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate, type McpServer, type ReadResourceResult } from "@modelcontextprotocol/server";
import type { ServerDeps } from "../server/register.ts";
import { toErrorPayload } from "../lib/errors.ts";
import type { GarminService } from "../garmin/service.ts";
// Static import on purpose: a dynamic import() makes esbuild wrap zod in lazy init, which breaks the Worker at startup.
import { readActivityFile } from "../garmin/fit.ts";

type FileFormat = "fit" | "gpx" | "csv" | "streams";
const FILE_FORMATS = new Set(["fit", "gpx", "csv"]);

/** Runs a resource read with a fresh GarminService; Garmin/tool errors become MCP errors. */
async function withService(deps: ServerDeps, uri: URL, fn: (garmin: GarminService) => Promise<ReadResourceResult>): Promise<ReadResourceResult> {
  const garmin = deps.makeService("resource");
  try {
    return await fn(garmin);
  } catch (e) {
    if (e instanceof ProtocolError) throw e;
    const { error } = toErrorPayload(e);
    if (error.code === "NOT_FOUND") throw new ResourceNotFoundError(uri.href, error.message);
    throw new ProtocolError(error.code === "BAD_PARAMS" ? ProtocolErrorCode.InvalidParams : ProtocolErrorCode.InternalError, `${error.code}: ${error.message}`, error);
  }
}

const json = (uri: URL, value: unknown): ReadResourceResult => ({
  contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(value) }],
});

function activityId(uri: URL, raw: string | string[] | undefined): number {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (!s || !/^\d+$/.test(s)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Invalid activity id in ${uri.href}`, { uri: uri.href });
  return Number(s);
}

async function readFile(garmin: GarminService, uri: URL, id: number, format: FileFormat): Promise<ReadResourceResult> {
  const file = await readActivityFile(garmin, id, format);
  const item = file.blob !== undefined ? { uri: uri.href, mimeType: file.mimeType, blob: file.blob } : { uri: uri.href, mimeType: file.mimeType, text: file.text ?? "" };
  return { contents: [item] };
}

export function registerResources(server: McpServer, deps: ServerDeps): void {
  server.registerResource(
    "profile-context",
    "garmin://profile/context",
    {
      title: "Garmin profile context",
      description: "Units, timezone, locale, heart rate zones and max HR from the Garmin profile. Read once for context before interpreting HR or dates.",
      mimeType: "application/json",
    },
    (uri) =>
      withService(deps, uri, async (garmin) => {
        const p = await garmin.get("profile.settings", {});
        let zones: Awaited<ReturnType<typeof garmin.get<"zones.heartRate">>> = [];
        try {
          zones = (await garmin.get("zones.heartRate", {})) ?? [];
        } catch {
          zones = [];
        }
        const hrZones = zones.map((z) => {
          const floors = [z.zone1Floor, z.zone2Floor, z.zone3Floor, z.zone4Floor, z.zone5Floor].map((v) => v ?? null);
          return {
            sport: z.sport ?? "DEFAULT",
            training_method: z.trainingMethod ?? null,
            max_hr_bpm: z.maxHeartRateUsed ?? null,
            resting_hr_bpm: z.restingHeartRateUsed ?? null,
            lactate_threshold_hr_bpm: z.lactateThresholdHeartRateUsed ?? null,
            zones: floors.map((low, i) => ({ zone: i + 1, low_bpm: low, high_bpm: i < 4 ? (floors[i + 1] ?? null) : (z.maxHeartRateUsed ?? null) })),
          };
        });
        const def = hrZones.find((z) => z.sport === "DEFAULT") ?? hrZones[0];
        return json(uri, {
          units: p.measurementSystem ?? null,
          timezone: p.timeZone ?? null,
          locale: p.preferredLocale ?? null,
          first_day_of_week: p.firstDayOfWeek?.dayName ?? null,
          max_hr_bpm: def?.max_hr_bpm ?? null,
          hr_zones: hrZones,
          note: "Tool outputs are metric regardless of `units`; convert only for display.",
        });
      }),
  );

  server.registerResource(
    "activity-types",
    "garmin://reference/activity-types",
    {
      title: "Garmin activity types",
      description: "All Garmin activity type keys grouped by parent type (e.g. running → trail_running). Use the keys for activity_type filters.",
      mimeType: "application/json",
    },
    (uri) =>
      withService(deps, uri, async (garmin) => {
        const list = (await garmin.get("activityTypes.list", {})) ?? [];
        const groups: Record<string, string[]> = {};
        for (const t of list) {
          if (!t.key) continue;
          const parent = t.parent ?? t.key;
          groups[parent] ??= [];
          if (t.parent) groups[parent].push(t.key);
        }
        return json(uri, { parents: groups });
      }),
  );

  server.registerResource(
    "activity-file",
    new ResourceTemplate("garmin://activity/{id}/file.{format}", { list: undefined }),
    {
      title: "Activity file",
      description: "An activity's original FIT file (base64 blob), or GPX / CSV converted from it. format: fit, gpx or csv.",
    },
    (uri, vars) =>
      withService(deps, uri, async (garmin) => {
        const id = activityId(uri, vars.id);
        const format = String(Array.isArray(vars.format) ? vars.format[0] : vars.format);
        if (!FILE_FORMATS.has(format))
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unsupported format "${format}"; use fit, gpx or csv`, { uri: uri.href });
        return readFile(garmin, uri, id, format as FileFormat);
      }),
  );

  server.registerResource(
    "activity-streams",
    new ResourceTemplate("garmin://activity/{id}/streams.json", { list: undefined }),
    {
      title: "Activity streams (full resolution)",
      description: "Every recorded sample of an activity (time, distance, HR, speed, power, cadence, elevation, temperature, position) as columnar JSON.",
      mimeType: "application/json",
    },
    (uri, vars) => withService(deps, uri, (garmin) => readFile(garmin, uri, activityId(uri, vars.id), "streams")),
  );
}
