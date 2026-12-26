import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { plan, allowance, materialize, validateLog } from "../index.mjs";

const read = (name) =>
  JSON.parse(
    readFileSync(new URL("../examples/" + name + ".json", import.meta.url)),
  );
test("public API mirrors CLI defaults on the editing example", () => {
  const s = read("queue");
  const r = plan(s);
  assert.deepEqual(
    r.order.map((q) => q.id),
    ["permission", "length", "place"],
  );
  assert.deepEqual(
    r.order.map((q) => q.gain),
    [0, 1, 3],
  );
  assert.equal(r.seconds, 240);
  assert.equal(r.minimum, 390);
  assert.equal(r.policy, "steady");
  for (const [budget, n] of [
    [120, 0],
    [300, 4],
    [420, 6],
  ])
    assert.equal(plan(s, { budget }).agents, n);
  const { snapshot } = materialize(read("events"), s.now);
  assert.deepEqual(plan(snapshot).order, r.order);
  assert.equal(
    allowance({
      remaining: 1800,
      cap: 1680,
      later: 3,
      floor: 420,
      lastFloor: 840,
    }).budget,
    120,
  );
});
test("importing from standard input never executes the CLI", () => {
  const output = execFileSync(process.execPath, ["--input-type=module", "-"], {
    cwd: new URL("..", import.meta.url),
    input: 'import { plan } from "./index.mjs"; console.log(typeof plan);',
    encoding: "utf8",
  });
  assert.equal(output, "function\n");
});
test("snapshot and timing payloads have disjoint schemas", () => {
  assert.throws(() => validateLog(read("queue")));
  assert.throws(() => plan({ version: 1, samples: [] }));
});
test("every reference comparison is synthetic and covers the grid", () => {
  const data = JSON.parse(
    readFileSync(new URL("../research/summary.json", import.meta.url)),
  );
  assert.deepEqual(Object.keys(data).sort(), [
    "daily",
    "focus",
    "frontier",
    "gaps",
    "oracle",
    "runs",
    "slots",
    "time",
    "v",
  ]);
  assert.equal(data.daily.length, 48);
  assert.equal(data.focus.length, 72);
  assert.deepEqual(
    data.frontier.map((x) => x.n),
    [200, 200],
  );
  for (const row of data.frontier)
    assert(
      row.first.total <= row.second.total && row.second.total <= row.optimal,
    );
});
