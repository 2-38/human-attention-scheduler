import { stream, simulate, random, snapshot } from "./study.mjs";
import { plan, calibrate } from "../src/engine.mjs";
import assert from "node:assert/strict";
const small = process.argv.includes("--small");
function write(...row) {
  process.stdout.write(JSON.stringify(row) + "\n");
}
for (const rate of [20, 28, 32, 36, 48])
  for (let i = 0; i < (small ? 1 : 100); i++) {
    const w = stream(rate, 2169301 + rate * 3263 + i * 10007);
    for (const policy of ["fifo", "joint", "steady"]) {
      // Same 28-day arrivals, same available time. Extra budgets are sensitivity only.
      for (const budget of policy === "steady" && rate >= 32
        ? [840, 960, 1080, 1200, 1320, 1440]
        : [840]) {
        const m = simulate(w, policy, budget);
        assert(m.workMins <= (4 * budget) / 60);
        assert.equal(m.den, rate * 27);
        assert(m.hardLate <= m.late && m.late <= m.den);
        write("run", rate, i, policy, budget, m);
      }
    }
  }
for (const structure of ["linked", "single", "shared"])
  for (const n of [10, 30, 50, 100])
    for (let i = 0; i < (small ? 2 : 200); i++) {
      const s = snapshot(n, structure, 3561293 + n * 10000 + i * 7907);
      for (const next of [10800, 54000]) {
        const q = ["fifo", "joint", "steady"].map((policy) =>
          plan(s, { budget: 840, policy, next }),
        );
        for (const p of q) {
          const picked = new Set(p.order.map((c) => c.id));
          assert.equal(
            p.agents,
            s.jobs.filter((j) => j.needs.every((k) => picked.has(k))).length,
          );
          assert.equal(
            p.seconds,
            p.order.reduce((a, c) => a + c.cost + c.setup, 0),
          );
          assert.equal(picked.size + p.left.length, s.cards.length);
          write(
            "focus",
            n,
            structure,
            i,
            next,
            p.policy,
            p.agents,
            p.seconds,
            p.order.length,
            p.warnings.length,
            +p.backlog,
            +p.bounded,
          );
        }
      }
    }
for (const scenario of ["nominal", "overrun", "noise", "drift", "rare", "fast"])
  for (let i = 0; i < (small ? 2 : 200); i++) {
    const r = random(8022553 + i * 5711);
    const samples = [];
    for (let j = 0; j < 80; j++) {
      const log = { version: 1, samples };
      const nom = [45, 90, 180][Math.floor(r() * 3)];
      const middle = calibrate(log, true).choice,
        reserve = calibrate(log).choice;
      assert.equal(middle.n, Math.min(15, j));
      assert.equal(reserve.n, Math.min(31, j));
      const draw = r();
      const ratio = {
        nominal: 1,
        overrun: 4 / 3,
        noise: [2 / 3, 1, 1, 4 / 3][Math.floor(draw * 4)],
        drift: j < 40 ? 1 : 4 / 3,
        rare: draw < 0.12 ? 2.5 : 1,
        fast: 2 / 3,
      }[scenario];
      const active = Math.round(nom * ratio);
      write(
        "time",
        scenario,
        i,
        j,
        nom,
        active,
        Math.ceil(nom * middle.factor),
        Math.ceil(nom * reserve.factor),
      );
      samples.push({
        kind: "choice",
        nominal: nom,
        active,
        nonce: j.toString(16).padStart(32, "0"),
      });
    }
  }
