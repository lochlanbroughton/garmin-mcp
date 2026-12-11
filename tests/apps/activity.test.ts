// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activity, ACTIVITY_ID, streams, streamsPage } from "../../apps/fixtures/index.ts";

type Handlers = { onToolInput?: (a: Record<string, unknown>) => void; onToolResult: (r: unknown, name?: string) => void };

const h = vi.hoisted(() => ({
  handlers: null as Handlers | null,
  call: null as unknown as ReturnType<typeof vi.fn>,
  context: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("../../apps/src/shared/bridge.ts", async (orig) => {
  const actual = await orig<typeof import("../../apps/src/shared/bridge.ts")>();
  return {
    ...actual,
    connectGarmin: async (_name: string, handlers: Handlers) => {
      h.handlers = handlers;
      return { app: {}, call: h.call, context: h.context };
    },
  };
});

// uPlot needs canvas and layout, which jsdom lacks; the chart's own behavior is tested in a browser.
vi.mock("../../apps/src/shared/garmin-chart.ts", () => {
  class GarminChart extends HTMLElement {
    config: unknown = null;
    data: unknown = null;
    ranges: [number, number][] = [];
    setXRange(min: number, max: number) {
      this.ranges.push([min, max]);
    }
  }
  if (!customElements.get("garmin-chart")) customElements.define("garmin-chart", GarminChart);
  return { GarminChart };
});

function stubJsdom() {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const attach = HTMLElement.prototype.attachInternals;
  HTMLElement.prototype.attachInternals = function () {
    const i = attach.call(this) as ElementInternals & Record<string, unknown>;
    Object.assign(i, {
      setFormValue() {},
      setValidity() {},
      checkValidity: () => true,
      reportValidity: () => true,
      states: new Set(),
    });
    return i;
  };
}

const ok = (data: unknown) => ({ structuredContent: data, content: [] });
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function boot(initial: unknown, tools: Record<string, (a: any) => unknown> = {}) {
  vi.resetModules();
  document.body.innerHTML = `<main id="app" aria-busy="true"></main>`;
  h.handlers = null;
  h.context = vi.fn();
  h.call = vi.fn(async (name: string, args: any) => {
    const t = tools[name];
    if (!t) return { ok: false, error: `no ${name}` };
    const r = t(args) as { isError?: boolean; structuredContent?: unknown; content?: { type: string; text: string }[] };
    return r.isError ? { ok: false, error: r.content?.[0]?.text ?? "error" } : { ok: true, data: r.structuredContent };
  });
  await import("../../apps/src/activity/main.ts");
  await vi.waitFor(() => expect(h.handlers).not.toBeNull());
  h.handlers!.onToolResult(initial, "garmin_activity_get");
  await vi.waitFor(() => expect(document.getElementById("app")!.hasAttribute("aria-busy")).toBe(false));
  await tick();
}

const defaultTools = {
  garmin_activity_streams_get: (a: any) => ok(streams(a)),
  garmin_activity_get: (a: any) => ok(activity(a.activity_id)),
  garmin_ui_streams_page: (a: any) => ok(streamsPage(a)),
};

beforeEach(stubJsdom);
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("activity viewer", () => {
  it("loads streams for an activity result and escapes the activity name", async () => {
    await boot(ok(activity()), defaultTools);
    expect(h.call).toHaveBeenCalledWith("garmin_activity_streams_get", { activity_id: ACTIVITY_ID, max_points: 600 });
    const title = document.querySelector("h1")!;
    expect(title.textContent).toBe("Tuesday tempo <b>& hills</b>");
    expect(title.querySelector("b")).toBeNull();
    expect(document.getElementById("app")!.innerHTML).toContain("Tuesday tempo &lt;b&gt;&amp; hills&lt;/b&gt;");
    expect(document.querySelectorAll("garmin-chart")).toHaveLength(4);
    expect(document.querySelector('svg[role="img"]')!.getAttribute("aria-label")).toMatch(/Route map/);
    expect(h.context).toHaveBeenCalled();
  });

  it("loads the summary when the initial result is streams", async () => {
    await boot(ok(streams({ activity_id: ACTIVITY_ID, max_points: 300 })), defaultTools);
    expect(h.call).toHaveBeenCalledWith("garmin_activity_get", { activity_id: ACTIVITY_ID });
    expect(document.querySelector("h1")!.textContent).toBe("Tuesday tempo <b>& hills</b>");
    expect(document.querySelectorAll("table.data tbody tr")).toHaveLength(10);
  });

  it("names the tabs and moves between them with the arrow keys", async () => {
    await boot(ok(activity()), defaultTools);
    const list = document.querySelector('[role="tablist"]')!;
    expect(list.getAttribute("aria-label")).toBe("Activity details");
    const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(tabs.map((t) => t.textContent!.trim())).toEqual(["Laps", "Zones"]);
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    tabs[0]!.focus();
    tabs[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await tick();
    expect(tabs[1]!.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs[1]);
    const panel = document.getElementById(tabs[1]!.getAttribute("aria-controls")!)!;
    expect(panel.textContent).toContain("Heart rate zones");
    expect(panel.textContent).toMatch(/Z4\s+155–170 bpm[\s\S]*27:30\s+44%/);
    expect(h.context.mock.lastCall![0]).toMatch(/zones tab/);
  });

  it("zooms through the slider and loads that window at full resolution", async () => {
    await boot(ok(activity()), defaultTools);
    const slider = document.querySelector("ui-slider")!;
    expect(slider.getAttribute("aria-labelledby") ?? slider.getAttribute("aria-label")).toBeTruthy();
    const thumbs = [...document.querySelectorAll<HTMLInputElement>('ui-slider input[type="range"]')];
    expect(thumbs.map((t) => t.getAttribute("aria-label"))).toEqual(["Window start", "Window end"]);
    expect(slider.api.setValue([600, 900])).toBe(true);
    const charts = [...document.querySelectorAll("garmin-chart")] as unknown as { ranges: [number, number][] }[];
    expect(charts.every((c) => c.ranges.at(-1)?.[0] === 600 && c.ranges.at(-1)?.[1] === 900)).toBe(true);
    await vi.waitFor(() =>
      expect(h.call).toHaveBeenCalledWith("garmin_ui_streams_page", { activity_id: ACTIVITY_ID, start_s: 600, end_s: 900, max_points: 1000 }),
    );
    await vi.waitFor(() => expect(document.querySelector(".zoom-text")!.textContent).toBe("Zoomed: 10:00–15:00, full resolution"));
    expect(h.context.mock.lastCall![0]).toMatch(/Zoomed to 10:00–15:00/);

    document.querySelector<HTMLButtonElement>(".zoom-reset button")!.click();
    await tick();
    expect(document.querySelector<HTMLElement>(".zoom-status")!.hidden).toBe(true);
    expect(slider.value).toEqual([0, 3720]);
  });

  it("ignores a stale window that returns after a newer one", async () => {
    await boot(ok(activity()), defaultTools);
    const calls: { args: any; resolve: (v: unknown) => void }[] = [];
    h.call.mockImplementation((name: string, args: any) =>
      name === "garmin_ui_streams_page" ? new Promise((resolve) => calls.push({ args, resolve })) : Promise.resolve({ ok: false, error: "x" }),
    );
    const slider = document.querySelector("ui-slider")!;
    slider.api.setValue([600, 900]);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    slider.api.setValue([1200, 1500]);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1]!.resolve({ ok: true, data: streamsPage(calls[1]!.args) });
    await tick();
    calls[0]!.resolve({ ok: true, data: streamsPage(calls[0]!.args) });
    await tick();
    const chart = document.querySelector("garmin-chart") as unknown as { data: number[][] };
    expect(chart.data[0]![0]).toBe(1200);
  });

  it("shows a message when the tool returned an error", async () => {
    await boot({ isError: true, content: [{ type: "text", text: "NOT_FOUND: no such activity." }] });
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("NOT_FOUND: no such activity.");
    expect(h.call).not.toHaveBeenCalled();
  });

  it("falls back to summary and laps when streams are unavailable", async () => {
    await boot(ok(activity()), {
      garmin_activity_streams_get: () => ({ isError: true, content: [{ type: "text", text: "FIT file unavailable" }] }),
    });
    expect(document.querySelector(".act-notice")!.textContent).toContain("FIT file unavailable");
    expect(document.querySelector<HTMLElement>(".act-main")!.hidden).toBe(true);
    expect(document.querySelectorAll("table.data tbody tr")).toHaveLength(10);
    expect(document.querySelector(".tiles")!.textContent).toContain("9.62 km");
  });
});
