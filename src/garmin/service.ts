import { GarminClient, GarminError, type GarminErrorCode, type GarminRegion } from "./client.ts";
import { endpoints, type EndpointKey, type ParamsOf, type ResponseOf } from "./endpoints.ts";
import { addDays, chunkRange, todayIn, type Ymd } from "../lib/dates.ts";
import { log } from "../lib/log.ts";
import type { VaultApi } from "../vault/types.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Upper bound on upstream calls in one tool call (free plan allows 50 subrequests). */
export const MAX_UPSTREAM_CALLS = 40;

export interface GetOptions {
  /** Bypass the cache (still writes the fresh result). */
  fresh?: boolean;
}

/** Cache TTL for an endpoint call, per PLAN.md §2. */
export function ttlFor(key: EndpointKey, params: Record<string, unknown>, today: Ymd): number {
  switch (key) {
    case "profile.settings":
    case "zones.heartRate":
    case "activityTypes.list":
      return DAY;
    case "activities.search":
      return 10 * MIN;
    case "activity.get":
    case "activity.workouts":
      return 30 * DAY;
  }
  // Dated endpoints: newest date in params decides.
  const dates = Object.values(params).filter((v): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v));
  const newest = dates.sort().at(-1);
  if (!newest) return 10 * MIN;
  if (newest >= today) return 5 * MIN;
  if (newest >= addDays(today, -1)) return HOUR;
  return 7 * DAY;
}

function cacheKey(key: string, params: unknown): string {
  return `${key}:${stableStringify(params)}`;
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v as object)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/**
 * The cached, rate-limit-aware Garmin access used by every tool. One instance per MCP request.
 * - Never retries 429: records `rateLimitedUntil` in the vault and fails fast until then.
 * - 5xx/timeouts: one retry with jitter.
 * - Counts upstream calls and refuses past MAX_UPSTREAM_CALLS.
 */
export class GarminService {
  readonly client: GarminClient;
  #calls = 0;
  #timeZone?: string;
  cacheHits = 0;

  constructor(
    readonly vault: VaultApi,
    opts: { region?: GarminRegion; fetch?: typeof fetch; cid?: string; tool?: string } = {},
  ) {
    this.cid = opts.cid;
    this.tool = opts.tool;
    this.client = new GarminClient({
      region: opts.region,
      fetch: opts.fetch,
      tokenProvider: (force) => vault.bearer(force),
    });
  }
  cid?: string;
  tool?: string;

  get upstreamCalls() {
    return this.#calls;
  }

  /** The profile's IANA timezone (cached 24 h); falls back to UTC. */
  async timeZone(): Promise<string> {
    if (this.#timeZone) return this.#timeZone;
    try {
      const p = await this.get("profile.settings", {});
      this.#timeZone = (p as { timeZone?: string }).timeZone || "UTC";
    } catch {
      this.#timeZone = "UTC";
    }
    return this.#timeZone;
  }

  async today(): Promise<Ymd> {
    return todayIn(await this.timeZone());
  }

  async get<K extends EndpointKey>(key: K, params: ParamsOf<K>, opts: GetOptions = {}): Promise<ResponseOf<K>> {
    const today = todayIn(this.#timeZone);
    const ck = cacheKey(key, params);
    if (!opts.fresh) {
      const hit = await this.vault.cacheGet(ck);
      if (hit) {
        this.cacheHits++;
        log({ cid: this.cid, event: "garmin.get", tool: this.tool, endpointKey: key, cache_hit: true });
        return hit.value as ResponseOf<K>;
      }
    }
    const value = await this.#upstream(key, () => this.client.get(key, params));
    await this.vault.cachePut(ck, value, ttlFor(key, params as Record<string, unknown>, today));
    return value;
  }

  /**
   * Fetches a range endpoint across Garmin's per-request limit, chunking sequentially.
   * Returns one result per chunk, oldest first.
   */
  async getRange<K extends EndpointKey>(
    key: K,
    start: Ymd,
    end: Ymd,
    extra: Omit<ParamsOf<K>, "startDate" | "endDate" | "fromDate" | "toDate"> = {} as never,
    opts: GetOptions = {},
  ): Promise<Array<{ start: Ymd; end: Ymd; data: ResponseOf<K> }>> {
    const range = endpoints[key].range;
    if (!range) throw new GarminError("BAD_PARAMS", `${key} is not a range endpoint`);
    const out: Array<{ start: Ymd; end: Ymd; data: ResponseOf<K> }> = [];
    for (const c of chunkRange(start, end, range.maxDays)) {
      const params = { ...extra, [range.from]: c.start, [range.to]: c.end } as ParamsOf<K>;
      out.push({ ...c, data: await this.get(key, params, opts) });
    }
    return out;
  }

  /** Raw FIT ZIP for an activity (not cached here: callers cache what they derive from it). */
  async downloadActivityFit(activityId: number): Promise<ArrayBuffer> {
    return this.#upstream("activity.fit", () => this.client.downloadActivityFit(activityId));
  }

  async #upstream<T>(endpointKey: string, fn: () => Promise<T>): Promise<T> {
    const status = await this.vault.status();
    if (status.rateLimitedUntil && status.rateLimitedUntil > Date.now()) {
      throw new GarminError("RATE_LIMITED", "Garmin rate limit in effect; try again later", {
        retryAfterSec: Math.ceil((status.rateLimitedUntil - Date.now()) / 1000),
        endpoint: endpointKey,
      });
    }
    if (status.state === "unconfigured")
      throw new GarminError("KEY_INVALID", "No Garmin Personal API key is configured. Upload one at /admin.");
    if (status.state === "key_expired")
      throw new GarminError("KEY_EXPIRED", "The Garmin Personal API key has expired. Create a new one in Garmin Connect and upload it at /admin.");
    for (let attempt = 0; ; attempt++) {
      if (this.#calls >= MAX_UPSTREAM_CALLS)
        throw new GarminError("BAD_PARAMS", `This request needs more than ${MAX_UPSTREAM_CALLS} Garmin calls; narrow the date range`);
      this.#calls++;
      const t0 = Date.now();
      try {
        const v = await fn();
        log({ cid: this.cid, event: "garmin.get", tool: this.tool, endpointKey, status: 200, latency_ms: Date.now() - t0, cache_hit: false });
        await this.vault.report({ ok: true });
        return v;
      } catch (e) {
        // Errors thrown inside the vault Durable Object lose their class over RPC; it prefixes the code.
        const fromVault = !(e instanceof GarminError) && vaultErrorCode(e);
        if (fromVault) {
          const rl = fromVault === "RATE_LIMITED" ? (await this.vault.status()).rateLimitedUntil : null;
          throw new GarminError(fromVault, (e as Error).message.replace(/^[A-Z_]+: /, ""), {
            endpoint: endpointKey,
            ...(rl ? { retryAfterSec: Math.max(1, Math.ceil((rl - Date.now()) / 1000)) } : {}),
          });
        }
        const err = e instanceof GarminError ? e : new GarminError("BACKEND_UNAVAILABLE", e instanceof Error ? e.message : String(e));
        log({ cid: this.cid, event: "garmin.get", tool: this.tool, endpointKey, status: err.details.status ?? err.code, latency_ms: Date.now() - t0, code: err.code });
        if (err.code === "BACKEND_UNAVAILABLE" && attempt === 0) {
          await new Promise((r) => setTimeout(r, 250 + Math.random() * 500));
          continue;
        }
        if (err.code !== "NOT_FOUND" && err.code !== "BAD_PARAMS" && err.code !== "SCHEMA_MISMATCH")
          await this.vault.report({ ok: false, code: err.code, status: err.details.status, retryAfterSec: err.details.retryAfterSec });
        throw err;
      }
    }
  }
}

const VAULT_CODES = new Set<GarminErrorCode>(["KEY_INVALID", "KEY_EXPIRED", "RATE_LIMITED", "BACKEND_UNAVAILABLE"]);

/** The GarminError code a vault RPC error carries as a `CODE: message` prefix, if any. */
export function vaultErrorCode(e: unknown): GarminErrorCode | null {
  const m = e instanceof Error ? /^([A-Z_]+): /.exec(e.message) : null;
  return m && VAULT_CODES.has(m[1] as GarminErrorCode) ? (m[1] as GarminErrorCode) : null;
}
