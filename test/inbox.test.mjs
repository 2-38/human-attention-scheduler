import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  inboxFile,
  prepareInbox,
  triage,
  estimateDecision,
  deadlineHint,
  inboxSummary,
  renderInbox,
} from "../index.mjs";
const sample = () =>
  JSON.parse(readFileSync(new URL("../examples/inbox.json", import.meta.url)));
const at = (s) => Date.parse(s) / 1000;
test("inbox case separates explained, inferred and unmatched observations; no input mutations", () => {
  const s = sample(),
    before = structuredClone(s);
  const t = triage(s.snapshot, s);
  assert.deepEqual(s, before);
  assert.equal(t.schedule.seconds, 280);
  assert.equal(t.schedule.minimum, 400);
  assert.equal(t.schedule.agents, 3);
  assert.equal(t.inferredReady, 2);
  assert.equal(t.declaredReady, 1);
  assert.equal(t.schedule.known, 4);
  assert.equal(t.schedule.unconfirmed, 1);
  assert.deepEqual(
    t.schedule.order.map((c) => c.id),
    ["share", "contrast", "copy", "device"],
  );
  assert.deepEqual(
    t.schedule.order.map((c) => c.gain),
    [1, 0, 2, 0],
  );
  const all = triage(s.snapshot, s, { budget: 420 });
  assert.equal(all.schedule.left.length, 0);
  assert.equal(all.schedule.seconds, 400);
  const manual = triage(s.snapshot, { ...s, inferred: false });
  assert.equal(manual.inferredReady, 0);
  assert.deepEqual(manual.queue.jobs, s.snapshot.jobs);
  assert.deepEqual(
    manual.ignored.map((e) => e.reason),
    ["disabled", "disabled", "mismatch"],
  );
  assert.equal(
    JSON.stringify(inboxSummary(t)).includes("レビューに出して"),
    false,
  );
});
test("estimates charge explicit complexity only, cap the rule and preserve supplied seconds", () => {
  const c = {
    kind: "approval",
    title: "a".repeat(160),
    issued: 5,
    prompts: [
      { text: "a", options: ["1", "2", "3"] },
      { text: "b", options: [] },
    ],
  };
  const first = estimateDecision(c, 1);
  assert.deepEqual(first, {
    method: "rule",
    seconds: 175,
    base: 90,
    reading: 15,
    extraQuestions: 30,
    extraOptions: 10,
    inspection: 30,
    capped: false,
  });
  assert.deepEqual(estimateDecision({ ...c, issued: 5555555 }, 1), first);
  assert.deepEqual(estimateDecision({ ...c, seconds: 701 }, 9), {
    method: "given",
    seconds: 701,
  });
  assert.equal(estimateDecision(c, 300).seconds, 1800);
  assert.equal(
    estimateDecision({ kind: "review", title: "🌳".repeat(160) }).reading,
    0,
  );
  assert.throws(() => estimateDecision(c, 0.1));
  assert.throws(() => estimateDecision({ ...c, seconds: 0 }));
  assert.throws(() => estimateDecision({ ...c, kind: "other" }));
});
test("deadline anchoring, time zones and conservative label parsing", () => {
  const hint = (s, offset = 540) =>
    deadlineHint({ issued: at("2028-02-28T15:01:00Z"), detail: s }, offset);
  assert.equal(
    hint("メモ\n回答期限：明日 09:00").due,
    at("2028-03-01T00:00:00Z"),
  );
  assert.equal(
    hint("Due: 2028/02/29 0:09 UTC").due,
    at("2028-02-29T00:09:00Z"),
  );
  assert.equal(hint("締切：今日 12:00 UTC").due, at("2028-02-28T12:00:00Z"));
  assert.equal(
    hint("期限: 2028-02-29 23:00", -330).due,
    at("2028-03-01T04:30:00Z"),
  );
  assert.equal(
    hint("Deadline: 2028-02-29 23:00 JST\n期限: 2028-02-29 14:00 UTC").method,
    "label",
  );
  assert.equal(hint("打ち合わせは明日 10:00").method, "unknown");
  assert.equal(
    deadlineHint({ detail: "期限: 2028-03-31 18:00" }).method,
    "unknown",
  );
  assert.deepEqual(deadlineHint({ due: 123, title: "期限: 明日 12:00" }, 540), {
    method: "given",
    due: 123,
  });
  for (const bad of [
    "期限：2027-02-29 22:00",
    "期限: 2026-04-31 10:00",
    "期限：今日 24:00",
    "期限: 3/4 17:00",
    "期限: 2028-02-29 23:60",
    "due: 2028-01-01 18:00 PST",
    "期限: 明日 14:00\n期限: 今日 17:00",
    "期限: 今日 12:00 頃",
    "期限: 明日 09:00\n期限: なし",
  ])
    assert.equal(hint(bad).method, "ambiguous", bad);
});
test("thread ambiguity, foreign scopes, old revisions and active workers never create links", () => {
  const s = sample();
  const first = s.observations[0];
  for (const change of [
    { via: "thread" },
    { scope: "test" },
    { at: 0 },
    { refs: [first.refs[1], first.refs[1]] },
    { refs: [] },
    { refs: [{ id: "share", revision: 1 }] },
    { refs: [{ id: "missing", revision: 3 }] },
  ]) {
    const t = prepareInbox(s.snapshot, {
      observations: [{ ...first, ...change }],
    });
    assert.deepEqual(t.queue.jobs, s.snapshot.jobs);
    assert.equal(t.ignored.length, 1);
  }
  for (const state of ["working", "unknown", "done"]) {
    const r = prepareInbox(s.snapshot, { observations: [{ ...first, state }] });
    assert.equal(r.evidence.length + r.ignored.length, 0);
  }
  const r = prepareInbox(s.snapshot, {
    observations: [{ ...first, id: s.snapshot.jobs[0].id }],
  });
  assert.deepEqual(r.queue.jobs, s.snapshot.jobs);
});
test("strict signals, snapshot compatibility and absence of native instructions", () => {
  const s = sample(),
    obs = s.observations[0];
  for (const i of [
    { ...s, op: "open" },
    { ...s, meta: [] },
    { ...s, version: 2 },
    { ...s, offsetMinutes: 841 },
    { ...s, media: [{ ...s.media[0], revision: 1 }] },
    { ...s, media: [s.media[0], s.media[0]] },
    { ...s, observations: [obs, obs] },
    { ...s, observations: [{ ...obs, run: "example" }] },
    { ...s, observations: [{ ...obs, at: s.snapshot.now + 1 }] },
    { ...s, observations: [{ ...obs, id: " " }] },
  ])
    assert.throws(() => inboxFile(i));
  assert.deepEqual(inboxFile(s.snapshot), { version: 1, snapshot: s.snapshot });
  const special =
    "</script><iframe src='https://example.invalid'> $& $' " + "$\u0060\u2028";
  s.snapshot.cards[0].title = special;
  const html = renderInbox({ input: s });
  assert(!html.includes(special));
  assert(html.includes("connect-src 'none'"));
  assert(!html.includes("window.webkit.messageHandlers"));
  assert.equal((html.match(/<\/script>/g) ?? []).length, 2);
  const json = JSON.parse(html.match(/id="payload">([\s\S]*?)<\/script>/)[1]);
  assert.equal(json.file.snapshot.cards[0].title, special);
});
test("effort calibration requires five explicit measurements and optional reserve is independent", () => {
  const s = sample();
  const log = {
    version: 1,
    samples: [2, 2, 2, 3, 3].map((k, i) => ({
      kind: "approval",
      active: k * 90,
      nominal: 90,
      nonce: String(i).padStart(32, "0"),
    })),
  };
  const cost = (n, v) =>
    triage(s.snapshot, s, v, { ...log, samples: log.samples.slice(0, n) })
      .schedule.order[0].cost;
  assert.equal(cost(4), 90);
  assert.equal(cost(5), 180);
  assert.equal(cost(5, { typical: false }), 270);
  assert.equal(cost(5, { correct: false }), 90);
});
test("CLI JSON, dashboard and snapshot are distinct and atomic per path", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "inbox-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    spawnSync(process.execPath, ["src/cli.mjs", "inbox", "-", ...args], {
      input: JSON.stringify(sample()),
      encoding: "utf8",
      cwd: new URL("../", import.meta.url),
    });
  const out = join(dir, "out.json"),
    page = join(dir, "plan.html"),
    snap = join(dir, "input.json");
  const args = ["--output", out, "--html", page, "--snapshot", snap];
  assert.equal(run(...args).status, 0);
  const json = (f) => JSON.parse(readFileSync(f, "utf8"));
  assert.equal(json(out).declaredReady, 1);
  assert.deepEqual(json(snap), sample().snapshot);
  assert.equal(run(...args).status, 1);
  for (const f of [out, page, snap])
    assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.equal(JSON.parse(run("--direct-only").stdout).inferredReady, 0);
  assert.equal(run("--base", "5").status, 1);
});
