import { test } from "node:test";
import assert from "node:assert/strict";
import {
  plan,
  validate,
  validateLog,
  combineLogs,
  calibrate,
  clock,
} from "../src/engine.mjs";

const now = 1_800_000_000;
const card = (id, seconds = 90, extra = {}) => ({
  id,
  seconds,
  topic: "A",
  scope: "local",
  kind: "choice",
  title: "設定確認",
  issued: now - 100,
  ...extra,
});
const job = (id, ...needs) => ({ id, scope: "local", needs });
const make = (cards = [], jobs = []) => ({
  label: "確認待ち",
  version: 1,
  now,
  cards,
  jobs,
});
const input = make(
  [card("a"), card("b"), card("c")],
  [job("one", "a", "b"), job("two", "b", "c"), job("three", "b", "c")],
);
const ids = (o) => o.order.map((e) => e.id);
test("AND dependency counts one agent once, no single-card credit", () => {
  const x = plan(input, { budget: 180 });
  assert.deepEqual(ids(x), ["b", "c"]);
  assert.equal(x.agents, 2);
  assert.deepEqual(
    x.order.map((e) => e.gain),
    [0, 2],
  );
  assert.equal(plan(input, { budget: 90 }).agents, 0);
  assert.equal(plan(input, { budget: 180, policy: "fifo" }).agents, 1);
});
test("guard both time and age, even if fewer agents can be unlocked", () => {
  const s = structuredClone(input);
  s.cards[0].due = now + 301;
  assert.equal(ids(plan(s, { budget: 180 }))[0], "a");
  delete s.cards[0].due;
  s.cards[0].issued = now - 86400;
  s.cards[1].urgent = true;
  assert.deepEqual(ids(plan(s, { budget: 180 })), ["b", "a"]);
  const x = plan(s, { budget: 90 });
  assert.deepEqual(x.warnings, ["a"]);
  s.cards[1].due = now + 30;
  assert.deepEqual(plan(s, { budget: 90 }).warnings.sort(), ["a", "b"]);
});
test("too long or snoozed is never silently consumed", () => {
  const s = make(
    [
      card("big", 900, { urgent: true }),
      card("soon", 30, { notBefore: now + 60, due: now + 50 }),
    ],
    [job("w", "big", "soon")],
  );
  const p = plan(s);
  assert.equal(p.order.length, 0);
  assert.equal(p.snoozed, 1);
  assert.equal(p.deferredRisk, 1);
  assert.equal(p.left[0].tooBig, true);
  assert.deepEqual(p.warnings, ["big"]);
  assert.equal(plan(s, { now: now + 60 }).snoozed, 0);
});
test("a held decision needs enough time to finish after release", () => {
  const queued = make(
    [
      card("late", 60, { notBefore: now + 10, due: now + 69 }),
      card("on-time", 60, { notBefore: now + 10, due: now + 70 }),
      card("open", 60, { notBefore: now + 10, urgent: true }),
    ],
    [job("editor", "late")],
  );
  const first = plan(queued);
  assert.equal(first.deferredRisk, 1);
  assert.equal(first.snoozed, 3);
  assert.equal(first.agents, 0);
  assert.deepEqual(first.order, []);
  assert.deepEqual(first.left, []);
  assert.equal(plan(queued, { now: now + 10 }).deferredRisk, 0);
  const log = {
    version: 1,
    samples: Array.from({ length: 5 }, (_, i) => ({
      nonce: String(i).padStart(32, "0"),
      kind: "choice",
      nominal: 60,
      active: 61,
    })),
  };
  assert.equal(plan(queued, {}, log).deferredRisk, 2);
  assert.equal(plan(queued, { correct: false }, log).deferredRisk, 1);
  const released = make([queued.cards[1]]);
  assert.equal(plan(released, { now: now + 10 }).order[0].late, false);
  assert.equal(plan(released, { now: now + 11 }).order[0].late, true);
});
test("topics are scope specific and planned switches are paid once", () => {
  const s = make([
    card("a", 90, { kind: "approval", urgent: true }),
    card("b", 90, { scope: "another" }),
    card("c"),
  ]);
  const p = plan(s, { budget: 270 });
  assert.equal(p.order.length, 2);
  assert.equal(p.order[0].approval, true);
  const all = plan(s, { budget: 300 });
  assert.deepEqual(ids(all), ["a", "c", "b"]);
  assert.equal(all.seconds, 300);
  assert.equal(all.agents, 0);
  assert.deepEqual(ids(plan(make())), []);
});
test("exact scope and no future access", () => {
  for (const bad of [
    make([card("x"), card("x")]),
    make([card("x", -2)]),
    make([card("x", 10, { issued: now + 1 })]),
    make([card("x", 90, { scope: "other" })], [job("w", "x")]),
    make([card("x")], [job("w", "y")]),
    make([card("x")], [job("w", "x", "x")]),
    make([card("x")], [job("w", "x"), job("w", "x")]),
    make([card("x", 2, { approved: true })]),
    make([card("x", 2, { previous: { text: "a", at: now } })]),
    make([card("x", 10, { detail: "x".repeat(4050) })]),
    { ...make(), ["__proto__"]: {} },
  ])
    assert.throws(() => validate(bad));
  for (const v of [
    { budget: 0 },
    { budget: 90, next: 1 },
    { now: 1 },
    { change: -1 },
    { retain: -1 },
    { policy: "unknown" },
    { correct: 0 },
  ])
    assert.throws(() => plan(input, v));
});
test("ordering and measurements are side-effect free", () => {
  const s = structuredClone(input);
  s.cards[0].previous = { text: "先ほどの判断", at: now - 300 };
  const before = JSON.stringify(s);
  assert.equal(plan(s).order[0].recent, true);
  assert.equal(plan(s, { retain: 120 }).order[0].recent, false);
  assert.equal(JSON.stringify(s), before);
  assert.ok(!JSON.stringify(plan(s)).includes("判断"));
});
const sample = (n, active = 120) => ({
  nonce: n.toString(16).padStart(32, "0"),
  kind: "choice",
  nominal: 90,
  active,
});
test("time calibration uses only earlier explicitly measured rows, saturates and separates kinds", () => {
  const l = {
    version: 1,
    samples: Array.from({ length: 4 }, (_, i) => sample(i)),
  };
  assert.equal(calibrate(l).choice.factor, 1);
  l.samples.push(sample(4, 30));
  assert.equal(calibrate(l).choice.factor, 4 / 3);
  assert.equal(calibrate(l).review.factor, 1);
  assert.equal(plan(input, { budget: 180 }, l).order.length, 1);
  assert.equal(plan(input, { budget: 180, correct: false }, l).order.length, 2);
  l.samples.push(...Array.from({ length: 31 }, (_, i) => sample(i + 5, 450)));
  assert.deepEqual(calibrate(l).choice, {
    n: 31,
    raw: 5,
    factor: 3,
    clipped: true,
  });
});
test("measurement import: no hidden text, bad state or duplicate counts", () => {
  const l = { version: 1, samples: [sample(1)] };
  assert.deepEqual(combineLogs(l, l), l);
  assert.throws(() => combineLogs(l, { version: 1, samples: [sample(1, 60)] }));
  for (const s of [
    sample(2, 0),
    sample(2, 9999),
    { ...sample(2), title: "private" },
    { ...sample(2), nonce: "hi" },
  ])
    assert.throws(() => validateLog({ version: 1, samples: [s] }));
});
test("paused stopwatch has no implicit start or background time", () => {
  const c = clock();
  assert.equal(c.elapsed(0), 0);
  c.start(1);
  c.pause(101);
  c.pause(201);
  assert.equal(c.elapsed(2001), 100);
  c.start(3001);
  assert.equal(c.elapsed(3401), 500);
  assert.throws(() => c.start(3402));
  assert.throws(() => c.pause(3399));
});

function oracle(s, budget, change) {
  let best = [0, 0, 0, 0];
  function better(a, b) {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  }
  for (let mask = 1; mask < 1 << s.cards.length; mask++) {
    const cards = s.cards.filter((_, i) => mask & (1 << i));
    const sec =
      cards.reduce((n, c) => n + c.seconds, 0) +
      change * (new Set(cards.map((c) => c.topic)).size - 1);
    if (sec > budget) continue;
    const agents = s.jobs.filter((j) =>
      j.needs.every((id) => cards.some((c) => c.id === id)),
    ).length;
    const score = [
      agents,
      cards.length,
      cards.reduce((n, c) => n + now - c.issued, 0),
      -sec,
    ];
    if (better(score, best)) best = score;
  }
  return best;
}
test("seeded exhaustive reference for 1,000 randomly generated small dependency graphs", () => {
  let seed = 952706;
  const rnd = (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  for (let i = 0; i < 1000; i++) {
    const n = 1 + rnd(9),
      budget = 1 + rnd(900),
      change = rnd(45);
    const cards = Array.from({ length: n }, (_, i) =>
      card(String(i), 1 + rnd(180), {
        topic: String(rnd(5)),
        issued: now - rnd(2000),
      }),
    );
    const jobs = Array.from({ length: rnd(15) }, (_, j) =>
      job(
        String(j),
        ...new Set(Array.from({ length: 1 + rnd(3) }, () => String(rnd(n)))),
      ),
    );
    const s = make(cards, jobs);
    const x = plan(s, { budget, change, refine: true });
    assert.equal(x.bounded, false);
    assert.deepEqual(
      [
        x.agents,
        x.order.length,
        x.order.reduce((k, q) => k + now - cards[+q.id].issued, 0),
        x.seconds ? -x.seconds : 0,
      ],
      oracle(s, budget, change),
    );
    assert.equal(
      x.agents,
      x.order.reduce((k, q) => k + q.gain, 0),
    );
  }
});
test("large connected component falls back transparently and cannot lose to baseline in primary objective", () => {
  const cards = Array.from({ length: 100 }, (_, i) =>
    card(String(i), 30, { topic: String(i % 3) }),
  );
  const jobs = cards.slice(1).map((c, i) => job(String(i), cards[i].id, c.id));
  const s = make(cards, jobs),
    a = plan(s, { budget: 840 });
  assert.equal(a.bounded, true);
  assert.ok(a.seconds <= 840);
  for (const policy of ["fifo", "density"])
    assert.ok(a.agents >= plan(s, { budget: 840, policy }).agents);
});

test("do not count a case observed for exactly 24h as a mature miss", async () => {
  const { stream, simulate } = await import("../research/study.mjs");
  const example = stream(32, 2169301 + 32 * 3263 + 56 * 10007);
  assert.equal(
    example.cards.filter((c) => c.issued === 1800000000 + 27 * 86400).length,
    1,
  );
  assert.equal(simulate(example, "steady").den, 864);
});
