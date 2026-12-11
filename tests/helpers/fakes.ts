import { readFileSync } from "node:fs";
import type { CallOutcome, VaultApi, VaultStatus } from "../../src/vault/types.ts";
import { GarminService } from "../../src/garmin/service.ts";
import type { ServerDeps } from "../../src/server/register.ts";
import type { Env } from "../../src/env.ts";

/** In-memory VaultApi for tests. */
export class FakeVault implements VaultApi {
  cache = new Map<string, { value: unknown; storedAt: number; expiresAt: number }>();
  outcomes: CallOutcome[] = [];
  statusOverride: Partial<VaultStatus> = {};
  bearerCalls = 0;
  async bearer(_force: boolean) {
    this.bearerCalls++;
    return { accessToken: "test-token", expiresAt: Date.now() + 3600_000 };
  }
  async status(): Promise<VaultStatus> {
    return {
      state: "healthy",
      keyExpiresAt: null,
      keyUpdatedAt: null,
      keyExpiresInDays: null,
      keyExpiringSoon: false,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastErrorCode: null,
      rateLimitedUntil: null,
      cacheEntries: this.cache.size,
      oldestCacheEntryAt: null,
      ...this.statusOverride,
    };
  }
  async report(o: CallOutcome) {
    this.outcomes.push(o);
  }
  async cacheGet(key: string) {
    const e = this.cache.get(key);
    return e && e.expiresAt > Date.now() ? { value: e.value, storedAt: e.storedAt } : null;
  }
  async cachePut(key: string, value: unknown, ttlMs: number) {
    this.cache.set(key, { value, storedAt: Date.now(), expiresAt: Date.now() + ttlMs });
  }
  async cacheClear() {
    const n = this.cache.size;
    this.cache.clear();
    return n;
  }
  async setKey() {}
  async wipe() {}
  async maintenance() {}
}

/** Loads a shape-only fixture from tests/fixtures/redacted (`name` like "sleep.daily" or "activity.get~1"). */
export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/redacted/${name}.json`, import.meta.url), "utf8"));
}

export type Route = (url: URL) => unknown | Response | undefined;

/**
 * A fetch that answers Garmin paths from `routes` (first match wins; return a value to send it as JSON,
 * a Response to send as-is, or undefined to fall through). Unmatched paths are 404. Records every URL.
 */
export function fakeFetch(routes: Array<[RegExp, Route]>) {
  const calls: URL[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    for (const [re, route] of routes) {
      if (!re.test(url.pathname)) continue;
      const v = route(url);
      if (v === undefined) continue;
      if (v instanceof Response) return v;
      return new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return Object.assign(fn, { calls });
}

export function testDeps(fetchFn: typeof fetch, vault = new FakeVault(), env: Partial<Env> = {}): ServerDeps & { vault: FakeVault } {
  return {
    env: { GARMIN_REGION: "com", ...env } as Env,
    vault,
    cid: "test",
    makeService: (tool) => new GarminService(vault, { fetch: fetchFn, cid: "test", tool }),
  };
}
