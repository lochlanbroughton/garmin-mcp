# MCP Apps

Three single-file MCP Apps: `trends` (A2), `activity` (A1) and `sleep` (A3). Built with ui-sdk Web Components and uPlot (one `<garmin-chart>` element), bridged with `@modelcontextprotocol/ext-apps`.

- **Contract:** `src/apps/contract.ts` holds the structuredContent shapes the apps read, the inputs they send, and `APPS` (resource URI, file, tools). It is shared with the server; change it in both places together.
- **Build:** `npm run build:apps` (or `npm run build:apps -- trends`) writes `apps/dist/{trends,activity,sleep}.html`. The Worker serves them from ASSETS as `ui://garmin/*`.
- **Local harness:** `npm run dev:apps`, then open `http://localhost:5173/harness/index.html`. It is a minimal MCP Apps host (AppBridge) that sends a tool result and answers tool calls from synthetic fixtures in `apps/fixtures/`. Pick the app, dev or built bundle, theme and width.
- **Screenshots:** with the dev server on port 5199, `PLAYWRIGHT_PATH=… node apps/harness/shot.mjs <app> <light|dark> <dev|dist> [out.png]`.
- **Tests:** `tests/apps/*.test.ts` (jsdom; the bridge and charts are mocked).

The Personal API has no per-epoch sleep stages, so the sleep app shows stage totals and overnight HR, HRV and body battery, not a hypnogram.
