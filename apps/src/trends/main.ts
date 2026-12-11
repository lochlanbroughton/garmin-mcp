import "../shared/styles.css";
import "@ui-sdk/web/segmented-control";
import "../shared/garmin-chart.ts";
import { connectGarmin } from "../shared/bridge.ts";

const root = document.getElementById("app")!;
root.innerHTML = `<garmin-chart></garmin-chart>`;
const chart = root.querySelector("garmin-chart")!;
chart.config = { label: "test", x: "number", series: [{ label: "a", color: "--series-1" }] };
chart.data = [[1, 2, 3], [3, 1, 2]];
void connectGarmin("garmin-trends", { onToolResult: () => {} });
