import { DurableObject } from "cloudflare:workers";
import { GarminClient, GarminError, type BearerToken, type GarminErrorCode } from "../garmin/client.ts";
import type { Env } from "../env.ts";
import { decryptString, encryptString, importVaultKey, KEY_VERSION, type Sealed } from "./crypto.ts";
import type { CallOutcome, HealthState, VaultApi, VaultStatus } from "./types.ts";

const MIN = 60_000;
const DAY = 86_400_000;
/** Reuse a bearer token until this long before it expires. */
export const TOKEN_SKEW_MS = 10 * MIN;
export const EXPIRY_WARNING_MS = 14 * DAY;
export const BACKOFF_START_MS = 15 * MIN;
export const BACKOFF_MAX_MS = 6 * 60 * MIN;
export const FAILURE_WINDOW_MS = 10 * MIN;
export const DEGRADED_AFTER_FAILURES = 3;
/** DO SQLite rows max out at 2 MB; leave headroom. */
export const MAX_CACHE_VALUE_CHARS = 1_500_000;
const MAX_API_KEY_CHARS = 8192;

/** Extra RPC surface used by /authorize and /admin (login lockout, TOTP replay protection). */
export interface VaultAuthApi {
  /** ms until `bucket` unlocks (0 = not locked): `limit` failures within `windowMs` lock it. */
  lockoutCheck(bucket: string, limit: number, windowMs: number): Promise<number>;
  /** Records a failed attempt; returns ms locked (0 if still under the limit). */
  lockoutFail(bucket: string, limit: number, windowMs: number): Promise<number>;
  lockoutClear(bucket: string): Promise<void>;
  /** Accepts a TOTP time step once: returns false if this step (or a later one) was already used. */
  consumeTotpStep(step: number): Promise<boolean>;
}

export type VaultStub = VaultApi & VaultAuthApi;

/** The single vault instance. RPC return types are plain data, so the cast is sound. */
export function vaultFor(env: Env): VaultStub {
  return env.GARMIN_VAULT.get(env.GARMIN_VAULT.idFromName("garmin")) as unknown as VaultStub;
}

// ---------- pure health logic (unit-tested) ----------

export interface HealthRow {
  state: HealthState;
  last_success_at: number | null;
  last_error_at: number | null;
  last_error_code: string | null;
  rate_limited_until: number | null;
  backoff_ms: number;
  /** Epoch ms of recent BACKEND_UNAVAILABLE failures (within FAILURE_WINDOW_MS). */
  failures: number[];
}

export const initialHealth = (): HealthRow => ({
  state: "healthy",
  last_success_at: null,
  last_error_at: null,
  last_error_code: null,
  rate_limited_until: null,
  backoff_ms: 0,
  failures: [],
});

/** Applies an upstream call outcome to the stored health. */
export function applyOutcome(h: HealthRow, o: CallOutcome, now: number): HealthRow {
  const next: HealthRow = { ...h, failures: h.failures.filter((t) => now - t < FAILURE_WINDOW_MS) };
  if (o.ok) {
    next.last_success_at = now;
    next.backoff_ms = 0;
    next.failures = [];
    if (next.rate_limited_until !== null && next.rate_limited_until <= now) next.rate_limited_until = null;
    // A successful call proves the key works: clears key_invalid and degraded. key_expired is date-driven.
    if (next.state !== "key_expired") next.state = "healthy";
    return next;
  }
  const code = o.code ?? "BACKEND_UNAVAILABLE";
  switch (code) {
    case "RATE_LIMITED": {
      let waitMs: number;
      if (o.retryAfterSec && o.retryAfterSec > 0) {
        waitMs = o.retryAfterSec * 1000;
      } else {
        waitMs = h.backoff_ms > 0 ? Math.min(h.backoff_ms * 2, BACKOFF_MAX_MS) : BACKOFF_START_MS;
        next.backoff_ms = waitMs;
      }
      next.rate_limited_until = Math.max(now + waitMs, h.rate_limited_until ?? 0);
      break;
    }
    case "BACKEND_UNAVAILABLE":
      next.failures = [...next.failures, now].slice(-20);
      if (next.failures.length >= DEGRADED_AFTER_FAILURES && next.state === "healthy") next.state = "degraded";
      break;
    case "KEY_INVALID":
      next.state = "key_invalid";
      break;
    case "KEY_EXPIRED":
      next.state = "key_expired";
      break;
    default:
      // NOT_FOUND / BAD_PARAMS / SCHEMA_MISMATCH say nothing about upstream health.
      return h;
  }
  next.last_error_at = now;
  next.last_error_code = code;
  return next;
}

/** The state shown to callers, given the stored state and the key's metadata. */
export function effectiveState(stored: HealthState, hasKey: boolean, keyExpiresAt: number | null, now: number): HealthState {
  if (!hasKey) return "unconfigured";
  if (keyExpiresAt !== null && keyExpiresAt <= now) return "key_expired";
  if (stored === "key_expired") return "healthy"; // expiry was moved forward (new key uploaded)
  if (stored === "unconfigured") return "healthy";
  return stored;
}

export function expiryInfo(keyExpiresAt: number | null, now: number) {
  if (keyExpiresAt === null) return { keyExpiresInDays: null, keyExpiringSoon: false };
  const ms = keyExpiresAt - now;
  return { keyExpiresInDays: Math.max(0, Math.floor(ms / DAY)), keyExpiringSoon: ms > 0 && ms <= EXPIRY_WARNING_MS };
}

/** Failed-attempt lockout: returns ms until unlocked given recent failure times. */
export function lockoutRemaining(failures: number[], limit: number, windowMs: number, now: number): number {
  const recent = failures.filter((t) => now - t < windowMs).sort((a, b) => a - b);
  if (recent.length < limit) return 0;
  // Unlocks when enough failures age out to drop below the limit.
  const pivot = recent[recent.length - limit]!;
  return Math.max(0, pivot + windowMs - now);
}

/** Error thrown from bearer(): the code prefixes the message so it survives Workers RPC (which drops custom fields). */
function vaultError(code: GarminErrorCode, message: string, details: ConstructorParameters<typeof GarminError>[2] = {}) {
  return new GarminError(code, `${code}: ${message}`, details);
}

// ---------- the Durable Object ----------

type Row = Record<string, SqlStorageValue>;

export class GarminVault extends DurableObject<Env> implements VaultApi, VaultAuthApi {
  readonly #sql: SqlStorage;
  #inflight?: Promise<BearerToken>;
  #token?: BearerToken;
  #cryptoKey?: Promise<CryptoKey>;
  /** Bumped by setKey/wipe so an in-flight exchange with the old key doesn't persist its token. */
  #generation = 0;
  #seedChecked = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    void ctx.blockConcurrencyWhile(async () => this.#migrate());
  }

  #migrate() {
    const stmts = [
      `CREATE TABLE IF NOT EXISTS credentials (id INTEGER PRIMARY KEY CHECK (id = 1), ciphertext TEXT NOT NULL, iv TEXT NOT NULL,
        key_version INTEGER NOT NULL, key_expires_at INTEGER, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS token (id INTEGER PRIMARY KEY CHECK (id = 1), ciphertext TEXT NOT NULL, iv TEXT NOT NULL,
        key_version INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS health (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL, last_success_at INTEGER,
        last_error_at INTEGER, last_error_code TEXT, rate_limited_until INTEGER, backoff_ms INTEGER NOT NULL DEFAULT 0,
        failures TEXT NOT NULL DEFAULT '[]', last_totp_step INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, stored_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS cache_expires ON cache (expires_at)`,
      `CREATE TABLE IF NOT EXISTS lockout (bucket TEXT PRIMARY KEY, failures TEXT NOT NULL)`,
    ];
    for (const s of stmts) this.#sql.exec(s);
    this.#sql.exec(`INSERT OR IGNORE INTO health (id, state) VALUES (1, 'healthy')`);
  }

  /** Overridable in tests to inject a fake fetch. */
  protected garminClient(apiKey: string): GarminClient {
    return new GarminClient({ apiKey, region: this.env.GARMIN_REGION });
  }

  #rows<T extends Row>(q: string, ...b: unknown[]): T[] {
    return this.#sql.exec<T>(q, ...b).toArray();
  }

  #key(): Promise<CryptoKey> {
    this.#cryptoKey ??= importVaultKey(this.env.VAULT_ENC_KEY).catch((e) => {
      this.#cryptoKey = undefined;
      throw e;
    });
    return this.#cryptoKey;
  }

  #health(): HealthRow & { last_totp_step: number } {
    const r = this.#rows<Row>(`SELECT * FROM health WHERE id = 1`)[0];
    if (!r) return { ...initialHealth(), last_totp_step: 0 };
    let failures: number[] = [];
    try {
      failures = JSON.parse(String(r.failures ?? "[]"));
    } catch {}
    return {
      state: r.state as HealthState,
      last_success_at: (r.last_success_at as number | null) ?? null,
      last_error_at: (r.last_error_at as number | null) ?? null,
      last_error_code: (r.last_error_code as string | null) ?? null,
      rate_limited_until: (r.rate_limited_until as number | null) ?? null,
      backoff_ms: Number(r.backoff_ms ?? 0),
      failures,
      last_totp_step: Number(r.last_totp_step ?? 0),
    };
  }

  #saveHealth(h: HealthRow) {
    this.#sql.exec(
      `UPDATE health SET state = ?, last_success_at = ?, last_error_at = ?, last_error_code = ?, rate_limited_until = ?,
        backoff_ms = ?, failures = ? WHERE id = 1`,
      h.state,
      h.last_success_at,
      h.last_error_at,
      h.last_error_code,
      h.rate_limited_until,
      h.backoff_ms,
      JSON.stringify(h.failures),
    );
  }

  #credentials(): (Sealed & { keyExpiresAt: number | null; updatedAt: number }) | null {
    const r = this.#rows<Row>(`SELECT * FROM credentials WHERE id = 1`)[0];
    if (!r) return null;
    return {
      ciphertext: String(r.ciphertext),
      iv: String(r.iv),
      keyVersion: Number(r.key_version),
      keyExpiresAt: (r.key_expires_at as number | null) ?? null,
      updatedAt: Number(r.updated_at),
    };
  }

  /** Dev convenience: seed from the GARMIN_KEY secret when nothing has been uploaded. */
  async #seedFromEnv() {
    if (this.#seedChecked) return;
    this.#seedChecked = true;
    if (!this.env.GARMIN_KEY || this.#credentials()) return;
    await this.#storeKey(this.env.GARMIN_KEY, null);
  }

  async #storeKey(apiKey: string, expiresAt: number | null) {
    const sealed = await encryptString(await this.#key(), apiKey, "credentials");
    this.#sql.exec(
      `INSERT OR REPLACE INTO credentials (id, ciphertext, iv, key_version, key_expires_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)`,
      sealed.ciphertext,
      sealed.iv,
      sealed.keyVersion,
      expiresAt,
      Date.now(),
    );
  }

  #resetToken() {
    this.#generation++;
    this.#token = undefined;
    this.#inflight = undefined;
    this.#sql.exec(`DELETE FROM token`);
  }

  // ----- VaultApi -----

  async bearer(force: boolean): Promise<BearerToken> {
    await this.#seedFromEnv();
    const now = Date.now();
    const creds = this.#credentials();
    if (!creds) throw vaultError("KEY_INVALID", "No Garmin Personal API key is configured. Upload one at /admin.");
    if (creds.keyExpiresAt !== null && creds.keyExpiresAt <= now)
      throw vaultError("KEY_EXPIRED", "The Garmin Personal API key has expired. Create a new one and upload it at /admin.");
    const health = this.#health();
    if (!force && health.state === "key_invalid")
      throw vaultError("KEY_INVALID", "Garmin rejected the Personal API key. Upload a new one at /admin.");
    if (health.rate_limited_until && health.rate_limited_until > now)
      throw vaultError("RATE_LIMITED", "Garmin rate limit in effect", {
        retryAfterSec: Math.ceil((health.rate_limited_until - now) / 1000),
      });

    if (!force) {
      const cur = this.#token ?? (await this.#loadToken());
      if (cur && cur.expiresAt - now > TOKEN_SKEW_MS) return cur;
    }
    this.#inflight ??= this.#exchange(creds).finally(() => (this.#inflight = undefined));
    return this.#inflight;
  }

  async #loadToken(): Promise<BearerToken | undefined> {
    const r = this.#rows<Row>(`SELECT * FROM token WHERE id = 1`)[0];
    if (!r) return undefined;
    try {
      const accessToken = await decryptString(
        await this.#key(),
        { ciphertext: String(r.ciphertext), iv: String(r.iv), keyVersion: Number(r.key_version) },
        "token",
      );
      this.#token = { accessToken, expiresAt: Number(r.expires_at) };
      return this.#token;
    } catch {
      this.#sql.exec(`DELETE FROM token`);
      return undefined;
    }
  }

  async #exchange(creds: Sealed): Promise<BearerToken> {
    const gen = this.#generation;
    const apiKey = await decryptString(await this.#key(), creds, "credentials");
    let token: BearerToken;
    try {
      token = await this.garminClient(apiKey).bearer(true);
    } catch (e) {
      const err = e instanceof GarminError ? e : new GarminError("BACKEND_UNAVAILABLE", "Token exchange failed");
      if (gen === this.#generation)
        this.#saveHealth(applyOutcome(this.#health(), { ok: false, code: err.code, status: err.details.status, retryAfterSec: err.details.retryAfterSec }, Date.now()));
      throw vaultError(err.code, err.message.startsWith(err.code) ? err.message.slice(err.code.length + 2) : err.message, err.details);
    }
    if (gen !== this.#generation) return token; // key changed mid-flight: hand it out, don't persist
    const sealed = await encryptString(await this.#key(), token.accessToken, "token");
    this.#sql.exec(
      `INSERT OR REPLACE INTO token (id, ciphertext, iv, key_version, expires_at) VALUES (1, ?, ?, ?, ?)`,
      sealed.ciphertext,
      sealed.iv,
      sealed.keyVersion,
      token.expiresAt,
    );
    this.#token = token;
    // A successful exchange proves the key: clear key_invalid.
    const h = this.#health();
    if (h.state === "key_invalid") this.#saveHealth({ ...h, state: "healthy" });
    return token;
  }

  async status(): Promise<VaultStatus> {
    try {
      await this.#seedFromEnv();
    } catch {
      // Missing VAULT_ENC_KEY: report unconfigured rather than failing the status call.
    }
    const now = Date.now();
    const creds = this.#credentials();
    const h = this.#health();
    const cache = this.#rows<Row>(`SELECT COUNT(*) AS n, MIN(stored_at) AS oldest FROM cache WHERE expires_at > ?`, now)[0];
    const keyExpiresAt = creds?.keyExpiresAt ?? null;
    return {
      state: effectiveState(h.state, !!creds, keyExpiresAt, now),
      keyExpiresAt,
      keyUpdatedAt: creds?.updatedAt ?? null,
      ...expiryInfo(keyExpiresAt, now),
      lastSuccessAt: h.last_success_at,
      lastErrorAt: h.last_error_at,
      lastErrorCode: h.last_error_code,
      rateLimitedUntil: h.rate_limited_until !== null && h.rate_limited_until > now ? h.rate_limited_until : null,
      cacheEntries: Number(cache?.n ?? 0),
      oldestCacheEntryAt: (cache?.oldest as number | null) ?? null,
    };
  }

  async report(outcome: CallOutcome): Promise<void> {
    this.#saveHealth(applyOutcome(this.#health(), outcome, Date.now()));
  }

  async cacheGet(key: string): Promise<{ value: unknown; storedAt: number } | null> {
    const r = this.#rows<Row>(`SELECT value, stored_at FROM cache WHERE key = ? AND expires_at > ?`, key, Date.now())[0];
    if (!r) return null;
    try {
      return { value: JSON.parse(String(r.value)), storedAt: Number(r.stored_at) };
    } catch {
      this.#sql.exec(`DELETE FROM cache WHERE key = ?`, key);
      return null;
    }
  }

  async cachePut(key: string, value: unknown, ttlMs: number): Promise<void> {
    if (!(ttlMs > 0) || value === undefined) return;
    const json = JSON.stringify(value);
    if (json === undefined || json.length > MAX_CACHE_VALUE_CHARS) return;
    const now = Date.now();
    this.#sql.exec(`INSERT OR REPLACE INTO cache (key, value, stored_at, expires_at) VALUES (?, ?, ?, ?)`, key, json, now, now + ttlMs);
  }

  async cacheClear(): Promise<number> {
    const n = Number(this.#rows<Row>(`SELECT COUNT(*) AS n FROM cache`)[0]?.n ?? 0);
    this.#sql.exec(`DELETE FROM cache`);
    return n;
  }

  async setKey(apiKey: string, expiresAt: number | null): Promise<void> {
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if (!key || key.length > MAX_API_KEY_CHARS || /\s/.test(key)) throw new Error("Invalid API key format");
    if (expiresAt !== null && !(Number.isFinite(expiresAt) && expiresAt > 0)) throw new Error("Invalid expiry");
    await this.#storeKey(key, expiresAt);
    this.#seedChecked = true;
    this.#resetToken();
    this.#saveHealth(initialHealth());
  }

  async wipe(): Promise<void> {
    this.#sql.exec(`DELETE FROM credentials`);
    this.#sql.exec(`DELETE FROM cache`);
    this.#resetToken();
    this.#saveHealth(initialHealth());
    this.#seedChecked = true; // don't re-seed from GARMIN_KEY in this instance's lifetime
  }

  async maintenance(): Promise<void> {
    const now = Date.now();
    this.#sql.exec(`DELETE FROM cache WHERE expires_at <= ?`, now);
    this.#sql.exec(`DELETE FROM token WHERE expires_at <= ?`, now);
    if (this.#token && this.#token.expiresAt <= now) this.#token = undefined;
    const h = this.#health();
    const creds = this.#credentials();
    const next: HealthRow = { ...h, failures: h.failures.filter((t) => now - t < FAILURE_WINDOW_MS) };
    if (next.rate_limited_until !== null && next.rate_limited_until <= now) next.rate_limited_until = null;
    if (creds?.keyExpiresAt != null && creds.keyExpiresAt <= now) next.state = "key_expired";
    else if (next.state === "key_expired") next.state = "healthy";
    if (next.state === "degraded" && next.failures.length < DEGRADED_AFTER_FAILURES) next.state = "healthy";
    this.#saveHealth(next);
    // Stale lockout buckets.
    for (const r of this.#rows<Row>(`SELECT bucket, failures FROM lockout`)) {
      const f = parseTimes(r.failures).filter((t) => now - t < DAY);
      if (!f.length) this.#sql.exec(`DELETE FROM lockout WHERE bucket = ?`, r.bucket);
    }
  }

  // ----- VaultAuthApi -----

  #lockoutTimes(bucket: string): number[] {
    return parseTimes(this.#rows<Row>(`SELECT failures FROM lockout WHERE bucket = ?`, bucket)[0]?.failures);
  }

  async lockoutCheck(bucket: string, limit: number, windowMs: number): Promise<number> {
    return lockoutRemaining(this.#lockoutTimes(bucket), limit, windowMs, Date.now());
  }

  async lockoutFail(bucket: string, limit: number, windowMs: number): Promise<number> {
    const now = Date.now();
    const times = [...this.#lockoutTimes(bucket).filter((t) => now - t < windowMs), now].slice(-100);
    this.#sql.exec(`INSERT OR REPLACE INTO lockout (bucket, failures) VALUES (?, ?)`, bucket, JSON.stringify(times));
    return lockoutRemaining(times, limit, windowMs, now);
  }

  async lockoutClear(bucket: string): Promise<void> {
    this.#sql.exec(`DELETE FROM lockout WHERE bucket = ?`, bucket);
  }

  async consumeTotpStep(step: number): Promise<boolean> {
    if (!Number.isInteger(step) || step <= 0) return false;
    if (step <= this.#health().last_totp_step) return false;
    this.#sql.exec(`UPDATE health SET last_totp_step = ? WHERE id = 1`, step);
    return true;
  }
}

function parseTimes(v: unknown): number[] {
  try {
    const a = JSON.parse(String(v ?? "[]"));
    return Array.isArray(a) ? a.filter((x): x is number => typeof x === "number") : [];
  } catch {
    return [];
  }
}
