import { plan } from "../src/engine.mjs";
import { snapshot } from "./study.mjs";
import assert from "node:assert/strict";
const budget = 840;
for (const n of [50, 100]) {
  const timings = [];
  for (let i = 0; i < (process.argv.includes("--small") ? 3 : 200); i++) {
    const s = snapshot(n, "linked", 113918323 + n * 17011 + i * 3359);
    const before = plan(s, { budget, policy: "joint" });
    const start = performance.now();
    const p = plan(s, { budget, policy: "joint", refine: true });
    timings.push(performance.now() - start);
    assert(p.agents >= before.agents && p.seconds <= budget);
    const prefix = (x) => x.order.filter((e) => e.tier < 3).map((e) => e.id);
    assert.deepEqual(prefix(before), prefix(p));
    const encode = (x) => ({
      ids: x.order.map((c) => c.id),
      gains: x.agents,
      spent: x.seconds,
      bounded: x.bounded,
      risk: x.warnings.length,
    });
    console.log(
      JSON.stringify({
        n,
        i,
        s,
        prefix: prefix(p),
        first: encode(before),
        second: encode(p),
      }),
    );
  }
  timings.sort((a, b) => a - b);
  console.error(
    JSON.stringify({
      n,
      median: timings[Math.floor(timings.length * 0.5)],
      p95: timings[Math.floor(timings.length * 0.95)],
      max: timings.at(-1),
    }),
  );
}
