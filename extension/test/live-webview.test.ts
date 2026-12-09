import { describe, expect, it } from "vitest";
import { buildLiveHtml } from "../src/live-webview.js";

describe("buildLiveHtml profile picker", () => {
  const html = buildLiveHtml();

  it("places the profile picker immediately after the mode picker", () => {
    const mode = html.indexOf('id="mode"');
    const profile = html.indexOf('id="profile"');
    const history = html.indexOf('id="history"');
    expect(mode).toBeGreaterThan(-1);
    expect(profile).toBeGreaterThan(mode);
    expect(history).toBeGreaterThan(profile);
  });

  it("renders profile options and posts profile changes", () => {
    expect(html).toContain("プロファイル: 基底");
    expect(html).toContain("MAGI_PROFILES");
    expect(html).toContain('vscode.postMessage({ command: "defaults", profile:');
    expect(html).toContain("profile: profileEl ? profileEl.value");
  });

  it("does not embed API key material", () => {
    expect(html.toLowerCase()).not.toContain("apikey=");
  });
});
