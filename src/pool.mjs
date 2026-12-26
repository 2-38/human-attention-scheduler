// Aggregate explicit, simultaneous snapshots. Sources remain independent.
// One person has one time budget. No service is contacted and no output is sent back.
import { validate } from "./engine.mjs";

function ok(condition) {
  if (!condition) throw Error("pool");
}
export function pool(entries) {
  ok(Array.isArray(entries) && entries.length >= 2);
  return aggregate(entries);
}
// A live frame can have a single responding source. Keep the same identifiers on recovery.
export function aggregate(entries) {
  ok(Array.isArray(entries) && entries.length >= 1 && entries.length <= 32);
  const names = new Set(),
    labels = new Set(),
    agents = new Set();
  const rows = [...entries];
  let lo = Infinity,
    hi = 0;
  for (const row of rows) {
    ok(
      row &&
        typeof row.key === "string" &&
        /^[a-z][a-z0-9_-]{0,19}$/.test(row.key),
    );
    const q = validate(row.snapshot);
    ok(!names.has(row.key) && !labels.has(q.label.trim()));
    names.add(row.key);
    labels.add(q.label.trim());
    lo = Math.min(lo, q.now);
    hi = Math.max(hi, q.now);
    for (const j of q.jobs) {
      // The caller must assign a stable global identity for an agent.
      ok(!agents.has(j.id));
      agents.add(j.id);
    }
  }
  ok(hi - lo <= 120);
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const out = {
    version: 1,
    label: "まとめた一覧（" + rows.length + "件の入力）",
    now: hi,
    cards: [],
    jobs: [],
    omitted: 0,
    unconfirmed: 0,
  };
  for (const { key, snapshot: q } of rows) {
    const qualify = (s) => key + "/" + s;
    out.omitted += q.omitted ?? 0;
    out.unconfirmed += q.unconfirmed ?? 0;
    for (const c of q.cards)
      out.cards.push({
        ...c,
        id: qualify(c.id),
        scope: qualify(c.scope),
        source: c.source ? qualify(c.source) : key,
      });
    for (const j of q.jobs)
      out.jobs.push({
        ...j,
        scope: qualify(j.scope),
        needs: j.needs.map(qualify),
      });
  }
  return {
    snapshot: validate(out),
    audit: {
      sources: rows.map(({ key, snapshot: q }) => ({
        key,
        asOf: q.now,
        cards: q.cards.length,
        agents: q.jobs.length,
      })),
      skewSeconds: hi - lo,
    },
  };
}
