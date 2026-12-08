import { execFileSync } from "node:child_process";

// PowerShell redirection mangles UTF-8, so call the CLI directly and inspect
// the merged config the running service actually loaded.
const out = execFileSync(
  "C:\\Users\\endre\\AppData\\Roaming\\npm\\opencode.cmd",
  ["api", "get", "/api/config"],
  { encoding: "utf-8", maxBuffer: 50 * 1024 * 1024, shell: true },
);
const docs = JSON.parse(out);
for (const doc of docs) {
  const info = doc.info ?? {};
  const mcp = info.mcp;
  const servers = mcp?.servers ? Object.keys(mcp.servers).join(", ") : "(none)";
  console.log(`--- ${doc.type} | path: ${doc.path ?? "(inline)"} | mcp: ${servers}`);
}
