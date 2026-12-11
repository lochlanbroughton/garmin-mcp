// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { trends } from "../../apps/fixtures/index.ts";
import type { TrendsResult } from "../../src/apps/contract.ts";

type Handlers = { onToolResult: (result: unknown, toolName?: string) => void };
const bridge = vi.hoisted(() => ({
  handlers: null as Handlers | null,
  call: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
  context: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
}));

vi.mock("../../apps/src/shared/bridge.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../apps/src/shared/bridge.ts")>();
  const { vi } = await import("vitest");
  bridge.call = vi.fn();
  bridge.context = vi.fn();
  return {
    readResult: real.readResult,
    connectGarmin: async (_name: string, handlers: Handlers) => {
      bridge.handlers = handlers;
      return { app: {}, call: bridge.call, context: bridge.context };
    },
  };
});

vi.mock("../../apps/src/shared/garmin-chart.ts", () => {
  class StubChart extends HTMLElement {
    config: unknown = null;
    data: unknown = null;
  }
  if (!customElements.get("garmin-chart")) customElements.define("garmin-chart", StubChart);
  return { GarminChart: StubChart };
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const ok = (data: unknown) => ({ ok: true, data });

function stubJsdom() {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const attach = HTMLElement.prototype.attachInternals;
  HTMLElement.prototype.attachInternals = function () {
    const internals = attach.call(this) as ElementInternals & Record<string, unknown>;
    internals.setFormValue ??= () => {};
    internals.setValidity ??= () => {};
    internals.checkValidity ??= () => true;
    internals.reportValidity ??= () => true;
    if (!internals.states) Object.defineProperty(internals, "states", { value: new Set() });
    return internals;
  };
}

function sendInitial(result: unknown) {
  bridge.handlers!.onToolResult(result, "garmin_trends_get");
}
const app = () => document.getElementById("app")!;
const radio = (name: string) =>
  [...app().querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => r.textContent?.trim() === name)!;

beforeAll(async () => {
  stubJsdom();
  document.body.innerHTML = `<main id="app"></main>`;
  await import("../../apps/src/trends/main.ts");
  await tick();
});

afterEach(() => {
  bridge.call.mockReset();
  bridge.context.mockReset();
});

describe("trends app", () => {
  it("names the range control and its options", async () => {
    sendInitial({ structuredContent: trends({ preset: "last_30_days" }) });
    await tick();
    const group = app().querySelector("ui-segmented-control")!;
    expect(group.getAttribute("aria-label")).toBe("Range");
    expect(group.getAttribute("role")).toBe("radiogroup");
    expect(["7 days", "30 days", "90 days"].map((n) => radio(n)?.getAttribute("role"))).toEqual(["radio", "radio", "radio"]);
    expect(radio("30 days").getAttribute("aria-checked")).toBe("true");
    expect(app().querySelector("button")?.textContent).toBe("Table view");
    expect(app().querySelector("button")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("renders tiles, five charts with sessions as markers, and the date range", async () => {
    const data = trends({ preset: "last_30_days" });
    sendInitial({ structuredContent: data });
    await tick();
    expect(app().querySelector("[data-range-text]")?.textContent).toContain("30 days");
    expect(app().querySelectorAll(".tile")).toHaveLength(4);
    const charts = [...app().querySelectorAll<HTMLElement & { config: { syncKey: string; x: string; markers: unknown[]; label: string } }>("garmin-chart")];
    expect(charts).toHaveLength(5);
    for (const c of charts) {
      expect(c.config.syncKey).toBe("trends");
      expect(c.config.x).toBe("time");
      expect(c.config.label).toBeTruthy();
    }
    const days = new Set(data.hard_sessions!.map((s) => s.date));
    expect(charts[0]!.config.markers).toHaveLength(days.size);
  });

  it("keeps gaps as null in chart data", async () => {
    const data = trends({ preset: "last_30_days" });
    data.rows[3]!.hrv_ms = null;
    sendInitial({ structuredContent: data });
    await tick();
    const hrv = app().querySelector<HTMLElement & { data: (number | null)[][] }>('garmin-chart[data-chart="hrv"]')!;
    expect(hrv.data[3]![3]).toBeNull();
  });

  it("switches range with the arrow keys, calls the tool and updates model context", async () => {
    sendInitial({ structuredContent: trends({ preset: "last_30_days" }) });
    await tick();
    bridge.call.mockImplementation(async (_n: string, args: { preset: "last_7_days" | "last_90_days" }) => ok(trends(args)));
    const thirty = radio("30 days");
    thirty.focus();
    thirty.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    await tick(10);
    expect(bridge.call).toHaveBeenCalledWith("garmin_trends_get", { preset: "last_7_days" });
    expect(radio("7 days").getAttribute("aria-checked")).toBe("true");
    expect(app().querySelector("[data-range-text]")?.textContent).toContain("7 days");
    expect(bridge.context).toHaveBeenCalledWith(
      "User is viewing 2026-12-05 to 2026-12-11 (7 days) in the trends dashboard",
      { start_date: "2026-12-05", end_date: "2026-12-11", days: 7 },
    );

    const seven = radio("7 days");
    seven.focus();
    seven.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await tick(10);
    expect(bridge.call).toHaveBeenLastCalledWith("garmin_trends_get", { preset: "last_30_days" });
  });

  it("loads 30 days itself when opened from garmin_daily_overview", async () => {
    bridge.call.mockResolvedValue(ok(trends({ preset: "last_30_days" })));
    bridge.handlers!.onToolResult({ structuredContent: { date: "2026-12-11", flags: [] } }, "garmin_daily_overview");
    await tick(10);
    expect(bridge.call).toHaveBeenCalledWith("garmin_trends_get", { preset: "last_30_days" });
    expect(bridge.context).not.toHaveBeenCalled();
    expect(app().querySelectorAll("garmin-chart")).toHaveLength(5);
  });

  it("renders the 7 rows garmin_daily_overview sends, without calling the tool", async () => {
    const rows = trends({ preset: "last_7_days" }).rows;
    bridge.handlers!.onToolResult({ structuredContent: { date: "2026-12-11", flags: [], rows } }, "garmin_daily_overview");
    await tick(10);
    expect(bridge.call).not.toHaveBeenCalled();
    expect(app().querySelector("[data-range-text]")?.textContent).toContain("7 days");
    expect(app().querySelectorAll("garmin-chart")).toHaveLength(5);
  });

  it("shows an error result as an alert", async () => {
    sendInitial({ isError: true, content: [{ type: "text", text: "Garmin is not connected." }] });
    await tick();
    const alert = app().querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("Garmin is not connected.");
    expect(app().querySelector<HTMLElement>("[data-content]")!.hidden).toBe(true);
  });

  it("shows a failed range call as an alert and keeps the shown range", async () => {
    sendInitial({ structuredContent: trends({ preset: "last_30_days" }) });
    await tick();
    bridge.call.mockResolvedValue({ ok: false, error: "Rate limited" });
    const thirty = radio("30 days");
    thirty.focus();
    thirty.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await tick(10);
    expect(app().querySelector('[role="alert"]')?.textContent).toContain("Rate limited");
    expect(radio("30 days").getAttribute("aria-checked")).toBe("true");
    expect(app().querySelectorAll("garmin-chart")).toHaveLength(5);
  });

  it("says so when the range has no data", async () => {
    const empty: TrendsResult = { ...trends({ preset: "last_7_days" }), rows: [], smoothed_7d: [], hard_sessions: [] };
    sendInitial({ structuredContent: empty });
    await tick();
    expect(app().querySelector('[role="status"]')?.textContent).toBe("No recovery data for this range.");
  });

  it("escapes activity names and keeps them raw for the chart tooltip, which escapes them", async () => {
    const data = trends({ preset: "last_30_days" });
    const evil = `<img src=x onerror="alert(1)">`;
    data.hard_sessions![0]!.name = evil;
    sendInitial({ structuredContent: data });
    await tick();
    expect(app().querySelector("img")).toBeNull();
    const cell = [...app().querySelectorAll("td.session")].find((td) => td.textContent?.includes("onerror"));
    expect(cell?.textContent).toContain(evil);
    const hrv = app().querySelector<HTMLElement & { config: { markers: { label: string }[] } }>('garmin-chart[data-chart="hrv"]')!;
    expect(hrv.config.markers.some((m) => m.label.includes(evil))).toBe(true);
  });

  it("the table view toggle swaps charts for the table", async () => {
    sendInitial({ structuredContent: trends({ preset: "last_7_days" }) });
    await tick();
    const button = app().querySelector("button")!;
    const table = app().querySelector<HTMLElement>("[data-table]")!;
    const charts = app().querySelector<HTMLElement>("[data-charts]")!;
    expect(table.hidden).toBe(true);
    button.click();
    await tick();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(table.hidden).toBe(false);
    expect(charts.hidden).toBe(true);
    expect(table.querySelectorAll("tbody tr")).toHaveLength(7);
    button.click();
    await tick();
    expect(table.hidden).toBe(true);
  });
});
