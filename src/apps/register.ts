import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { ServerDeps } from "../server/register.ts";
import { APPS, type AppName } from "./contract.ts";

const DESCRIPTIONS: Record<AppName, string> = {
  trends: "Recovery & trends dashboard: HRV with baseline band, RHR, sleep score, body battery and stress on a shared axis, with hard sessions marked.",
  activity: "Activity viewer: route map, HR/pace/elevation/power charts with a synced cursor, laps table and zone bars.",
  sleep: "Sleep night view: stage totals, score breakdown, and overnight HR, HRV and body battery overlays.",
};

const UI_META = { ui: { csp: {}, prefersBorder: true } };

function placeholder(name: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Garmin ${name}</title></head><body style="font-family:system-ui,sans-serif;padding:1rem"><p>The ${name} app bundle isn't built. Run the apps build and redeploy.</p></body></html>`;
}

async function loadBundle(deps: ServerDeps, file: string): Promise<string | null> {
  const assets = deps.env?.ASSETS as { fetch?: (input: string) => Promise<Response> } | undefined;
  if (!assets?.fetch) return null;
  try {
    const res = await assets.fetch(`https://assets.local/${file}`);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

/** Registers the three ui:// app resources (bundles served from ASSETS). */
export function registerAppResources(server: McpServer, deps: ServerDeps): void {
  for (const [name, app] of Object.entries(APPS) as Array<[AppName, (typeof APPS)[AppName]]>) {
    registerAppResource(
      server,
      `garmin-${name}-app`,
      app.uri,
      { title: `Garmin ${name}`, description: DESCRIPTIONS[name], mimeType: RESOURCE_MIME_TYPE, _meta: UI_META },
      async () => ({
        contents: [{ uri: app.uri, mimeType: RESOURCE_MIME_TYPE, text: (await loadBundle(deps, app.file)) ?? placeholder(name), _meta: UI_META }],
      }),
    );
  }
}
