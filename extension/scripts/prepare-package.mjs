/**
 * Copies the repo-root README.md / LICENSE into extension/ so that
 * `vsce package` includes them in the .vsix (Extension Details requires a
 * README.md at the package root). Run before packaging; the copies are
 * git-ignored so they never drift from the source of truth.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..", "..");

for (const name of ["README.md", "LICENSE"]) {
  const source = path.join(root, name);
  const target = path.join(here, "..", name);
  if (fs.existsSync(source)) {
    fs.copyFileSync(source, target);
    console.log(`copied ${name} -> extension/${name}`);
  } else {
    console.warn(`skipped ${name} (missing at ${source})`);
  }
}
