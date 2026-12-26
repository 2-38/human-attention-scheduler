// Separate rolling harness. The reference rows are checked against the original simulator.
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import assert from "node:assert/strict";
import { stream, simulate, random } from "./study.mjs";
import { allowance, plan } from "../src/engine.mjs";
const BASE = 1800000000,
  H = 3600,
  D = 24 * H,
  END = BASE + 28 * D,
  TIME = 56 * 60;
const patterns = {
  original: [11, 14, 17, 20],
  day: [8, 12, 16, 20],
  wide: [8, 13, 18, 22],
  three: [8, 14, 20],
};
const hour = (t) => ((t - BASE) % D) / H;
export function shift(w, profile, seed) {
  if (profile === "uniform") return w;
  assert(["cluster", "evening"].includes(profile));
  const r = random(seed);
  return {
    jobs: w.jobs,
    cards: w.cards.map((c) => {
      const burst = r() < 0.8;
      const group = Math.floor(r() * 3),
        frac = r();
      const s =
        profile === "cluster"
          ? (9 + group * 4) * H + Math.floor(frac * 1800)
          : 18 * H + 2700 + Math.floor(frac * 2700);
      const issued = burst
        ? BASE + Math.floor((c.issued - BASE) / D) * D + s
        : c.issued;
      const x = { ...c, issued };
      if (c.due !== undefined) x.due = issued + 6 * H;
      return x;
    }),
  };
}
export function measure(w, pattern, flex, protect = false) {
  const hours = patterns[pattern],
    even = TIME / hours.length,
    cap = 1680;
  const arrived = new Map(),
    work = new Map(),
    ends = new Map();
  const cards = [...w.cards].sort((a, b) => a.issued - b.issued);
  const by = new Map(cards.map((c) => [c.id, c]));
  const links = w.jobs
    .map((j) => [Math.max(...j.needs.map((id) => by.get(id).issued)), j])
    .sort((a, b) => a[0] - b[0]);
  let ci = 0,
    ji = 0,
    spend = 0,
    peak = 0,
    maxDay = 0,
    first = 0,
    last = 0,
    over = 0,
    open = 0;
  const seconds = Array(hours.length).fill(0);
  for (let day = 0; day < 28; day++) {
    let debited = 0;
    for (const [index, h] of hours.entries()) {
      const t = BASE + day * D + h * H - 840;
      const future = hours.length - 1 - index;
      const offer = flex
        ? allowance({
            remaining: TIME - debited,
            later: future,
            floor: even / 2,
            lastFloor: protect ? even : even / 2,
            cap,
          }).budget
        : even;
      assert(
        offer >= (protect && !future ? even : even / 2) &&
          offer <= cap &&
          TIME - debited - offer >=
            ((future + Number(future > 0 && protect)) * even) / 2,
      );
      while (ci < cards.length && cards[ci].issued <= t) {
        const c = cards[ci++];
        arrived.set(c.id, c);
      }
      while (ji < links.length && links[ji][0] <= t) {
        const j = links[ji++][1];
        work.set(j.id, j);
      }
      const jobs = [];
      for (const [id, j] of work) {
        const needs = j.needs.filter((k) => !ends.has(k));
        if (needs.length) jobs.push({ ...j, needs });
        else work.delete(id);
      }
      if (!arrived.size) continue;
      const snapshot = {
        version: 1,
        label: "busy",
        now: t,
        cards: [...arrived.values()],
        jobs,
      };
      const p = plan(snapshot, {
        policy: "steady",
        budget: offer,
        next: ((hours[index + 1] ?? hours[0] + 24) - h) * H,
      });
      let sec = 0,
        prev;
      for (const entry of p.order) {
        const c = arrived.get(entry.id);
        assert(c && !ends.has(c.id) && c.issued <= t);
        sec += c.seconds + (prev && prev !== c.topic ? 30 : 0);
        assert.equal(sec, entry.finish);
        ends.set(c.id, t + sec);
        arrived.delete(c.id);
        prev = c.topic;
      }
      assert.equal(sec, p.seconds);
      assert(sec <= offer);
      debited += sec;
      seconds[index] += sec;
      spend += sec;
      peak = Math.max(peak, sec);
      maxDay = Math.max(maxDay, debited);
      if (!index) first += sec;
      if (!future) last += sec;
      if (sec > even) over++;
      if (sec) open++;
    }
    assert(debited <= TIME);
  }
  assert.equal(arrived.size + ends.size + cards.length - ci, cards.length);
  assert.equal(
    seconds.reduce((a, b) => a + b, 0),
    spend,
  );
  const out = {
    spend,
    peak,
    first,
    last,
    maxDay,
    over,
    open,
    possible: hours.length * 28,
    waiting: cards.length - ends.size,
    den: 0,
    late: 0,
    hard: 0,
    hardLate: 0,
    pm: 0,
    pmLate: 0,
    deadlineCount: 0,
    deadlineMiss: 0,
  };
  for (const c of cards) {
    const until = ends.get(c.id) ?? Infinity;
    if (c.issued < END - D) {
      const late = Number(until > c.issued + D);
      out.den++;
      out.late += late;
      if (c.seconds === 180) {
        out.hard++;
        out.hardLate += late;
      }
      if (hour(c.issued) >= 17 && hour(c.issued) < 20) {
        out.pm++;
        out.pmLate += late;
      }
    }
    if (c.due <= END) {
      out.deadlineCount++;
      out.deadlineMiss += Number(until > c.due);
    }
  }
  if (pattern === "original" && !flex) {
    const other = simulate(w, "steady");
    for (const k of [
      "den",
      "late",
      "hard",
      "hardLate",
      "waiting",
      "deadlineCount",
      "deadlineMiss",
    ])
      assert.equal(out[k], other[k]);
    assert.equal(spend / 60 / 28, other.workMins);
  }
  return out;
}
if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const num = process.argv.includes("--small") ? 1 : 100;
  const reserveStudy = process.argv.includes("--reserve");
  for (const rate of [20, 32, 36, 48]) {
    if (
      process.argv[2] &&
      !process.argv[2].startsWith("-") &&
      +process.argv[2] !== rate
    )
      continue;
    for (let i = 0; i < num; i++) {
      const seed =
        (reserveStudy ? 63532111 : 34287201) + rate * 9059 + i * 10111;
      const base = stream(rate, seed);
      for (const profile of ["uniform", "cluster", "evening"]) {
        const w = shift(base, profile, seed + 7802123);
        for (const pattern of Object.keys(patterns))
          for (const flex of reserveStudy
            ? [false, true, "guard"]
            : [false, true]) {
            const m = measure(w, pattern, !!flex, flex === "guard");
            console.log(
              JSON.stringify({ rate, i, profile, pattern, flex, ...m }),
            );
          }
      }
    }
  }
}
