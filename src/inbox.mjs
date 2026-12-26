// Portable triage. Arrival and wait time are never features of the effort estimate.
import { validate, plan } from "./engine.mjs";

const validateFlag = (x) => {
  if (!x) throw new Error("inbox");
};
const shape = (v, keys) =>
  v &&
  typeof v === "object" &&
  !Array.isArray(v) &&
  Object.keys(v).every((k) => keys.includes(k));
const goodName = (s) =>
  typeof s === "string" &&
  s === s.trim() &&
  s.length > 0 &&
  s.length <= 96 &&
  !/[\x00-\x1f\x7f]/.test(s);

// The portable file format can't enable integrations or specify commands.
export function inboxFile(value) {
  if (value?.cards) value = { version: 1, snapshot: value };
  validateFlag(
    shape(value, [
      "version",
      "snapshot",
      "observations",
      "media",
      "offsetMinutes",
    ]) && value.version === 1,
  );
  prepareInbox(value.snapshot, value);
  return value;
}

export function estimateDecision(card, images = 0) {
  validateFlag(Number.isSafeInteger(images) && images >= 0 && images <= 1000);
  validateFlag(card && ["approval", "choice", "review"].includes(card.kind));
  if (card.seconds !== undefined) {
    validateFlag(
      Number.isInteger(card.seconds) &&
        card.seconds >= 1 &&
        card.seconds <= 86400,
    );
    return { method: "given", seconds: card.seconds };
  }
  const asks = card.prompts ?? [];
  const additional = Math.max(0, asks.length - 1);
  const options = asks.reduce(
    (n, p) => n + Math.max(0, p.options.length - 2),
    0,
  );
  // Reading is a transparent allowance, not a prediction trained on response gaps.
  const length = [
    card.title,
    card.detail,
    ...asks.flatMap((p) => [p.text, ...p.options]),
  ].reduce((n, t) => n + (t ? Array.from(t.trim()).length : 0), 0);
  const base = { choice: 30, review: asks.length ? 60 : 90, approval: 90 }[
    card.kind
  ];
  const reading = Math.max(0, Math.ceil(length / 160) - 1) * 15;
  const extraQuestions = additional * 30;
  const extraOptions = options * 10;
  const inspection = images * 30;
  const total = base + reading + extraQuestions + extraOptions + inspection;
  return {
    method: "rule",
    seconds: Math.min(total, 1800),
    base,
    reading,
    extraQuestions,
    extraOptions,
    inspection,
    capped: total > 1800,
  };
}

// Accept only complete, labelled lines and a caller-supplied local offset.
// No free-form dates, inferred year, default end of day, chained or conflicting deadlines.
export function deadlineHint(card, offsetMinutes) {
  if (card.due !== undefined) return { method: "given", due: card.due };
  if (offsetMinutes === undefined) return { method: "unknown" };
  validateFlag(
    Number.isInteger(offsetMinutes) && Math.abs(offsetMinutes) <= 840,
  );
  const texts = [
    card.title,
    ...(card.prompts ?? []).map((p) => p.text),
    card.detail,
  ];
  const found = new Set();
  let invalid = false;
  const offset = offsetMinutes * 60;
  for (const text of texts)
    for (const source of (text ?? "").split(/\r?\n/)) {
      const line = source.normalize("NFKC").trim();
      if (!/^(?:回答期限|期限|締切|締め切り|due|deadline)\s*:/i.test(line))
        continue;
      const m = line.match(
        /^(?:回答期限|期限|締切|締め切り|due|deadline)\s*:\s*(?:(今日|明日|本日)|(\d{4})[-/](\d{1,2})[-/](\d{1,2}))\s+(\d{1,2}):(\d{2})(?:\s*(JST|UTC))?$/i,
      );
      if (
        !m ||
        +m[5] > 23 ||
        +m[6] > 59 ||
        (m[1] && !Number.isSafeInteger(card.issued))
      ) {
        invalid = true;
        continue;
      }
      const zone = m[7] ? (m[7].toUpperCase() === "UTC" ? 0 : 32400) : offset;
      let start;
      if (m[1])
        start =
          (Math.floor((card.issued + zone) / 86400) + Number(m[1] === "明日")) *
          86400;
      else {
        start = Date.UTC(+m[2], +m[3] - 1, +m[4]) / 1000;
        const day = new Date(start * 1000);
        if (
          day.getUTCFullYear() !== +m[2] ||
          day.getUTCMonth() + 1 !== +m[3] ||
          day.getUTCDate() !== +m[4]
        ) {
          invalid = true;
          continue;
        }
      }
      const due = start + 3600 * +m[5] + 60 * +m[6] - zone;
      if (!Number.isSafeInteger(due) || due < 0 || due > 253402300799)
        invalid = true;
      else found.add(due);
    }
  if (invalid || found.size > 1) return { method: "ambiguous" };
  if (!found.size) return { method: "unknown" };
  return { method: "label", due: [...found][0] };
}

export function prepareInbox(
  snapshot,
  { observations = [], media = [], offsetMinutes, inferred = true } = {},
) {
  validate(snapshot);
  validateFlag(
    (offsetMinutes === undefined ||
      (Number.isInteger(offsetMinutes) && Math.abs(offsetMinutes) <= 840)) &&
      Array.isArray(observations) &&
      observations.length <= 2048 &&
      typeof inferred === "boolean",
  );
  const cards = new Map();
  const estimates = [];
  validateFlag(Array.isArray(media) && media.length <= snapshot.cards.length);
  const images = new Map();
  const revisions = new Map(snapshot.cards.map((c) => [c.id, c.revision]));
  for (const hint of media) {
    validateFlag(
      shape(hint, ["id", "revision", "images"]) &&
        revisions.has(hint.id) &&
        Number.isSafeInteger(hint.revision) &&
        revisions.get(hint.id) === hint.revision &&
        !images.has(hint.id) &&
        Number.isInteger(hint.images),
    );
    images.set(hint.id, hint.images);
  }
  for (const card of snapshot.cards) {
    const effort = estimateDecision(card, images.get(card.id)),
      deadline = deadlineHint(card, offsetMinutes);
    const filled = { ...card, seconds: effort.seconds };
    if (deadline.due !== undefined) filled.due = deadline.due;
    estimates.push({ id: card.id, effort, deadline });
    cards.set(card.id, filled);
  }
  const explicit = new Set(snapshot.jobs.map((x) => x.id));
  const known = new Set();
  const jobs = [...snapshot.jobs],
    evidence = [],
    ignored = [];
  for (const obs of observations) {
    validateFlag(
      shape(obs, ["id", "scope", "state", "via", "at", "refs"]) &&
        goodName(obs.id) &&
        goodName(obs.scope) &&
        !known.has(obs.id) &&
        ["waiting", "blocked", "working", "done", "unknown"].includes(
          obs.state,
        ) &&
        ["session", "link", "thread"].includes(obs.via) &&
        Number.isSafeInteger(obs.at) &&
        obs.at >= 0 &&
        obs.at <= snapshot.now &&
        Array.isArray(obs.refs) &&
        obs.refs.length <= 192,
    );
    validateFlag(
      obs.refs.every(
        (x) =>
          shape(x, ["id", "revision"]) &&
          goodName(x.id) &&
          Number.isSafeInteger(x.revision) &&
          x.revision > 0,
      ),
    );
    known.add(obs.id);
    if (explicit.has(obs.id)) continue;
    if (!["waiting", "blocked"].includes(obs.state)) continue;
    const reject = (reason) => ignored.push({ id: obs.id, reason });
    const refs = obs.refs;
    if (!refs.length || (obs.via === "thread" && refs.length !== 1)) {
      reject("ambiguous");
      continue;
    }
    const ids = refs.map((x) => x.id);
    if (
      new Set(ids).size !== refs.length ||
      !refs.every((x) => {
        const c = cards.get(x.id);
        return (
          c &&
          c.scope === obs.scope &&
          Number.isSafeInteger(x.revision) &&
          c.revision === x.revision &&
          c.issued <= obs.at
        );
      })
    ) {
      reject("mismatch");
      continue;
    }
    if (!inferred) {
      reject("disabled");
      continue;
    }
    jobs.push({ id: obs.id, scope: obs.scope, needs: ids });
    evidence.push({ id: obs.id, via: obs.via, needs: ids });
  }
  const queue = validate({
    ...snapshot,
    cards: [...cards.values()],
    jobs,
    unconfirmed: (snapshot.unconfirmed ?? 0) + ignored.length,
  });
  return { queue, estimates, evidence, ignored };
}

export function triage(snapshot, signals = {}, options = {}, timings) {
  const { queue, estimates, evidence, ignored } = prepareInbox(
    snapshot,
    signals,
  );
  const schedule = plan(
    queue,
    { policy: "steady", typical: true, ...options },
    timings,
  );
  const selected = new Set(schedule.order.map((c) => c.id));
  const inferred = new Set(evidence.map((e) => e.id));
  const covered = queue.jobs.filter((j) =>
    j.needs.every((id) => selected.has(id)),
  );
  const inferredReady = covered.filter((j) => inferred.has(j.id)).length;
  return {
    queue,
    estimates,
    evidence,
    ignored,
    schedule,
    inferredReady,
    declaredReady: covered.length - inferredReady,
  };
}

// A plan has ids and reasoning, but no free-form question, option or answer bodies.
export function inboxSummary(result) {
  const { queue, schedule, ...rest } = result;
  return { ...schedule, ...rest };
}
