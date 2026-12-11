# Agent notes

## ui-sdk

The MCP Apps UI uses ui-sdk for Web Components (`@ui-sdk/web`, `@ui-sdk/core`). Importing a component's entry registers its tags, for example `import "@ui-sdk/web/dialog"`.

- Before using ui-sdk, follow the `ui-sdk` skill if it's installed (`.claude/skills/ui-sdk`).
- Read `node_modules/@ui-sdk/web/docs/llms.txt`.
- To build a new component, also search `node_modules/@ui-sdk/web/docs/core.md` by heading, and read `rendering.md` next to it.

## Garmin API types

- `src/garmin/schemas/generated.ts` is generated from Garmin's official OpenAPI spec (`spec/garmin-personal-api.openapi.json`) by `npm run gen:schemas`. Don't edit it; where the live API differs from the spec, add a patch in `scripts/gen-schemas.ts`.
- `src/garmin/endpoints.ts` maps friendly keys to spec paths. Params use the spec's names (`calendarDate`, `fromDate`, …).
- Check against the live API with `GARMIN_KEY=… npm run validate -- --record`. It fails on parse errors and on any key the schemas don't type. Then `npm run fixtures:redact` refreshes the committed shape-only fixtures in `tests/fixtures/redacted/`. Raw responses stay in the gitignored `tests/fixtures/raw/`; never print or commit them.
- The token exchange must send `Accept: */*`, and the FIT download a zip Accept header; Garmin returns 406 otherwise.
