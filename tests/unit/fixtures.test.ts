import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { endpoints, type EndpointKey } from "../../src/garmin/endpoints.ts";
import { undeclaredKeys } from "../../scripts/lib/undeclared.ts";

/**
 * Shape-only fixtures recorded from the live API (`npm run validate -- --record && npm run fixtures:redact`).
 * Each must parse and every key Garmin returned must be typed. Files named `key~N.json` are extra samples.
 */
const dir = new URL("../fixtures/redacted/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));

describe("recorded Garmin responses", () => {
  it("covers every endpoint", () => {
    const keys = new Set(files.map((f) => f.replace(/(~\d+)?\.json$/, "")));
    expect([...Object.keys(endpoints)].filter((k) => !keys.has(k))).toEqual([]);
  });

  it.each(files)("%s parses with every key typed", (file) => {
    const key = file.replace(/(~\d+)?\.json$/, "") as EndpointKey;
    const schema = endpoints[key].response as z.ZodType;
    const body = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    const r = schema.safeParse(body);
    expect(r.success ? [] : r.error.issues).toEqual([]);
    expect(undeclaredKeys(schema, body)).toEqual([]);
  });
});

describe("undeclaredKeys", () => {
  it("reports keys a loose schema lets through", () => {
    const schema = endpoints["hrv.range"].response as z.ZodType;
    expect(undeclaredKeys(schema, { hrvSummaries: [{ lastNightAvg: 1, surprise: 2 }], extra: true })).toEqual([
      "$.extra",
      "$.hrvSummaries[].surprise",
    ]);
  });
});
