import { z } from "zod";
import {
  ACTIVITY_FIT_PATH,
  TOKEN_EXCHANGE_PATH,
  buildRequest,
  endpoints,
  type EndpointKey,
  type ParamsOf,
  type ResponseOf,
} from "./endpoints.ts";

export type GarminRegion = "com" | "cn";
export const baseUrl = (region: GarminRegion = "com") => `https://personal.connectapi.garmin.${region}`;

export type GarminErrorCode =
  | "KEY_INVALID"
  | "KEY_EXPIRED"
  | "RATE_LIMITED"
  | "NOT_FOUND"
  | "BACKEND_UNAVAILABLE"
  | "BAD_PARAMS"
  | "SCHEMA_MISMATCH";

export class GarminError extends Error {
  constructor(
    readonly code: GarminErrorCode,
    message: string,
    readonly details: { status?: number; retryAfterSec?: number; endpoint?: string; issues?: z.core.$ZodIssue[] } = {},
  ) {
    super(message);
    this.name = "GarminError";
  }
}

export interface BearerToken {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

/** Abstracts where the bearer token lives (memory in scripts, the Durable Object in the Worker). */
export interface TokenStore {
  get(): Promise<BearerToken | undefined>;
  set(token: BearerToken): Promise<void>;
}

export class MemoryTokenStore implements TokenStore {
  #token?: BearerToken;
  async get() {
    return this.#token;
  }
  async set(t: BearerToken) {
    this.#token = t;
  }
}

export interface GarminClientOptions {
  /** Personal API key. Not needed when `tokenProvider` is given. */
  apiKey?: string;
  /**
   * Supplies bearer tokens instead of exchanging `apiKey` here (the Worker delegates to the vault
   * Durable Object, which single-flights the exchange). `force` asks for a fresh exchange.
   */
  tokenProvider?: (force: boolean) => Promise<BearerToken>;
  region?: GarminRegion;
  tokenStore?: TokenStore;
  fetch?: typeof fetch;
  /** Re-exchange when fewer than this many ms remain. Default 10 minutes. */
  refreshSkewMs?: number;
  /** Throw on schema mismatch (tests) instead of returning the loosely parsed body. Default false. */
  strict?: boolean;
  onSchemaMismatch?: (endpoint: EndpointKey, issues: z.core.$ZodIssue[]) => void;
}

/** The typed surface the rest of the app depends on. */
export interface GarminApi {
  get<K extends EndpointKey>(key: K, params: ParamsOf<K>): Promise<ResponseOf<K>>;
  getRaw(key: EndpointKey, params: unknown): Promise<unknown>;
  downloadActivityFit(activityId: number): Promise<ArrayBuffer>;
}

const TokenResponse = z.union([
  z.string(),
  z.looseObject({
    access_token: z.string().optional(),
    accessToken: z.string().optional(),
    token: z.string().optional(),
    expires_in: z.number().optional(),
    expiresIn: z.number().optional(),
  }),
]);

/** Reads `exp` from a JWT without verifying it (Garmin verifies; we only need the expiry). */
export function jwtExpiryMs(jwt: string): number | undefined {
  const part = jwt.split(".")[1];
  if (!part) return undefined;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof json.exp === "number" ? json.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

export function parseTokenResponse(body: unknown, now = Date.now()): BearerToken {
  const parsed = TokenResponse.parse(body);
  const accessToken =
    typeof parsed === "string" ? parsed : (parsed.access_token ?? parsed.accessToken ?? parsed.token);
  if (!accessToken) throw new GarminError("KEY_INVALID", "Token exchange returned no access token");
  const expiresIn = typeof parsed === "string" ? undefined : (parsed.expires_in ?? parsed.expiresIn);
  const expiresAt = jwtExpiryMs(accessToken) ?? (expiresIn ? now + expiresIn * 1000 : now + 23 * 3600_000);
  return { accessToken, expiresAt };
}

export class GarminClient implements GarminApi {
  readonly #opts: Required<Omit<GarminClientOptions, "onSchemaMismatch" | "tokenProvider" | "apiKey">> &
    Pick<GarminClientOptions, "onSchemaMismatch" | "tokenProvider" | "apiKey">;
  #inflight?: Promise<BearerToken>;

  constructor(opts: GarminClientOptions) {
    this.#opts = {
      region: "com",
      tokenStore: new MemoryTokenStore(),
      fetch: globalThis.fetch.bind(globalThis),
      refreshSkewMs: 10 * 60_000,
      strict: false,
      // Drop undefined so an explicit `fetch: undefined` doesn't override the default.
      ...(Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) as GarminClientOptions),
    };
  }

  async get<K extends EndpointKey>(key: K, params: ParamsOf<K>): Promise<ResponseOf<K>> {
    const def = endpoints[key];
    const p = (def.params as z.ZodType).safeParse(params);
    if (!p.success) throw new GarminError("BAD_PARAMS", z.prettifyError(p.error), { endpoint: key, issues: p.error.issues });
    const data = p.data as Record<string, unknown>;
    if (def.range) {
      const from = String(data[def.range.from]);
      const to = String(data[def.range.to]);
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      if (days < 1) throw new GarminError("BAD_PARAMS", `${def.range.to} is before ${def.range.from}`, { endpoint: key });
      if (days > def.range.maxDays)
        throw new GarminError("BAD_PARAMS", `Range is ${days} days; ${key} allows at most ${def.range.maxDays}`, { endpoint: key });
    }
    const { path, query } = buildRequest(key, data);
    const body = await this.#request(key, path, query);
    const r = (def.response as z.ZodType).safeParse(body);
    if (r.success) return r.data as ResponseOf<K>;
    this.#opts.onSchemaMismatch?.(key, r.error.issues);
    if (this.#opts.strict)
      throw new GarminError("SCHEMA_MISMATCH", z.prettifyError(r.error), { endpoint: key, issues: r.error.issues });
    return body as ResponseOf<K>;
  }

  async getRaw(key: EndpointKey, params: unknown): Promise<unknown> {
    const p = (endpoints[key].params as z.ZodType).parse(params) as Record<string, unknown>;
    const { path, query } = buildRequest(key, p);
    return this.#request(key, path, query);
  }

  async downloadActivityFit(activityId: number): Promise<ArrayBuffer> {
    const res = await this.#send(ACTIVITY_FIT_PATH(activityId), "activity.fit", "application/zip, application/x-zip-compressed, application/octet-stream");
    return res.arrayBuffer();
  }

  async #request(endpoint: string, path: string, query?: Record<string, unknown>): Promise<unknown> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null) continue;
      // Array params repeat the key (`sport=RUNNING&sport=CYCLING`), as the spec requires.
      for (const item of Array.isArray(v) ? v : [v]) qs.append(k, String(item));
    }
    const res = await this.#send(path + (qs.size ? `?${qs}` : ""), endpoint);
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  async #send(pathAndQuery: string, endpoint?: string, accept = "application/json", retried = false): Promise<Response> {
    const token = await this.bearer();
    // Garmin answers 406 when Accept doesn't match what the endpoint produces.
    const res = await this.#opts.fetch(baseUrl(this.#opts.region) + pathAndQuery, {
      headers: { Authorization: `Bearer ${token.accessToken}`, Accept: accept },
    });
    if (res.ok) return res;
    if (res.status === 401 && !retried) {
      await this.bearer(true);
      return this.#send(pathAndQuery, endpoint, accept, true);
    }
    throw await toError(res, endpoint);
  }

  /** Current bearer token; exchanges the API key when missing, near expiry, or `force`. Single-flight. */
  async bearer(force = false): Promise<BearerToken> {
    if (this.#opts.tokenProvider) return this.#opts.tokenProvider(force);
    if (!force) {
      const cur = await this.#opts.tokenStore.get();
      if (cur && cur.expiresAt - Date.now() > this.#opts.refreshSkewMs) return cur;
    }
    this.#inflight ??= this.#exchange().finally(() => (this.#inflight = undefined));
    return this.#inflight;
  }

  async #exchange(): Promise<BearerToken> {
    if (!this.#opts.apiKey) throw new GarminError("KEY_INVALID", "No Garmin Personal API key is configured");
    const res = await this.#opts.fetch(baseUrl(this.#opts.region) + TOKEN_EXCHANGE_PATH, {
      method: "POST",
      // Garmin answers 406 to `Accept: application/json` here; the token comes back as text/plain.
      headers: { Authorization: `ApiKey ${this.#opts.apiKey}`, Accept: "*/*" },
    });
    if (res.status === 401 || res.status === 403)
      throw new GarminError("KEY_INVALID", "Garmin rejected the Personal API key; create a new one in Garmin Connect", { status: res.status });
    if (!res.ok) throw await toError(res, "token");
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      body = text.trim();
    }
    const token = parseTokenResponse(body);
    await this.#opts.tokenStore.set(token);
    return token;
  }
}

async function toError(res: Response, endpoint?: string): Promise<GarminError> {
  const status = res.status;
  if (status === 429) {
    const ra = Number(res.headers.get("retry-after"));
    // No Retry-After: leave it undefined so the vault applies its own doubling backoff (15 min → 6 h).
    return new GarminError("RATE_LIMITED", "Garmin rate limit hit; do not retry before retryAfterSec", {
      status,
      endpoint,
      ...(Number.isFinite(ra) && ra > 0 ? { retryAfterSec: ra } : {}),
    });
  }
  if (status === 401 || status === 403) return new GarminError("KEY_INVALID", "Garmin rejected the bearer token", { status, endpoint });
  if (status === 404) return new GarminError("NOT_FOUND", "Not found", { status, endpoint });
  return new GarminError("BACKEND_UNAVAILABLE", `Garmin returned HTTP ${status}`, { status, endpoint });
}
