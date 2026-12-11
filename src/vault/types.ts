import type { BearerToken } from "../garmin/client.ts";

export type HealthState = "unconfigured" | "healthy" | "degraded" | "key_invalid" | "key_expired";

export interface VaultStatus {
  state: HealthState;
  /** Epoch ms the Personal API key expires (as entered in /admin), if known. */
  keyExpiresAt: number | null;
  keyUpdatedAt: number | null;
  /** Days until key expiry; null when unknown. */
  keyExpiresInDays: number | null;
  /** True when the key expires within 14 days. */
  keyExpiringSoon: boolean;
  lastSuccessAt: number | null;
  lastErrorAt: number | null;
  lastErrorCode: string | null;
  /** Epoch ms before which no Garmin call may be made (after a 429). */
  rateLimitedUntil: number | null;
  cacheEntries: number;
  oldestCacheEntryAt: number | null;
}

/** Outcome of an upstream call, reported back to the vault for health tracking. */
export interface CallOutcome {
  ok: boolean;
  code?: string;
  status?: number;
  retryAfterSec?: number;
}

/**
 * RPC surface of the GarminVault Durable Object (one instance, `idFromName("garmin")`).
 * Everything the MCP side needs goes through this interface so tools can be tested with a fake.
 */
export interface VaultApi {
  /** Bearer token for the Personal API; exchanges the stored key (single-flight) when missing/near expiry or `force`. */
  bearer(force: boolean): Promise<BearerToken>;
  status(): Promise<VaultStatus>;
  report(outcome: CallOutcome): Promise<void>;
  cacheGet(key: string): Promise<{ value: unknown; storedAt: number } | null>;
  cachePut(key: string, value: unknown, ttlMs: number): Promise<void>;
  cacheClear(): Promise<number>;
  /** Admin: store a new key (encrypted). `expiresAt` epoch ms or null. Clears token + health. */
  setKey(apiKey: string, expiresAt: number | null): Promise<void>;
  /** Admin: delete key, token and cache. */
  wipe(): Promise<void>;
  /** Cron: expiry check, cache GC. */
  maintenance(): Promise<void>;
}
