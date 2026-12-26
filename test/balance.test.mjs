import assert from "node:assert/strict";
import { test } from "node:test";
import { allowance } from "../src/engine.mjs";
import { measure, shift } from "../research/balance.mjs";
import { stream } from "../research/study.mjs";

test("daily offers protect future availability and bound duration", () => {
  assert.deepEqual(
    allowance({ remaining: 30, later: 2, floor: 7, lastFloor: 14, cap: 28 }),
    { budget: 9, reserve: 21, short: 0 },
  );
  assert.deepEqual(
    allowance({ remaining: 13, later: 1, floor: 7, lastFloor: 14, cap: 28 }),
    { budget: 0, reserve: 14, short: 1 },
  );
  assert.deepEqual(
    allowance({ remaining: 25, later: 0, floor: 7, lastFloor: 14, cap: 28 }),
    { budget: 25, reserve: 0, short: 0 },
  );
  assert.throws(() =>
    allowance({ remaining: 50, later: 1, floor: 7, lastFloor: 2, cap: 28 }),
  );
  for (const n of [3, 4]) {
    for (let remaining = 0; remaining <= 3360; remaining += 5)
      for (let later = 0; later < n; later++) {
        const a = allowance({ remaining, later, floor: 1680 / n, cap: 1680 });
        assert(a.budget >= 0 && a.budget <= 1680);
        assert.equal(
          a.budget,
          Math.min(1680, Math.max(0, remaining - (later * 1680) / n)),
        );
        assert.equal(Math.max(0, a.reserve - remaining), a.short);
      }
  }
  for (const [k, v] of [
    ["floor", -1],
    ["cap", 0],
    ["remaining", 0.5],
    ["later", -1],
    ["later", 97],
  ])
    assert.throws(() =>
      allowance({ floor: 420, later: 1, cap: 1680, remaining: 3360, [k]: v }),
    );
});
test("profiles change clock only, no day-level leak and original 4 openings match previous harness", () => {
  const w = stream(5, 775);
  for (const p of ["cluster", "uniform", "evening"]) {
    const x = shift(w, p, 67877);
    assert.deepEqual(x.jobs, w.jobs);
    x.cards.forEach((c, i) => {
      const b = w.cards[i];
      assert.equal(c.seconds, b.seconds);
      assert.equal(c.topic, b.topic);
      assert.equal(
        Math.floor((c.issued - 1800000000) / 86400),
        Math.floor((b.issued - 1800000000) / 86400),
      );
      assert.equal(c.due != null, b.due != null);
      if (c.due) assert.equal(c.due - c.issued, 21600);
    });
    const a = measure(x, "original", false);
    assert.equal(a.den, 135);
    assert(a.peak <= 840);
    assert.equal(a.over, 0);
    const b = measure(x, "three", true);
    assert.equal(b.possible, 84);
    assert(b.peak <= 1680 && b.maxDay <= 3360);
  }
});
