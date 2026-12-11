/**
 * Turns recorded responses (tests/fixtures/raw/, gitignored) into shape-only fixtures safe to commit
 * (tests/fixtures/redacted/). Keys, nesting, nulls, booleans and value types are kept; every number and
 * string is replaced, and arrays are cut to 2 items. Date and timestamp strings keep their format.
 *
 *   npm run validate -- --record && npm run fixtures:redact
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";

const RAW = "tests/fixtures/raw";
const OUT = "tests/fixtures/redacted";

const fakeString = (s: string): string => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return "2026-01-02";
  const ts = s.match(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (ts) return `2026-01-02${s[10]}03:04${ts[1] ? ":05" : ""}${ts[2] ? "." + "0".repeat(ts[2].length - 1) : ""}${ts[3] ? "Z" : ""}`;
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(s)) return s.length > 5 ? "03:04:05" : "03:04";
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return "00000000-0000-4000-8000-000000000000";
  return "x";
};

const redact = (v: unknown): unknown => {
  if (v === null || typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isInteger(v) ? 1 : 0.5;
  if (typeof v === "string") return fakeString(v);
  if (Array.isArray(v)) return v.slice(0, 2).map(redact);
  if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x)]));
  return null;
};

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let n = 0;
for (const f of readdirSync(RAW).filter((f) => f.endsWith(".json")).sort()) {
  const raw = JSON.parse(readFileSync(`${RAW}/${f}`, "utf8"));
  writeFileSync(`${OUT}/${f}`, JSON.stringify(redact(raw), null, 2) + "\n");
  n++;
}
console.log(`wrote ${n} redacted fixtures to ${OUT}/`);
