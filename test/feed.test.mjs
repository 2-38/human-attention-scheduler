import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createFeed } from "../index.mjs";
import { follow } from "../src/feed.mjs";
import { PassThrough, Readable, Writable } from "node:stream";
const cwd = new URL("..", import.meta.url);
const frames = () =>
  execFileSync(process.execPath, ["examples/feed.mjs"], {
    cwd,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));

test("each accepted frame produces an independent plan and retains only coverage history", () => {
  const next = createFeed(),
    [one, two, three] = frames();
  const first = next(one);
  assert(first.complete);
  assert.equal(first.inferredReady, 1);
  assert.equal(first.declaredReady, 1);
  assert.deepEqual(first.schedule.order.map((x) => x.id).sort(), [
    "design/check",
    "writing/check",
  ]);
  assert.equal(first.schedule.seconds, 150);
  assert.equal(first.schedule.switches, 1);
  assert(!JSON.stringify(first).includes("headline"));
  const partial = next(two);
  assert(!partial.complete);
  assert.deepEqual(partial.schedule.order, []);
  assert.equal(partial.coverage[0].state, "unavailable");
  const last = next(three);
  assert(last.complete);
  assert.equal(last.schedule.order.length, 1);
  assert.equal(last.schedule.order[0].id, "design/check");
  assert.equal(last.schedule.seconds, 90);
  assert.throws(() => next(three));
});
test("disappeared, old or unknown inputs do not mask gaps, and late arrivals cannot move time back", () => {
  const next = createFeed(),
    [one, two, three] = frames();
  next(one);
  two.sources.pop();
  assert.equal(next(two).coverage[0].state, "missing");
  const failed = structuredClone(three);
  failed.at += 121;
  const summary = next(failed);
  assert.deepEqual(
    summary.coverage.map((x) => x.state),
    ["stale", "stale"],
  );
  assert(!summary.complete);
  assert.equal(summary.schedule, null);
  assert.throws(() => next({ ...three, seq: 4 }));
  const reset = createFeed();
  one.sources[0].input = null;
  one.sources[1].input = null;
  assert.equal(reset(one).schedule, null);
});
test("global agent IDs, clock limits, distinct keys and invalid rows fail closed without poisoning state", () => {
  const next = createFeed(),
    [x] = frames();
  const duplicate = structuredClone(x);
  duplicate.sources[1].input.observations[0].id = "editor";
  const cases = [
    duplicate,
    { ...x, at: 0 },
    { ...x, seq: 0 },
    { ...x, sources: [] },
    { ...x, sources: [...x.sources, x.sources[1]] },
    { ...x, extra: "text" },
    { ...x, sources: [{ key: "test" }] },
  ];
  for (const v of cases) assert.throws(() => next(v));
  assert(next(x).complete);
  const newer = structuredClone(x);
  newer.seq++;
  newer.at++;
  newer.sources[0].input.snapshot.now--;
  assert.equal(
    next(newer).coverage.find((c) => c.key === "writing").state,
    "stale",
  );
  assert.throws(() => createFeed({ now: x.at }));
});
test("read complete UTF-8 frames, even split across input buffers, and recover after bad lines", async () => {
  const [one, two, three] = frames();
  one.sources[0].input.snapshot.cards[0].title = "入力テスト";
  const line = Buffer.from(JSON.stringify(one) + "\r\n");
  const cut = line.indexOf("力") + 1;
  const input = Readable.from([
    line.subarray(0, cut),
    line.subarray(cut),
    Buffer.from("{broken\n"),
    Buffer.alloc(2 * 1024 * 1024 + 1, 65),
    Buffer.from("\n"),
    Buffer.from(JSON.stringify(two) + "\n" + JSON.stringify(three)),
  ]);
  let text = "";
  const out = new Writable({
    highWaterMark: 4,
    write(chunk, _enc, cb) {
      text += chunk;
      cb();
    },
  });
  await follow(input, out, {}, undefined, { inferred: false });
  const rs = text
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert.deepEqual(
    rs.map((r) => r.ok),
    [true, false, false, true, true],
  );
  assert.equal(rs[0].inferredReady, 0);
  assert(!text.includes("入力"));
  assert.equal(rs[1].schedule, null);
});
test("do not wait for EOF before the first plan, never carry forward a hidden row", async () => {
  const [one] = frames(),
    input = new PassThrough(),
    out = new PassThrough();
  const result = follow(input, out);
  const beforeEnd = new Promise((resolve) =>
    out.once("data", (chunk) => resolve(JSON.parse(chunk))),
  );
  input.write(JSON.stringify(one) + "\n");
  assert((await beforeEnd).complete);
  input.end();
  await result;
});
test("public CLI follow emits JSONL and refuses to overwrite files or mix inputs", () => {
  const input = frames()
    .map((x) => JSON.stringify(x))
    .join("\n");
  const run = (...args) =>
    spawnSync(process.execPath, ["src/cli.mjs", "follow", ...args], {
      cwd,
      encoding: "utf8",
      input,
    });
  const report = run("--budget", "120", "--direct-only");
  assert.equal(report.status, 0, report.stderr);
  const plans = report.stdout
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  assert.equal(plans[0].schedule.order.length, 1);
  assert.equal(plans[0].schedule.order[0].id, "writing/check");
  assert.equal(plans.at(-1).inferredReady, 0);
  for (const args of [
    ["--log", "-"],
    ["--snapshot", "ignore"],
    ["--html", "ignore"],
    ["--output", "ignore"],
    ["extra"],
  ])
    assert.equal(run(...args).status, 1);
});
