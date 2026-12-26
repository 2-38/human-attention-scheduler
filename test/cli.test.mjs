import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  mkdtempSync,
  statSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pool } from "../src/pool.mjs";
import { plan } from "../src/engine.mjs";

const cli = fileURLToPath(new URL("../src/cli.mjs", import.meta.url));
const example = fileURLToPath(
  new URL("../examples/queue.json", import.meta.url),
);
const exampleEvents = fileURLToPath(
  new URL("../examples/events.json", import.meta.url),
);
function row(key, now = 1000) {
  return {
    key,
    snapshot: {
      version: 1,
      label: "source " + key,
      now,
      cards: [
        {
          id: "1",
          title: "private-" + key,
          topic: "design",
          scope: "home",
          kind: "review",
          issued: 990,
          seconds: 60,
        },
      ],
      jobs: [{ id: "agent-" + key, scope: "home", needs: ["1"] }],
    },
  };
}
test("two sources share a budget, never a job or topic", () => {
  const a = row("a"),
    b = row("b", 1120);
  const merged = pool([a, b]);
  assert.deepEqual(merged, pool([b, a]));
  assert.equal(merged.audit.skewSeconds, 120);
  assert.equal(merged.snapshot.now, 1120);
  const m = plan(merged.snapshot, { budget: 120 });
  assert.equal(m.agents, 1);
  assert.equal(m.minimum, 150);
  assert.equal(plan(merged.snapshot, { budget: 150 }).agents, 2);
  assert.equal(a.snapshot.cards[0].id, "1");
  assert.equal(merged.snapshot.cards[0].id, "a/1");
  assert.deepEqual(merged.snapshot.jobs[0].needs, ["a/1"]);
});
test("reject skew, ambiguous sources, colliding agents and cross-source needs", () => {
  const a = row("a");
  for (const invalid of [
    row("a"),
    row("b", 1121),
    row("../b"),
    row("b/c"),
    row("漢字"),
  ])
    assert.throws(() => pool([a, invalid]));
  const b = row("b");
  b.snapshot.jobs[0].id = "agent-a";
  assert.throws(() => pool([a, b]));
  const c = row("c");
  c.snapshot.jobs[0].needs = ["a/1"];
  assert.throws(() => pool([a, c]));
  const d = row("d");
  d.snapshot.label = a.snapshot.label;
  assert.throws(() => pool([d, a]));
});
test("file CLI, independent context, default plan parity and protection of existing outputs", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "attention-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: "utf8",
    });
  const a = row("one"),
    b = row("two");
  const raw = '</script><p id="injected">PRIVATE</p>';
  a.snapshot.cards[0].detail = raw;
  for (const item of [a, b])
    writeFileSync(join(dir, item.key), JSON.stringify(item.snapshot));
  const out = run(
    "pool",
    "one=one",
    "two=two",
    "--html",
    "preview.html",
    "--snapshot",
    "copy",
    "--output",
    "result",
  );
  assert(!out.includes("private"));
  const read = (name) => readFileSync(join(dir, name), "utf8");
  const result = JSON.parse(read("result"));
  assert.equal(result.order.length, 2);
  assert.equal(result.replay.skewSeconds, 0);
  assert(
    !read("result").includes("private") && !read("result").includes("PRIVATE"),
  );
  assert(!read("preview.html").includes(raw));
  assert(read("preview.html").includes("connect-src 'none'"));
  assert.equal(JSON.parse(read("copy")).cards[0].detail, raw);
  for (const f of ["preview.html", "copy", "result"])
    assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600);
  const again = JSON.parse(run("plan", "copy"));
  const { replay, ...other } = result;
  assert.deepEqual(again, other);
  for (const args of [
    ["demo", "--output", "copy"],
    ["demo", "--output", "a", "--html", "a"],
    ["plan", "one", "--unexpected"],
    ["demo", "--log", "two"],
    ["demo", "--next", "3"],
    ["pool", "x=one", "y=one"],
    ["demo", "--method", "bad"],
    ["demo", "--at", "1"],
    ["events", exampleEvents, "--at", "1800000031"],
    ["submit"],
  ]) {
    const r = spawnSync(process.execPath, [cli, ...args], {
      cwd: dir,
      encoding: "utf8",
    });
    assert.equal(r.status, 1);
    assert(!r.stdout && !r.stderr.includes("private"));
  }
  assert.equal(JSON.parse(read("copy")).cards[0].detail, raw);
  const input = readFileSync(example);
  const viaStdin = execFileSync(process.execPath, [cli, "plan", "-"], {
    input,
    encoding: "utf8",
    cwd: dir,
  });
  assert.deepEqual(JSON.parse(run("demo")), JSON.parse(viaStdin));
  assert.equal(
    JSON.parse(run("events", exampleEvents, "--at", "1800000000")).agents,
    4,
  );
  assert.equal(JSON.parse(run("events", exampleEvents)).unconfirmed, 4);
});
