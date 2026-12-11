import { z } from "zod";

type JS = {
  $ref?: string;
  $defs?: Record<string, JS>;
  type?: string | string[];
  anyOf?: JS[];
  oneOf?: JS[];
  allOf?: JS[];
  properties?: Record<string, JS>;
  additionalProperties?: JS | boolean;
  items?: JS;
};

/**
 * Loose objects let unknown keys through, so a passing parse can still hide fields the schema doesn't
 * type. This lists every object key in `value` that `schema` doesn't declare (paths only, no values).
 */
export function undeclaredKeys(schema: z.ZodType, value: unknown): string[] {
  const root = z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }) as JS;
  const out = new Set<string>();
  const deref = (s: JS): JS => (s.$ref ? deref(root.$defs?.[s.$ref.split("/").pop()!] ?? {}) : s);
  const variants = (s: JS): JS[] => {
    s = deref(s);
    const alts = s.anyOf ?? s.oneOf;
    return alts ? alts.flatMap(variants) : [s];
  };
  // A loose object becomes `additionalProperties: {}`; only a typed record (non-empty schema) declares extra keys.
  const record = (s: JS): JS | undefined =>
    typeof s.additionalProperties === "object" && Object.keys(s.additionalProperties).length ? s.additionalProperties : undefined;
  const walk = (s: JS, v: unknown, path: string) => {
    if (v === null || typeof v !== "object") return;
    for (const alt of variants(s)) {
      if (Array.isArray(v) && alt.items) {
        v.forEach((x) => walk(alt.items!, x, `${path}[]`));
        return;
      }
      if (!Array.isArray(v) && (alt.properties || record(alt))) {
        for (const [k, x] of Object.entries(v)) {
          const p = alt.properties?.[k] ?? record(alt);
          if (p) walk(p, x, `${path}.${k}`);
          else out.add(`${path}.${k}`);
        }
        return;
      }
    }
  };
  walk(root, value, "$");
  return [...out].sort();
}
