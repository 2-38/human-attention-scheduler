import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = (...params) => {
  const r = spawnSync(process.execPath, params, {
    cwd: root,
    stdio: "inherit",
  });
  if (r.status !== 0) throw new Error("Check failed.");
};
const checks = readdirSync(join(root, "test"))
  .filter((f) => f.endsWith(".test.mjs"))
  .sort();
assert(checks.length);
run("--test", ...checks.map((f) => join(root, "test", f)));
const dir = mkdtempSync(join(tmpdir(), "decision-demo-"));
try {
  const output = join(dir, "fresh.html");
  run("src/cli.mjs", "demo", "--html", output);
  assert(
    readFileSync(output).equals(readFileSync(join(root, "demo.html"))),
    "Regenerate demo.html from the current example and renderer.",
  );
  console.log("Checked the offline demo against a fresh render.");
  const inbox = join(dir, "inbox.html");
  run("src/cli.mjs", "inbox", "examples/inbox.json", "--html", inbox);
  assert(
    readFileSync(inbox).equals(readFileSync(join(root, "inbox.html"))),
    "Regenerate inbox.html from the current example and renderer.",
  );
  console.log("Checked the inbox against a fresh render.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
