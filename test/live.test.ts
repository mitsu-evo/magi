import { describe, expect, it } from "vitest";
import { magiConsult, magiVeto } from "../src/core/engine.js";
import type { UnitId } from "../src/core/types.js";
import { chatResponse, fakeConfigs, stubFetch } from "../test/helpers.js";
import { live } from "../src/core/live.js";
import { buildLiveHtml } from "../extension/src/live-webview.js";

describe("live store", () => {
  it("tracks unit transitions and finish", () => {
    live.begin("s1", "consult", "テスト課題", {
      MELCHIOR: "m1",
      BALTHASAR: "m2",
      CASPER: "m3",
    });
    expect(live.get("s1")).toMatchObject({
      mode: "consult",
      topic: "テスト課題",
      units: {
        MELCHIOR: { state: "running", model: "m1" },
        BALTHASAR: { state: "running", model: "m2" },
        CASPER: { state: "running", model: "m3" },
      },
    });
    live.updateUnit("s1", "MELCHIOR", "done");
    live.updateUnit("s1", "BALTHASAR", "error");
    live.setSynthesis("s1", "running");
    live.finish("s1");
    const snap = live.get("s1")!;
    expect(snap.units.MELCHIOR!.state).toBe("done");
    expect(snap.units.BALTHASAR!.state).toBe("error");
    expect(snap.synthesis).toBe("running");
    expect(snap.finishedAt).toBeTruthy();
    // Snapshot is a copy: mutating it must not leak into the store.
    snap.units.CASPER!.state = "done";
    expect(live.get("s1")!.units.CASPER!.state).toBe("running");
  });

  it("keeps parallel sessions apart and marks non-participants skipped", () => {
    live.begin("a", "consult", "A", { MELCHIOR: "m1", BALTHASAR: "m2", CASPER: "m3" }, ["MELCHIOR"]);
    live.begin("b", "plan", "B", { MELCHIOR: "m1", BALTHASAR: "m2", CASPER: "m3" }, ["MELCHIOR", "CASPER"]);
    expect(live.get("a")!.units.BALTHASAR!.state).toBe("skipped");
    expect(live.get("b")!.units.MELCHIOR!.state).toBe("running");
    live.updateUnit("a", "MELCHIOR", "done");
    expect(live.get("b")!.units.MELCHIOR!.state).toBe("running");
    expect(live.snapshots().map((run) => run.sessionId)).toEqual(["s1", "a", "b"]);
    expect(live.snapshot()!.sessionId).toBe("b");
    expect(live.get("a")!.sessionId).toBe("a");
    expect(live.get("b")!.sessionId).toBe("b");
  });
});

describe("engine onUnit hook", () => {  it("reports running/done per unit and synthesis completion", async () => {
    stubFetch(() => chatResponse({ summary: "要約", agreed: [], disagreed: [] }));
    const events: Array<[string, string]> = [];
    const synthesis: string[] = [];
    await magiConsult(fakeConfigs(), "課題", "", {
      onUnit: (unit, state) => events.push([unit, state]),
      onSynthesis: (state) => synthesis.push(state),
    });
    for (const unit of ["MELCHIOR", "BALTHASAR", "CASPER"] as const) {
      expect(events).toContainEqual([unit, "running"]);
      expect(events).toContainEqual([unit, "done"]);
    }
    expect(synthesis).toEqual(["running", "done"]);
  });

  it("only calls the selected participants", async () => {
    const { calls } = stubFetch(() => chatResponse({ summary: "s" }));
    const result = await magiConsult(fakeConfigs(), "課題", "", { participants: ["CASPER"] });
    expect(calls).toHaveLength(2); // 1 unit + synthesis (CASPER)
    expect(result.units.map((u) => u.unit)).toEqual(["CASPER"]);
    expect(result.units[0]!.unit).toBe("CASPER");
  });

  it("always keeps BALTHASAR in veto so the veto seat cannot be removed", async () => {
    const { calls } = stubFetch(() => chatResponse({ vote: "APPROVE", reason: "ok" }));
    const result = await magiVeto(fakeConfigs(), "操作", "", { participants: ["MELCHIOR"] });
    // All three seats are called despite the narrowed participant list.
    expect(calls).toHaveLength(3);
    expect(result.votes.BALTHASAR).toBeDefined();
  });
});

describe("buildLiveHtml", () => {
  it("has session tabs, the input bar and the settings page", () => {
    const html = buildLiveHtml();
    expect(html).toContain('id="tabs"');
    expect(html).toContain('id="input"');
    expect(html).toContain('id="new-session"');
    expect(html).toContain('id="mode"');
    expect(html).toContain('id="model-melchior"');
    expect(html).toContain('id="model-balthasar"');
    expect(html).toContain('id="model-casper"');
    expect(html).toContain('id="effort-melchior"');
    expect(html).toContain('id="effort-balthasar"');
    expect(html).toContain('id="effort-casper"');
    expect(html).toContain('id="effortrow"');
    expect(html).toContain("effort-toggle");
    expect(html).toContain('id="send"');
    expect(html).toContain('id="settings"');
    expect(html).toContain("nonce-GUID_PLACEHOLDER");
  });

  it("renders the settings form with model/url/apiKey fields and never secrets", () => {
    const html = buildLiveHtml();
    expect(html).toContain('"-model"');
    expect(html).toContain('"-model-select"');
    expect(html).toContain('"-url"');
    expect(html).toContain('"-key"');
    expect(html).toContain('type="password"');
    expect(html).toContain("apiKeySet");
    expect(html).toContain("saveSettings");
    // The shell must not carry any secret placeholder values.
    expect(html).not.toMatch(/apiKey"\s*:\s*"[^"]+"/);
  });

  it("populates the settings model select from the fetched list", () => {
    const html = buildLiveHtml();
    // The picker is built from defaults.models and keeps a custom entry.
    expect(html).toContain("defaults.models");
    expect(html).toContain("（手入力）");
    expect(html).toContain("__custom__");
    expect(html).toContain("（設定値）");
  });

  it("patches state via postMessage instead of reloading the page", () => {
    const html = buildLiveHtml();
    expect(html).toContain('data.type === "state"');
    expect(html).not.toContain("location.reload");
  });

  it("keeps a deselected seat deselected (empty value is meaningful)", () => {
    const html = buildLiveHtml();
    // The change handler sends empty values too, so "不参加" persists.
    expect(html).toContain('models[other.toUpperCase()] = sel.value;');
    expect(html).not.toContain("sel.value ?");
    // A configured model missing from the endpoint list is still offered.
    expect(html).toContain("（設定値）");
    expect(html).toContain("（不参加）");
  });
});
