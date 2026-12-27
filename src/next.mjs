// A choice among independent starting points, not a sequence of completed work.
// Always derive eligibility, tiers and calibrated effort from the same triage run.
export function alternatives({ queue, schedule, evidence }) {
  const byId = new Map(queue.cards.map((c) => [c.id, c]));
  const implied = new Set(evidence.map((o) => o.id));
  const gains = new Map();
  for (const job of queue.jobs) {
    if (job.needs.length !== 1) continue;
    const id = job.needs[0],
      g = gains.get(id) ?? { declared: 0, inferred: 0 };
    if (implied.has(job.id)) g.inferred++;
    else g.declared++;
    gains.set(id, g);
  }
  const all = [...schedule.order, ...schedule.left].map((e) => {
    const c = byId.get(e.id);
    const { declared = 0, inferred = 0 } = gains.get(e.id) ?? {};
    return {
      id: e.id,
      revision: c.revision ?? null,
      kind: c.kind,
      seconds: e.cost,
      tier: e.tier,
      due: c.due ?? null,
      recent: e.recent,
      late: c.due !== undefined && schedule.now + e.cost > c.due,
      declared,
      inferred,
    };
  });
  const ageOrder = (a, b) =>
    byId.get(a.id).issued - byId.get(b.id).issued ||
    (a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  // A pinned or due request retains its place even when it takes longer
  // than the planner's default five-minute slot. Protect old requests too.
  return all.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.tier < 2)
      return (a.due ?? Infinity) - (b.due ?? Infinity) || ageOrder(a, b);
    if (a.tier === 2) return ageOrder(a, b);
    return (
      Number(b.recent) - Number(a.recent) ||
      b.declared - a.declared ||
      b.inferred - a.inferred ||
      a.seconds - b.seconds ||
      ageOrder(a, b)
    );
  });
}

// No question, title, options, reply text or action target leaves through this API.
export function nextDecision(result, { withinBudget = false } = {}) {
  if (typeof withinBudget !== "boolean") throw Error("settings");
  const { schedule } = result,
    list = alternatives(result);
  const suggestion = withinBudget
    ? list.find((e) => e.id === schedule.order[0]?.id)
    : list[0];
  const first = suggestion ?? null;
  const warnings = withinBudget
    ? schedule.left.filter((e) => e.tier < 3).length
    : 0;
  return {
    now: schedule.now,
    budget: withinBudget ? schedule.budget : null,
    eligible: list.length,
    held: schedule.snoozed + schedule.omitted,
    deferredRisk: schedule.deferredRisk,
    attentionOutsideBudget: warnings,
    state: first ? "ready" : list.length ? "no-fit" : "empty",
    minimumSeconds: list.length
      ? Math.min(...list.map((c) => c.seconds))
      : null,
    first,
  };
}
