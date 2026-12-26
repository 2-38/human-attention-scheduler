// Seeded engineering scenarios. All activity here is fictitious.
import { plan, calibrate } from "../src/engine.mjs";
import assert from "node:assert/strict";
const BASE = 1800000000,
  H = 3600,
  D = 24 * H;
function random(seed) {
  let n = seed;
  return () => {
    n = (n * 48271) % 2147483647;
    return n / 2147483647;
  };
}
const card = (r, i, issued) => ({
  id: "c" + i,
  issued,
  title: "確認",
  scope: "lab",
  topic: "p" + Math.floor(r() * 4),
  seconds: [45, 45, 90, 90, 180][Math.floor(r() * 5)],
  kind: "choice",
});
const job = (i, ...needs) => ({
  id: "j" + i,
  scope: "lab",
  needs: [...new Set(needs)],
});
function snapshot(n, structure, seed) {
  const r = random(seed),
    m = Math.ceil(n * 0.6);
  const cards = Array.from({ length: m }, (_, i) => {
    const c = card(
      r,
      i,
      BASE - Math.floor((r() < 0.035 ? 24 + r() * 12 : r() * 12) * H),
    );
    if (r() < 0.04) c.due = BASE + Math.floor((0.1 + 2.9 * r()) * H);
    return c;
  });
  const jobs = Array.from({ length: n }, (_, i) => {
    const ids = [cards[i % m].id];
    const more = r();
    for (let j = 0; j < 2; j++) {
      const alt = Math.floor(r() * m);
      if (more < (j ? 0.15 : 0.55) && structure !== "single") {
        const k =
          structure === "linked" ? alt : alt % Math.max(2, Math.floor(m * 0.1));
        ids.push(cards[k].id);
      }
    }
    return job(i, ...ids);
  });
  return { version: 1, now: BASE, label: "trial", cards, jobs };
}

const policies = ["fifo", "density", "joint"];
function out(v) {
  process.stdout.write(JSON.stringify(v) + "\n");
}
function slots(reps) {
  for (const n of [10, 30, 50, 100])
    for (let i = 0; i < reps; i++) {
      for (const structure of ["single", "linked", "shared"]) {
        const s = snapshot(n, structure, 790203 + n * 100000 + (i + 1) * 6907);
        const results = [];
        for (const budget of [300, 840]) {
          const plans = policies.map((policy) => plan(s, { budget, policy }));
          const baseline = plans[0].order
            .filter((e) => e.tier < 3)
            .map((e) => e.id);
          for (const p of plans) {
            assert.deepEqual(
              p.order.filter((e) => e.tier < 3).map((e) => e.id),
              baseline,
            );
            assert.equal(
              p.agents,
              p.order.reduce((k, e) => k + e.gain, 0),
            );
            assert.equal(
              p.seconds,
              p.order.reduce((k, e) => k + e.setup + e.cost, 0),
            );
            assert(p.seconds <= budget);
          }
          results.push([
            budget,
            baseline,
            plans.map((p) => [
              p.policy,
              p.order.map((e) => e.id),
              p.agents,
              p.seconds,
              p.warnings.length,
              p.bounded,
            ]),
          ]);
        }
        out(["slot", n, structure, i, s, results]);
      }
    }
}
function stream(rate, seed) {
  const r = random(seed),
    cards = [],
    jobs = [];
  for (let day = 0; day < 28; day++) {
    for (let c = 0; c < rate; c++) {
      const i = cards.length;
      const h = Math.floor(r() * D);
      const x = card(r, i, BASE + day * D + h);
      if (r() < 0.04) x.due = x.issued + 6 * H;
      const deps = [x.id];
      if (c > 0 && r() < 0.45) deps.push(cards[i - 1].id);
      cards.push(x);
      jobs.push(job(i, ...deps));
    }
  }
  return { cards, jobs };
}
function simulate(
  base,
  policy,
  budget = 840,
  hours = [11, 14, 17, 20],
  audit = null,
) {
  const { cards, jobs } = base;
  const end = BASE + 28 * D;
  const done = new Map();
  const pending = new Map();
  const waiting = new Map();
  const ordered = [...cards].sort((a, b) => a.issued - b.issued);
  const ready = jobs.map((j) =>
    Math.max(...j.needs.map((id) => cards[Number(id.slice(1))].issued)),
  );
  let ci = 0,
    time = 0,
    switches = 0,
    flags = 0,
    bounded = 0,
    mode = 0,
    open = 0;
  let used = 0;
  const arrivals = jobs
    .map((j, i) => [ready[i], j])
    .sort((a, b) => a[0] - b[0]);
  let ji = 0;
  for (let d = 0; d < 28; d++)
    for (const [index, h] of hours.entries()) {
      const gap = hours[index + 1] ?? hours[0] + 24;
      const now = BASE + d * D + h * H - budget;
      while (ci < ordered.length && ordered[ci].issued <= now) {
        const c = ordered[ci++];
        pending.set(c.id, c);
      }
      while (ji < arrivals.length && arrivals[ji][0] <= now) {
        const j = arrivals[ji++][1];
        waiting.set(j.id, j);
      }
      const work = [];
      for (const [id, j] of waiting) {
        const needs = j.needs.filter((q) => !done.has(q));
        if (needs.length) work.push({ ...j, needs });
        else waiting.delete(id);
      }
      const count = pending.size;
      if (!count) continue;
      const p = plan(
        {
          version: 1,
          label: "trial",
          now,
          cards: [...pending.values()],
          jobs: work,
        },
        { budget, policy, next: (gap - h) * H },
      );
      time += p.seconds;
      switches += p.switches;
      flags += p.warnings.length;
      bounded += Number(p.bounded);
      mode += Number(p.backlog);
      open++;
      for (const x of p.order) {
        done.set(x.id, now + x.finish);
        pending.delete(x.id);
      }
      assert.equal(count, pending.size + p.order.length);
      used += p.agents;
    }
  if (audit) audit(done);
  const delays = cards.map((c) => (done.get(c.id) ?? end) - c.issued);
  const mature = cards
    .map((c, i) => [c, delays[i]])
    .filter(([c]) => c.issued < end - D);
  const difficult = mature.filter(([c]) => c.seconds === 180);
  const late = (arr) => arr.filter(([c, t]) => t > D || !done.has(c.id)).length;
  const finished = jobs.filter((j) => j.needs.every((q) => done.has(q))).length;
  assert.equal(finished, used);
  assert.equal(ordered.length - ci + pending.size, cards.length - done.size);
  return {
    total: cards.length,
    done: done.size,
    waiting: cards.length - done.size,
    deadlineCount: cards.filter((c) => c.due !== undefined && c.due <= end)
      .length,
    deadlineMiss: cards.filter(
      (c) =>
        c.due !== undefined &&
        c.due <= end &&
        (!done.has(c.id) || done.get(c.id) > c.due),
    ).length,
    finished,
    den: mature.length,
    late: late(mature),
    hard: difficult.length,
    hardLate: late(difficult),
    maxHours: Math.max(...delays) / H,
    workMins: time / 60 / 28,
    swaps: switches / 28,
    flags,
    bounded,
    mode,
    open,
  };
}
function streams(reps) {
  for (const rate of [8, 20, 36, 48])
    for (let i = 0; i < reps; i++) {
      const base = stream(rate, 420098 + rate * 7325 + (i + 1) * 5119);
      out(["stream", rate, i, policies.map((p) => [p, simulate(base, p)])]);
    }
}
function calibration(reps) {
  for (const scenario of ["nominal", "overrun", "noise", "drift"])
    for (let i = 0; i < reps; i++) {
      const r = random(102567 + i * 4937);
      const log = { version: 1, samples: [] };
      let rows = [];
      for (let t = 0; t < 80; t++) {
        const nominal = [45, 90, 180][Math.floor(r() * 3)];
        const { factor, n } = calibrate(log).choice;
        const ratio =
          scenario === "nominal"
            ? 1
            : scenario === "overrun"
              ? 4 / 3
              : scenario === "noise"
                ? [2 / 3, 1, 1, 4 / 3][Math.floor(r() * 4)]
                : t < 40
                  ? 1
                  : 4 / 3;
        const active = Math.round(nominal * ratio);
        rows.push([nominal, Math.ceil(nominal * factor), active, n]);
        log.samples.push({
          nonce: t.toString(16).padStart(32, "0"),
          kind: "choice",
          active,
          nominal,
        });
      }
      out(["calibration", scenario, i, rows]);
    }
}
const minimal = process.argv.includes("--small");
if (process.argv.includes("slots")) slots(minimal ? 2 : 200);
if (process.argv.includes("streams")) streams(minimal ? 1 : 60);
if (process.argv.includes("calibration")) calibration(minimal ? 2 : 100);

export { stream, simulate, random, snapshot, card };
