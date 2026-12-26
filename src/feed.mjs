// Foreground protocol: one full frame per line, one corresponding result.
// Keep the expected source keys and monotonic clocks. Never reuse question content across frames.
import { once } from "node:events";
import { prepareInbox, inboxFile } from "./inbox.mjs";
import { plan } from "./engine.mjs";
import { aggregate } from "./pool.mjs";

const valid = (x) => {
  if (!x) throw Error("frame");
};
const only = (item, allowed) =>
  item &&
  typeof item === "object" &&
  !Array.isArray(item) &&
  Object.keys(item).every((k) => allowed.includes(k));
const clock = (x) => Number.isSafeInteger(x) && x >= 0 && x <= 253402300799;
const defaults = { policy: "steady", typical: true };
const empty = { version: 1, label: "input", now: 0, cards: [], jobs: [] };

export function createFeed(options = {}, log, { inferred = true } = {}) {
  valid(typeof inferred === "boolean");
  const settings = { ...defaults, ...options };
  valid(!Object.hasOwn(settings, "now"));
  // Validate even if every source happens to be down at startup.
  plan(empty, settings, log);
  let previous = 0,
    now = 0;
  const expected = new Set();
  const latest = new Map();
  return (frame) => {
    valid(
      only(frame, ["version", "seq", "at", "sources"]) &&
        frame.version === 1 &&
        Number.isSafeInteger(frame.seq) &&
        frame.seq > previous &&
        clock(frame.at) &&
        frame.at >= now &&
        Array.isArray(frame.sources) &&
        frame.sources.length > 0 &&
        frame.sources.length <= 32,
    );
    const sources = new Map();
    for (const s of frame.sources) {
      valid(
        only(s, ["key", "input"]) &&
          typeof s.key === "string" &&
          /^[a-z][a-z0-9_-]{0,19}$/.test(s.key) &&
          !sources.has(s.key) &&
          Object.hasOwn(s, "input"),
      );
      sources.set(s.key, s.input);
    }
    const keys = [...new Set([...expected, ...sources.keys()])].sort();
    valid(keys.length <= 32);
    const updates = new Map(),
      coverage = [],
      entries = [],
      estimates = [],
      evidence = [],
      ignored = [];
    const globalIds = new Set();
    for (const key of keys) {
      const data = sources.get(key);
      if (data == null) {
        coverage.push({
          key,
          state: sources.has(key) ? "unavailable" : "missing",
        });
        continue;
      }
      const file = inboxFile(data);
      const at = file.snapshot.now;
      valid(at <= frame.at);
      if (frame.at - at > 120 || at < (latest.get(key) ?? 0)) {
        coverage.push({ key, state: "stale", at });
        continue;
      }
      const row = prepareInbox(file.snapshot, { ...file, inferred });
      const ids = new Set(
        [...file.snapshot.jobs, ...(file.observations ?? [])].map((x) => x.id),
      );
      for (const id of ids) {
        valid(!globalIds.has(id));
        globalIds.add(id);
      }
      updates.set(key, at);
      coverage.push({ key, state: "ok", at, count: row.queue.cards.length });
      // External display names do not identify sources in this protocol.
      entries.push({ key, snapshot: { ...row.queue, label: key } });
      const qualify = (id) => key + "/" + id;
      for (const item of row.estimates)
        estimates.push({ ...item, id: qualify(item.id) });
      for (const item of row.evidence)
        evidence.push({ ...item, needs: item.needs.map(qualify) });
      ignored.push(...row.ignored);
    }
    const result = {
      ok: true,
      seq: frame.seq,
      at: frame.at,
      complete: entries.length === keys.length,
      coverage,
      schedule: null,
    };
    if (entries.length) {
      const { snapshot } = aggregate(entries);
      snapshot.now = frame.at;
      const schedule = plan(snapshot, settings, log);
      const selected = new Set(schedule.order.map((x) => x.id));
      const inferredReady = evidence.filter((x) =>
        x.needs.every((id) => selected.has(id)),
      ).length;
      Object.assign(result, {
        schedule,
        estimates,
        evidence,
        ignored,
        inferredReady,
        declaredReady: schedule.agents - inferredReady,
      });
    }
    // Commit metadata only after all sources and the combined plan validate.
    for (const key of keys) expected.add(key);
    for (const [key, t] of updates) latest.set(key, t);
    now = frame.at;
    previous = frame.seq;
    return result;
  };
}

const LIMIT = 2 * 1024 * 1024;
async function* rows(input) {
  let size = 0,
    chunks = [],
    overflow = false;
  const append = (part) => {
    size += part.length;
    if (size > LIMIT) {
      overflow = true;
      chunks = [];
    }
    if (!overflow && part.length) chunks.push(part);
  };
  const finish = () => {
    const data = overflow ? null : Buffer.concat(chunks, size);
    size = 0;
    chunks = [];
    overflow = false;
    return data;
  };
  for await (const chunk of input) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    for (;;) {
      const end = buffer.indexOf(10, start);
      if (end === -1) {
        append(buffer.subarray(start));
        break;
      }
      append(buffer.subarray(start, end));
      yield finish();
      start = end + 1;
    }
  }
  if (size || overflow) yield finish();
}
export async function follow(input, output, options, log, signals) {
  const next = createFeed(options, log, signals);
  for await (const bytes of rows(input)) {
    let value;
    try {
      valid(bytes);
      value = next(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
    } catch {
      value = { ok: false, error: "invalid-frame", schedule: null };
    }
    if (!output.write(JSON.stringify(value) + "\n"))
      await once(output, "drain");
  }
}
