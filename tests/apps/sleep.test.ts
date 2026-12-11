// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sleepNight } from "../../apps/fixtures/index.ts";

type Result = { structuredContent?: unknown; isError?: boolean; content?: { type: string; text: string }[] };
type Handlers = { onToolInput?: (a: Record<string, unknown>) => void; onToolResult: (r: Result, name?: string) => void };

const bridge = vi.hoisted(() => ({
  handlers: null as null | Handlers,
  call: null as unknown as ReturnType<typeof vi.fn>,
  context: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("../../apps/src/shared/bridge.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/src/shared/bridge.ts")>();
  return {
    ...actual,
    connectGarmin: async (_name: string, handlers: Handlers) => {
      bridge.handlers = handlers;
      return { app: {}, call: bridge.call, context: bridge.context };
    },
  };
});
vi.mock("../../apps/src/shared/garmin-chart.ts", () => ({}));

const ok = (data: unknown): Result => ({ structuredContent: data, content: [{ type: "text", text: "" }] });
const notFound: Result = { isError: true, content: [{ type: "text", text: "NOT_FOUND: no sleep recorded for that night yet." }] };
const tick = () => new Promise((r) => setTimeout(r, 0));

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
    Object.assign(internals, {
      setFormValue() {},
      setValidity() {},
      checkValidity: () => true,
      reportValidity: () => true,
    });
    if (!internals.states) Object.defineProperty(internals, "states", { value: new Set() });
    return internals;
  };
}

const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("ui-toolbar button")].find((b) => b.textContent?.trim() === name)!;

describe("sleep app", () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 11, 12, 0, 0));
    stubJsdom();
    bridge.call = vi.fn(async (_name: string, args: { date: string }) =>
      args.date > "2026-12-11" ? { ok: false, error: "NOT_FOUND: no sleep recorded for that night yet." } : { ok: true, data: sleepNight(args.date) },
    );
    bridge.context = vi.fn();
    document.body.innerHTML = `<main id="app"></main>`;
    await import("../../apps/src/sleep/main.ts");
    await customElements.whenDefined("ui-toolbar-button");
    await tick();
  });
  afterAll(() => vi.useRealTimers());
  beforeEach(() => {
    bridge.call.mockClear();
    bridge.context.mockClear();
  });

  it("shows a loading state before the first result", () => {
    expect(document.getElementById("app")!.getAttribute("aria-busy")).toBe("true");
    expect(document.getElementById("status")!.textContent).toMatch(/Waiting for sleep data/);
  });

  it("names the toolbar and its buttons, and arrows move between them", async () => {
    bridge.handlers!.onToolInput?.({ view: "night", date: "2026-12-11" });
    bridge.handlers!.onToolResult(ok(sleepNight("2026-12-11")));
    await tick();

    const toolbar = document.querySelector("ui-toolbar")!;
    expect(toolbar.getAttribute("role")).toBe("toolbar");
    expect(toolbar.getAttribute("aria-label")).toBe("Night");
    const prev = button("Previous night");
    const next = button("Next night");
    expect(prev.type).toBe("button");
    expect(next.type).toBe("button");
    expect(prev.tabIndex).toBe(0);

    prev.focus();
    prev.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(next);
    next.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(prev);
  });

  it("disables Next on the latest night and ignores presses", async () => {
    const next = button("Next night");
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(button("Previous night").hasAttribute("aria-disabled")).toBe(false);
    next.click();
    await tick();
    expect(bridge.call).not.toHaveBeenCalled();
  });

  it("describes the stage bar with durations and shares", () => {
    const bar = document.querySelector(".stage-bar")!;
    expect(bar.getAttribute("role")).toBe("img");
    const n = sleepNight("2026-12-11");
    const label = bar.getAttribute("aria-label")!;
    const hm = (s: number) => `${Math.floor(Math.round(s / 60) / 60)}h ${String(Math.round(s / 60) % 60).padStart(2, "0")}m`;
    expect(label).toContain(`Deep ${hm(n.stages.deep_s!)}`);
    expect(label).toContain(`Light ${hm(n.stages.light_s!)}`);
    expect(label).toContain(`REM ${hm(n.stages.rem_s!)}`);
    expect(label).toContain(`Awake ${hm(n.stages.awake_s!)}`);
    expect(label).toMatch(/\(\d+%\)/);
    expect(document.querySelectorAll(".table-toggle tbody tr")).toHaveLength(4);
  });

  it("shows the score breakdown with readable names and qualifiers", () => {
    const rows = [...document.querySelectorAll("#details table.data")[0]!.querySelectorAll("tbody tr")];
    expect(rows[0]!.textContent).toContain("Total duration");
    expect(rows[0]!.textContent).toContain("Good");
    expect(rows[0]!.textContent).toContain("8h 00m–9h 00m");
  });

  it("names the overlay control", () => {
    const control = document.querySelector("ui-segmented-control")!;
    expect(control.getAttribute("aria-label")).toBe("Overlay");
    const names = [...control.querySelectorAll("ui-segmented-control-item")].map((i) => i.textContent);
    expect(names).toEqual(["HR", "HRV", "Body battery"]);
  });

  it("Previous calls garmin_sleep_get with the day before and tells the model", async () => {
    button("Previous night").click();
    await tick();
    await tick();
    expect(bridge.call).toHaveBeenCalledWith("garmin_sleep_get", { view: "night", date: "2026-12-10" });
    expect(document.getElementById("night-date")!.textContent).toContain("10");
    expect(button("Next night").hasAttribute("aria-disabled")).toBe(false);
    expect(bridge.context).toHaveBeenCalledTimes(1);
    expect(bridge.context.mock.calls[0]![0]).toMatch(/^Sleep for the night ending 2026-12-10: \d+h \d\dm asleep/);
  });

  it("shows an error result inline and keeps the controls usable", async () => {
    bridge.call.mockResolvedValueOnce({ ok: false, error: "NOT_FOUND: no sleep recorded for that night yet." });
    button("Previous night").click();
    await tick();
    await tick();
    const status = document.getElementById("status")!;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toMatch(/Couldn't load sleep for the night ending .*NOT_FOUND/);
    expect(document.querySelector(".stage-bar")).toBeNull();
    expect(document.getElementById("app")!.getAttribute("aria-busy")).toBe("false");
    expect(button("Previous night").hasAttribute("aria-disabled")).toBe(false);
    expect(button("Next night").hasAttribute("aria-disabled")).toBe(false);

    button("Next night").click();
    await tick();
    await tick();
    expect(bridge.call).toHaveBeenLastCalledWith("garmin_sleep_get", { view: "night", date: "2026-12-10" });
    expect(status.textContent).toBe("");
    expect(document.querySelector(".stage-bar")).not.toBeNull();
  });

  it("shows an initial error result from the host", async () => {
    bridge.handlers!.onToolInput?.({ view: "night", date: "2026-12-12" });
    bridge.handlers!.onToolResult(notFound);
    await tick();
    expect(document.getElementById("status")!.textContent).toMatch(/NOT_FOUND/);
    expect(button("Next night").getAttribute("aria-disabled")).toBe("true");
  });

  it("lets an agent find and press every control", async () => {
    const { createAgent } = await import("@ui-sdk/web/agent");
    const agent = createAgent();
    bridge.handlers!.onToolResult(ok(sleepNight("2026-12-11")));
    await tick();
    const components = agent.snapshot().filter((e) => !e.offPage && e.component !== "more");
    for (const entry of components) expect(entry.label, `${entry.component} ${entry.ref} has no name`).toBeTruthy();
    const labels = components.map((e) => e.label);
    for (const label of ["Night", "Overlay"]) expect(labels).toContain(label);
    const toolbar = components.find((e) => e.label === "Night") as { buttons?: string[] };
    expect(toolbar.buttons).toEqual(["Previous night", "Next night"]);

    await agent.act({ steps: [{ ref: "Night", action: "press", args: ["Next night"] }] });
    await tick();
    expect(bridge.call).not.toHaveBeenCalled();

    const result = await agent.act({
      steps: [
        { ref: "Overlay", action: "setValue", args: ["HRV"] },
        { ref: "Night", action: "press", args: ["Previous night"] },
      ],
    });
    expect(result.ok, result.error?.message).toBe(true);
    await tick();
    expect(document.getElementById("overlay-title")!.textContent).toBe("HRV (ms)");
    expect(bridge.call).toHaveBeenCalledWith("garmin_sleep_get", { view: "night", date: "2026-12-10" });
  });

  it("says when a night has no values", async () => {
    const n = sleepNight("2026-12-09");
    const empty = {
      ...n,
      score: null,
      hrv: null,
      duration_s: null,
      stages: { deep_s: null, light_s: null, rem_s: null, awake_s: null },
      series: {},
    };
    bridge.handlers!.onToolResult(ok(empty));
    await tick();
    const text = document.getElementById("app")!.textContent!;
    expect(text).toContain("No sleep-stage totals for this night.");
    expect(text).toContain("No score for this night");
    expect(text).toContain("No HRV reading");
    expect(document.getElementById("overlay-empty")!.textContent).toBe("No HRV readings for this night.");
  });
});
