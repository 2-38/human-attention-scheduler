import { stream, simulate } from "./study.mjs";
import assert from "node:assert/strict";
const BASE = 1800000000,
  H = 3600,
  DAY = H * 24,
  END = BASE + 28 * DAY,
  budget = 840;
const cases = [
  [11, 14, 17, 20],
  [8, 12, 16, 20],
  [8, 13, 18, 22],
  [6, 12, 18, 24],
];
for (const rate of [20, 32, 36, 48])
  for (let i = 0; i < (process.argv.includes("--small") ? 1 : 100); i++) {
    const base = stream(rate, 5127327 + rate * 2309 + i * 4049);
    for (const hours of cases) {
      const ds = base.cards.filter((c) => c.due <= END);
      const starts = Array.from({ length: 28 }, (_, day) =>
        hours.map((h) => BASE + day * DAY + h * H - budget),
      ).flat();
      const row = {
        rate,
        i,
        hours: hours.join("-"),
        deadlines: ds.length,
        day: 0,
        dayMiss: 0,
        miss: 0,
        impossible: 0,
        continuousMiss: 0,
        zeroMiss: 0,
      };
      const result = simulate(base, "steady", budget, hours, (done) => {
        for (const q of ds) {
          const hour = ((q.issued - BASE) % DAY) / H;
          const missed = !done.has(q.id) || done.get(q.id) > q.due;
          const feasible = starts.some(
            (t) => t >= q.issued && t + q.seconds <= q.due,
          );
          const continuous = starts.some(
            (t) =>
              Math.max(t, q.issued) + q.seconds <= Math.min(q.due, t + budget),
          );
          const possible = starts.some((t) => t >= q.issued && t <= q.due);
          if (!feasible) assert(missed);
          if (!possible || !continuous) assert(!feasible);
          row.impossible += +!feasible;
          row.zeroMiss += +!possible;
          row.continuousMiss += +!continuous;
          row.miss += +missed;
          if (hour >= 9 && hour < 20) {
            row.day++;
            row.dayMiss += +missed;
          }
        }
      });
      assert.equal(row.miss, result.deadlineMiss);
      assert.equal(row.deadlines, result.deadlineCount);
      Object.assign(row, {
        late: result.late,
        den: result.den,
        hard: result.hard,
        hardLate: result.hardLate,
        maxH: result.maxHours,
        unanswered: result.waiting,
      });
      console.log(JSON.stringify(row));
    }
  }
