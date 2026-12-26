import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { materialize } from "../src/events.mjs";
import { plan } from "../src/engine.mjs";
import { render } from "../src/cli.mjs";
const base = JSON.parse(
  readFileSync(new URL("../examples/events.json", import.meta.url)),
);
const add = (...rows) => ({
  ...base,
  events: [
    ...base.events,
    ...rows.map((r, i) => ({ at: base.now, seq: i + 12, ...r })),
  ],
});
const original = base.events.find((e) => e.type === "ask" && e.id === "length");
const rev = {
  type: "ask",
  id: original.id,
  revision: 2,
  card: { ...original.card, title: "変更後の尺" },
};
const actor = {
  type: "blocked",
  scope: "例",
  id: "編集",
  revision: 2,
  needs: [{ id: "length", revision: 2 }],
};
test("at the cutoff no later decision leaks through", () => {
  const now = base.now - 30;
  const old = materialize(base, now);
  assert.deepEqual(old.snapshot, materialize(add(rev, actor), now).snapshot);
  assert.equal(plan(old.snapshot).agents, 4);
  assert.equal(old.audit.lastSeq, 10);
});
test("closed, revised and new dependency declarations require fresh evidence", () => {
  const closed = materialize(base);
  assert.equal(closed.snapshot.unconfirmed, 4);
  assert.equal(closed.snapshot.jobs.length, 2);
  const fresh = materialize(add(rev, actor));
  assert.equal(fresh.snapshot.unconfirmed, 3);
  assert.equal(fresh.snapshot.jobs.length, 3);
  assert.equal(
    fresh.snapshot.cards.find((x) => x.id === "length").title,
    "変更後の尺",
  );
  const clear = materialize(
    add(rev, actor, { type: "released", id: "編集", revision: 2 }),
  );
  assert.equal(clear.snapshot.jobs.length, 2);
  assert.equal(clear.snapshot.unconfirmed, 3);
});
test("strict sequence, idempotent duplicates, no rejection or approval action", () => {
  const duplicate = structuredClone(base);
  duplicate.events.push(base.events[2]);
  assert.equal(materialize(duplicate).audit.duplicates, 1);
  assert.deepEqual(materialize(duplicate).snapshot, materialize(base).snapshot);
  const change = structuredClone(duplicate);
  change.events.at(-1).card.title = "reordered";
  const gap = structuredClone(base);
  gap.events.splice(3, 1);
  for (const bad of [
    change,
    gap,
    add({ ...rev, type: "approved" }),
    add({ ...rev, revision: 3 }),
    add({ ...rev, card: { ...rev.card, kind: "approval" } }),
    add(rev, { ...actor, needs: [{ id: "length", revision: 1 }] }),
    add(rev, { ...actor, scope: "別" }),
    add({ ...rev, at: 1 }),
    add({ ...rev, card: { ...rev.card, allow: true } }),
    add({ type: "closed", id: "length", revision: 1 }),
  ])
    assert.throws(() => materialize(bad));
});
test("rendered content cannot end its data script", () => {
  const { snapshot } = materialize(base);
  snapshot.label = '</script><script src="file:///bad.js">x</script>';
  const html = render({ snapshot });
  assert(!html.includes(snapshot.label));
  assert(html.includes("\\u003c/script"));
  assert(html.includes("connect-src 'none'"));
  assert(!html.includes("<!-- APP -->"));
});
test("uncertain outcomes cannot force a stale job to be counted in input", () => {
  const s = materialize(base).snapshot;
  assert.equal(plan(s).unconfirmed, 4);
  for (const n of ["4", -1, 42.75])
    assert.throws(() => plan({ ...s, unconfirmed: n }));
});
test("deadline priority and prior context do not turn approvals into decisions", () => {
  const s = materialize(base, base.now - 30).snapshot;
  const p = plan(s, { policy: "steady", next: 54000 });
  assert(p.order[0].approval);
  assert(!p.order.some((x) => Object.hasOwn(x, "answer")));
  for (const gap of [900, 10800, 54000]) {
    const k = plan(s, { policy: "steady", next: gap, budget: 120 });
    assert.equal(k.order.length + k.left.length, s.cards.length);
    assert(k.order.every((x) => x.finish <= 120));
  }
});
test("oldest first in delayed mode, then nearby costly work where it fits", () => {
  const s = materialize(base, base.now - 30).snapshot;
  const oldest = s.cards.find((c) => c.id === "tone");
  oldest.issued = s.now - 13 * 3600;
  const p = plan(s, { policy: "steady", budget: 300 });
  assert.equal(p.backlog, true);
  assert.equal(p.order[0].id, "permission");
  assert.equal(p.order[1].id, "tone");
});
