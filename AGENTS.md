# Agent notes

## ui-sdk

The MCP Apps UI uses ui-sdk for Web Components (`@ui-sdk/web`, `@ui-sdk/core`). Importing a component's entry registers its tags, for example `import "@ui-sdk/web/dialog"`.

- Before using ui-sdk, follow the `ui-sdk` skill if it's installed (`.claude/skills/ui-sdk`).
- Read `node_modules/@ui-sdk/web/docs/llms.txt`.
- To build a new component, also search `node_modules/@ui-sdk/web/docs/core.md` by heading, and read `rendering.md` next to it.
