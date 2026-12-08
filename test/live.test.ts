import { describe, expect, it } from "vitest";
import { magiConsult } from "../src/core/engine.js";
import type { UnitId } from "../src/core/types.js";
import { chatResponse, fakeConfigs, stubFetch } from "../test/helpers.js";
import { live } from "../src/core/live.js";
import { buildLiveHtml } from "../extension/src/live-webview.js";

describe("live store", () => {
  it("tracks unit transitions and finish", () => {
    live.begin("consult", "テスト課題", {
      MELCHIOR: "m1",
      BALTHASAR: "m2",
      CASPER: "m3",
    });
    expect(live.snapshot()).toMatchObject({
      mode: "consult",
      topic: "テスト課題",
      units: {
        MELCHIOR: { state: "running", model: "m1" },
        BALTHASAR: { state: "running", model: "m2" },
        CASPER: { state: "running", model: "m3" },
      },
    });
    live.updateUnit("MELCHIOR", "done");
    live.updateUnit("BALTHASAR", "error");
    live.setSynthesis("running");
    live.finish();
    const snap = live.snapshot()!;
    expect(snap.units.MELCHIOR!.state).toBe("done");
    expect(snap.units.BALTHASAR!.state).toBe("error");
    expect(snap.synthesis).toBe("running");
    expect(snap.finishedAt).toBeTruthy();
    // Snapshot is a copy: mutating it must not leak into the store.
    snap.units.CASPER!.state = "done";
    expect(live.snapshot()!.units.CASPER!.state).toBe("running");
  });
});

describe("engine onUnit hook", () => {
  it("reports running/done per unit and synthesis completion", async () => {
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
});

describe("buildLiveHtml", () => {
  it("has an empty-state shell and a state message listener", () => {
    const html = buildLiveHtml();
    expect(html).toContain('id="run"');
    expect(html).toContain('data.type === "state"');
    expect(html).toContain("nonce-GUID_PLACEHOLDER");
  });

  it("renders command buttons for the sidebar toolbar", () => {
    const html = buildLiveHtml();
    for (const id of ["magi.consult", "magi.plan", "magi.review", "magi.veto", "magi.openHistory"]) {
      expect(html).toContain(`data-command="${id}"`);
    }
  });
});
