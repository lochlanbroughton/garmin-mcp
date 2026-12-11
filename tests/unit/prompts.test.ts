import { describe, expect, it } from "vitest";
import { fakeFetch, testDeps } from "../helpers/fakes.ts";
import { rpc } from "../helpers/mcp.ts";

const NAMES = ["weekly_training_review", "recovery_check", "sleep_analysis", "activity_debrief", "monthly_health_report", "race_readiness"];
const deps = () => testDeps(fakeFetch([]));
const text = (r: any) => r.messages.map((m: any) => m.content.text).join("\n");

describe("prompts", () => {
  it("lists all six with their arguments", async () => {
    const { prompts } = await rpc(deps(), "prompts/list");
    expect(prompts.map((p: any) => p.name).sort()).toEqual([...NAMES].sort());
    const debrief = prompts.find((p: any) => p.name === "activity_debrief");
    expect(debrief.arguments).toEqual([expect.objectContaining({ name: "activity_id", required: false })]);
    const race = prompts.find((p: any) => p.name === "race_readiness");
    expect(race.arguments.map((a: any) => a.name).sort()).toEqual(["distance", "race_date"]);
  });

  it.each(NAMES)("%s returns a user message naming real tools", async (name) => {
    const r = await rpc(deps(), "prompts/get", { name, arguments: {} });
    expect(r.messages[0].role).toBe("user");
    expect(text(r)).toMatch(/garmin_[a-z_]+/);
  });

  it("interpolates arguments", async () => {
    const a = await rpc(deps(), "prompts/get", { name: "activity_debrief", arguments: { activity_id: "12345" } });
    expect(text(a)).toContain("activity 12345");
    const b = await rpc(deps(), "prompts/get", { name: "race_readiness", arguments: { race_date: "2027-04-20", distance: "marathon" } });
    expect(text(b)).toContain("a marathon on 2027-04-20");
  });
});
