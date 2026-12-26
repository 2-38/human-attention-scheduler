// Portable observation log. There is no path here that can answer or approve anything.
import { isDeepStrictEqual } from "node:util";
import { validate } from "./engine.mjs";

function requireValid(x) {
  if (!x) throw new Error("events");
}
function fields(value, allowed) {
  requireValid(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => allowed.includes(k)),
  );
}
function usableId(x) {
  return (
    typeof x === "string" &&
    x.length > 0 &&
    x.length <= 96 &&
    x.trim() === x &&
    !/[\x00-\x1f\x7f]/.test(x)
  );
}
function positive(n) {
  return Number.isSafeInteger(n) && n > 0;
}

export function materialize(feed, cutoff = feed.now) {
  fields(feed, ["version", "label", "now", "events"]);
  const { label, version, now, events } = feed;
  validate({ version, label, now, cards: [], jobs: [] });
  requireValid(
    Array.isArray(events) &&
      events.length <= 10000 &&
      Number.isSafeInteger(cutoff) &&
      cutoff >= 0 &&
      cutoff <= now,
  );
  const history = new Map(),
    cards = new Map(),
    jobs = new Map(),
    actors = new Map(),
    lastRev = new Map();
  let time = 0,
    invalidated = 0,
    duplicates = 0;
  function invalidate(id) {
    // A new revision or a close invalidates the *agent observation*, not the work.
    // Without a fresh observation, never count an agent as cleared or still blocked.
    for (const [k, row] of jobs)
      if (row.needs.includes(id)) {
        jobs.delete(k);
        invalidated++;
      }
  }
  for (const e of events) {
    requireValid(e && Number.isSafeInteger(e.at) && e.at >= 0 && e.at <= now);
    if (e.at > cutoff) continue;
    if (history.has(e.seq)) {
      requireValid(isDeepStrictEqual(e, history.get(e.seq)));
      duplicates++;
      continue;
    }
    requireValid(
      e.seq === history.size + 1 &&
        e.at >= time &&
        usableId(e.id) &&
        positive(e.revision),
    );
    history.set(e.seq, e);
    time = e.at;
    const base = ["seq", "at", "type", "id", "revision"];
    if (e.type === "ask") {
      fields(e, [...base, "card"]);
      const c = e.card;
      requireValid(
        c &&
          typeof c === "object" &&
          !Array.isArray(c) &&
          !["id", "issued", "revision"].some((k) => Object.hasOwn(c, k)),
      );
      const previous = lastRev.get(e.id);
      requireValid(e.revision === (previous?.revision ?? 0) + 1);
      if (previous) {
        requireValid(c.scope === previous.scope && c.kind === previous.kind);
        invalidate(e.id);
      }
      const item = { ...c, id: e.id, issued: e.at, revision: e.revision };
      validate({ version, label, now: e.at, cards: [item], jobs: [] });
      cards.set(e.id, item);
      lastRev.set(e.id, { scope: c.scope, kind: c.kind, revision: e.revision });
    } else if (e.type === "closed") {
      fields(e, base);
      requireValid(cards.get(e.id)?.revision === e.revision);
      invalidate(e.id);
      cards.delete(e.id);
    } else if (e.type === "blocked") {
      fields(e, [...base, "scope", "needs"]);
      const prev = actors.get(e.id);
      requireValid(
        e.revision === (prev?.revision ?? 0) + 1 &&
          (!prev || prev.scope === e.scope),
      );
      requireValid(
        usableId(e.scope) &&
          Array.isArray(e.needs) &&
          e.needs.length > 0 &&
          e.needs.length <= 192,
      );
      const needs = e.needs.map((ref) => {
        fields(ref, ["id", "revision"]);
        const c = cards.get(ref.id);
        requireValid(c && c.scope === e.scope && c.revision === ref.revision);
        return ref.id;
      });
      requireValid(new Set(needs).size === needs.length);
      jobs.set(e.id, { id: e.id, scope: e.scope, needs });
      actors.set(e.id, { scope: e.scope, revision: e.revision });
    } else if (e.type === "released") {
      fields(e, base);
      requireValid(
        actors.get(e.id)?.revision === e.revision && !actors.get(e.id).ended,
      );
      jobs.delete(e.id);
      actors.get(e.id).ended = true;
    } else throw new Error("events");
    requireValid(cards.size <= 2048 && jobs.size <= 2048);
  }
  return {
    snapshot: validate({
      version,
      label,
      now: cutoff,
      cards: [...cards.values()],
      jobs: [...jobs.values()],
      unconfirmed: [...actors.entries()].filter(
        ([id, a]) => !a.ended && !jobs.has(id),
      ).length,
    }),
    audit: { lastSeq: history.size, duplicates, invalidated },
  };
}
