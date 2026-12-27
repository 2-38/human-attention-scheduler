import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { triage, nextDecision, alternatives } from "../index.mjs";
const now = 1800000000;
const c = (id, seconds, extra = {}) => ({
  id,
  seconds,
  title: "nonpublic title",
  scope: "private",
  topic: "subject",
  kind: "choice",
  issued: now - 30,
  revision: 2,
  ...extra,
});
const sample = () =>
  JSON.parse(readFileSync(new URL("../examples/inbox.json", import.meta.url)));
const get = (cards, jobs = [], signals = {}, options = {}, log) =>
  triage(
    { version: 1, label: "private batch", now, cards, jobs },
    signals,
    options,
    log,
  );
test("the default recommendation is one independent action, even outside a short batch", () => {
  const rows = [
    c("slow", 420, { urgent: true }),
    c("short", 20),
    c("letter", 60, { due: now + 5 }),
  ];
  const r = get(rows);
  assert.equal(nextDecision(r).first.id, "slow");
  assert.equal(nextDecision(r).budget, null);
  assert.equal(
    nextDecision(r, { withinBudget: true }).first.id,
    r.schedule.order[0].id,
  );
  assert.equal(
    nextDecision(r, { withinBudget: true }).attentionOutsideBudget,
    1,
  );
  assert.equal(nextDecision(get([rows[0]])).first.seconds, 420);
  const steps = alternatives(r);
  assert.deepEqual(
    steps.map((x) => x.id),
    ["slow", "letter", "short"],
  );
  assert(steps[1].late);
  assert.throws(() => nextDecision(r, { withinBudget: "false" }));
});
test("age, follow-ups and short reviews have independent roles, and arrival order breaks ties", () => {
  const rows = [
    c("long", 90),
    c("b", 35),
    c("a", 35),
    c("c", 35, { issued: now - 400 }),
    c("recent", 150, { previous: { at: now - 240, text: "private reply" } }),
    c("old", 600, { issued: now - 86400 }),
  ];
  const baseline = get(rows);
  const before = JSON.stringify(baseline);
  assert.deepEqual(
    alternatives(baseline).map((x) => x.id),
    ["old", "recent", "c", "a", "b", "long"],
  );
  assert.equal(JSON.stringify(baseline), before);
  assert.deepEqual(
    alternatives(get([...rows].reverse(), [], {}, { budget: 1 })),
    alternatives(baseline),
  );
  assert.equal(nextDecision(get(rows.slice(0, -2))).first.id, "c");
  assert.equal(
    nextDecision(get(rows.slice(0, -1), [], {}, { retain: 0 })).first.id,
    "c",
  );
  assert.doesNotMatch(
    JSON.stringify(alternatives(baseline)),
    /private|nonpublic|subject/,
  );
});
test("a joint job does not count as unlocked by either alternative alone", () => {
  const rows = [c("a", 70), c("b", 20), c("c", 15), c("d", 12)];
  const group = { id: "a+b", needs: ["a", "b"], scope: "private" };
  const single = { id: "one", needs: ["c"], scope: "private" };
  const obs = {
    id: "seen",
    scope: "private",
    state: "waiting",
    at: now,
    via: "link",
    refs: [{ id: "a", revision: 2 }],
  };
  const r = get(rows, [group, single], { observations: [obs] });
  assert.deepEqual(
    alternatives(r).map((e) => [e.id, e.declared, e.inferred]),
    [
      ["c", 1, 0],
      ["a", 0, 1],
      ["d", 0, 0],
      ["b", 0, 0],
    ],
  );
  assert.equal(nextDecision(get(rows, [group])).first.id, "d");
  assert.equal(
    nextDecision(get(rows, [group], { observations: [obs], inferred: false }))
      .first.id,
    "d",
  );
});
test("empty, deferred and too short are distinct and protected work stays visible", () => {
  const asleep = c("hidden", 10, {
    notBefore: now + 90,
    due: now + 60,
    urgent: true,
  });
  const q = get([asleep]);
  assert.equal(nextDecision(q).state, "empty");
  assert.equal(nextDecision(q).held, 1);
  assert.equal(nextDecision(q).deferredRisk, 1);
  assert.equal(nextDecision(q).minimumSeconds, null);
  const issue = get([asleep, c("slow", 302, { due: now + 30 })]);
  const pick = nextDecision(issue, { withinBudget: true });
  assert.equal(pick.state, "no-fit");
  assert.equal(pick.first, null);
  assert.equal(pick.minimumSeconds, 302);
  assert.equal(pick.attentionOutsideBudget, 1);
  assert.equal(nextDecision(issue).first.id, "slow");
});
test("choice uses calibrated seconds, including a real request longer than the default slot", () => {
  const log = {
    version: 1,
    samples: Array.from({ length: 5 }, (_, i) => ({
      nonce: String(i).padStart(32, "0"),
      kind: "choice",
      nominal: 30,
      active: 60,
    })),
  };
  const rows = [c("short", 30), c("review", 45, { kind: "review" })];
  assert.equal(nextDecision(get(rows)).first.id, "short");
  assert.equal(nextDecision(get(rows, [], {}, {}, log)).first.id, "review");
});
test("next CLI defaults to a body-free recommendation, auto respects direct-only and explicit budgets", () => {
  const run = (...args) =>
    spawnSync(process.execPath, ["src/cli.mjs", "next", "-", ...args], {
      input: JSON.stringify(sample()),
      encoding: "utf8",
      cwd: new URL("..", import.meta.url),
    });
  const pick = run();
  assert.equal(pick.status, 0, pick.stderr);
  assert.equal(JSON.parse(pick.stdout).first.inferred, 1);
  assert.doesNotMatch(
    pick.stdout,
    /試作版|審査|社内|手順|確認|準備|context|prompts/,
  );
  assert.equal(JSON.parse(run("--direct-only").stdout).first.inferred, 0);
  assert.equal(JSON.parse(run("--budget", "15").stdout).state, "no-fit");
  assert.equal(JSON.parse(run("--budget", "30").stdout).first.id, "copy");
  for (const flags of [
    ["--budget", "0"],
    ["--html", "-"],
    ["--snapshot", "-"],
    ["--policy", "fifo"],
  ])
    assert.notEqual(run(...flags).status, 0);
});
