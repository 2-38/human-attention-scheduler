// This module is pure. The browser and CLI use these exact bytes.
const HOUR = 3600,
  DAY = 86400,
  LIMIT = 2048,
  MAXWORK = 2048;
const MAX_CLOCK = 253402300799;
const kinds = ["choice", "review", "approval"];
const own = (v, p) => Object.prototype.hasOwnProperty.call(v, p);
function check(ok, key) {
  if (!ok) throw new Error(key);
}
function object(o, keys) {
  check(
    o &&
      typeof o === "object" &&
      !Array.isArray(o) &&
      Object.keys(o).every((k) => keys.includes(k)),
    "fields",
  );
}
function string(s, max = 120) {
  return (
    typeof s === "string" &&
    s.length <= max &&
    s.trim().length > 0 &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)
  );
}
function token(s) {
  return string(s, 96) && s === s.trim() && !/[\t\r\n]/.test(s);
}
function int(n, lo = 0, hi = MAX_CLOCK) {
  return Number.isSafeInteger(n) && n >= lo && n <= hi;
}
function array(a, max) {
  return Array.isArray(a) && a.length <= max;
}
function byTime(a, b) {
  return a.issued - b.issued || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
// Amount on offer. Never assumes all of this time will be used.
export function allowance({ remaining, later, floor, cap, lastFloor = floor }) {
  check(
    int(remaining, 0, DAY) &&
      int(later, 0, 96) &&
      int(floor, 0, DAY) &&
      int(lastFloor, floor, DAY) &&
      int(cap, 1, DAY),
    "allowance",
  );
  const reserve = later ? (later - 1) * floor + lastFloor : 0;
  return {
    budget: Math.min(cap, Math.max(0, remaining - reserve)),
    reserve,
    short: Math.max(0, reserve - remaining),
  };
}
function tag(c) {
  return JSON.stringify([c.scope, c.topic]);
}
export function validate(input) {
  object(input, [
    "version",
    "label",
    "now",
    "cards",
    "jobs",
    "omitted",
    "unconfirmed",
  ]);
  check(
    input.version === 1 && int(input.now) && string(input.label, 150),
    "clock",
  );
  check(array(input.cards, LIMIT) && array(input.jobs, MAXWORK), "size");
  if (own(input, "unconfirmed"))
    check(int(input.unconfirmed, 0, 10000), "unconfirmed");
  if (own(input, "omitted")) check(int(input.omitted, 0, 1000000), "omitted");
  const ids = new Map(),
    agents = new Set();
  for (const c of input.cards) {
    object(c, [
      "id",
      "scope",
      "topic",
      "title",
      "issued",
      "kind",
      "seconds",
      "due",
      "notBefore",
      "urgent",
      "detail",
      "previous",
      "source",
      "revision",
      "prompts",
    ]);
    check(
      token(c.id) &&
        !ids.has(c.id) &&
        token(c.scope) &&
        token(c.topic) &&
        string(c.title, 500),
      "card",
    );
    check(int(c.issued, 0, input.now) && kinds.includes(c.kind), "issued");
    if (own(c, "seconds")) check(int(c.seconds, 1, 86400), "duration");
    if (own(c, "due")) check(int(c.due), "due");
    if (own(c, "urgent")) check(typeof c.urgent === "boolean", "urgent");
    if (own(c, "notBefore")) check(int(c.notBefore), "snooze");
    if (own(c, "detail")) check(string(c.detail, 4000), "detail");
    if (own(c, "source")) check(string(c.source, 150), "source");
    if (own(c, "revision")) check(int(c.revision, 1), "revision");
    if (own(c, "previous")) {
      object(c.previous, ["at", "text"]);
      check(
        int(c.previous.at, 0, c.issued) &&
          (!own(c.previous, "text") || string(c.previous.text, 2000)),
        "previous",
      );
    }
    if (own(c, "prompts")) {
      check(array(c.prompts, 30) && c.prompts.length, "prompts");
      for (const p of c.prompts) {
        object(p, ["text", "options"]);
        check(
          string(p.text, 2000) &&
            array(p.options, 30) &&
            p.options.every((o) => string(o, 1500)),
          "prompts",
        );
      }
    }
    ids.set(c.id, c.scope);
  }
  for (const a of input.jobs) {
    object(a, ["id", "scope", "needs"]);
    check(token(a.id) && token(a.scope) && !agents.has(a.id), "agent");
    check(
      array(a.needs, 192) &&
        a.needs.length > 0 &&
        new Set(a.needs).size === a.needs.length,
      "edges",
    );
    check(
      a.needs.every((x) => ids.get(x) === a.scope),
      "scope",
    );
    agents.add(a.id);
  }
  check(input.jobs.reduce((n, a) => n + a.needs.length, 0) <= 4096, "edges");
  return input;
}

// A timing record cannot include content, dates, project ids or answer text.
export function validateLog(o) {
  object(o, ["version", "samples"]);
  check(o.version === 1 && array(o.samples, 2000), "log");
  const ids = new Set();
  for (const s of o.samples) {
    object(s, ["nonce", "kind", "nominal", "active"]);
    check(
      typeof s.nonce === "string" &&
        /^[0-9a-f]{32}$/.test(s.nonce) &&
        !ids.has(s.nonce),
      "nonce",
    );
    check(
      kinds.includes(s.kind) &&
        int(s.nominal, 1, 86400) &&
        int(s.active, 1, 7200),
      "sample",
    );
    ids.add(s.nonce);
  }
  return o;
}
export function combineLogs(a, b) {
  validateLog(a);
  validateLog(b);
  const rows = new Map(a.samples.map((x) => [x.nonce, x]));
  for (const s of b.samples) {
    const prev = rows.get(s.nonce);
    if (prev)
      check(
        ["kind", "nominal", "active"].every((f) => prev[f] === s[f]),
        "conflict",
      );
    else rows.set(s.nonce, s);
  }
  return validateLog({ version: 1, samples: [...rows.values()] });
}
export function calibrate(log = { version: 1, samples: [] }, typical = false) {
  const { samples } = validateLog(log);
  return Object.fromEntries(
    kinds.map((kind) => {
      const values = samples
        .filter((s) => s.kind === kind)
        .slice(typical ? -15 : -31)
        .map((s) => s.active / s.nominal)
        .sort((a, b) => a - b);
      const n = values.length;
      const raw = n
        ? typical
          ? (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2
          : values[Math.ceil(n * 0.75) - 1]
        : null;
      const factor = n < 5 ? 1 : Math.min(3, Math.max(0.5, raw));
      return [kind, { n, raw, factor, clipped: n >= 5 && factor !== raw }];
    }),
  );
}
export function clock() {
  let active = 0,
    started = null,
    last = -Infinity;
  function valid(now) {
    check(Number.isFinite(now) && now >= last, "clock");
    last = now;
  }
  return {
    start(now) {
      valid(now);
      check(started === null, "started");
      started = now;
    },
    pause(now) {
      valid(now);
      if (started !== null) {
        active += now - started;
        started = null;
      }
    },
    elapsed(now) {
      valid(now);
      return active + (started === null ? 0 : now - started);
    },
    get running() {
      return started !== null;
    },
  };
}
function potential(cards, jobs) {
  const selected = new Set(cards.map((c) => c.id));
  return jobs.reduce(
    (n, j) => n + Number(j.needs.every((id) => selected.has(id))),
    0,
  );
}
function summarise(picks, jobs, change, previous = null) {
  let time = 0,
    swaps = 0;
  for (const c of picks) {
    const next = tag(c);
    if (previous !== null && previous !== next) {
      swaps++;
      time += change;
    }
    time += c.cost;
    previous = next;
  }
  return { seconds: time, switches: swaps, agents: potential(picks, jobs) };
}
function priority(a, b) {
  return (
    a.tier - b.tier ||
    (a.tier < 2 ? (a.due ?? Infinity) - (b.due ?? Infinity) : 0) ||
    byTime(a, b)
  );
}
function orderTopics(cards, prev) {
  const groups = new Map();
  for (const c of [...cards].sort(
    (a, b) => Number(b.recent) - Number(a.recent) || byTime(a, b),
  )) {
    const topic = tag(c);
    if (!groups.has(topic)) groups.set(topic, []);
    groups.get(topic).push(c);
  }
  const out = [...(groups.get(prev) || [])];
  groups.delete(prev);
  for (const block of groups.values()) out.push(...block);
  return out;
}
function components(cards, jobs) {
  const ptr = new Map(cards.map((c) => [c.id, c.id]));
  function root(id) {
    let p = id;
    while (ptr.get(p) !== p) p = ptr.get(p);
    return p;
  }
  for (const j of jobs)
    for (const id of j.needs) ptr.set(root(id), root(j.needs[0]));
  const parts = new Map();
  for (const c of cards) {
    const k = root(c.id);
    if (!parts.has(k)) parts.set(k, { cards: [], jobs: [] });
    parts.get(k).cards.push(c);
  }
  for (const j of jobs) parts.get(root(j.needs[0])).jobs.push(j);
  return [...parts.values()];
}
function beats(a, b) {
  if (!b) return true;
  return a.agents !== b.agents
    ? a.agents > b.agents
    : a.count !== b.count
      ? a.count > b.count
      : a.age !== b.age
        ? a.age > b.age
        : a.time < b.time;
}
function byScore(a, b) {
  return beats(a, b) ? -1 : beats(b, a) ? 1 : 0;
}
function onlyBetter(states, limit, trace) {
  const buckets = new Map();
  for (const s of states) {
    let m = buckets.get(s.mask);
    if (!m) buckets.set(s.mask, (m = new Map()));
    if (beats(s, m.get(s.time))) m.set(s.time, s);
  }
  const out = [];
  for (const m of buckets.values()) {
    let best;
    for (const s of [...m.values()].sort((a, b) => a.time - b.time))
      if (beats(s, best)) {
        out.push(s);
        best = s;
      }
  }
  if (out.length <= limit) return out;
  trace.bounded = true;
  // Retain inexpensive and high-potential states to leave room for later components.
  const cheap = out
    .slice()
    .sort((a, b) => a.time - b.time || byScore(a, b))
    .slice(0, Math.ceil(limit / 3));
  return [...new Set(cheap.concat(out.sort(byScore)))].slice(0, limit);
}
function countBits(v) {
  let n = 0;
  while (v) {
    v &= v - 1n;
    n++;
  }
  return n;
}

// Solve independent dependency components, accounting for topics shared between
// them. A connected set larger than 12 uses bounded candidates. When a bound
// fires, neither the plan nor its UI is allowed to claim optimality.
function candidates(part, limit, topics, indices, trace) {
  const list = part.cards;
  const rows = [];
  const seen = new Set();
  const masks = part.jobs.map((j) =>
    j.needs.reduce((m, x) => m | indices.get(x), 0n),
  );
  function add(cards) {
    let time = 0,
      mask = 0n,
      chosen = 0n,
      age = 0;
    for (const c of cards) {
      time += c.cost;
      if (time > limit) return;
      mask |= topics.get(tag(c));
      chosen |= indices.get(c.id);
      age += c.age;
    }
    if (seen.has(chosen)) return;
    seen.add(chosen);
    const agents = masks.reduce((n, m) => n + Number((chosen & m) === m), 0);
    rows.push({ time, mask, chosen, agents, count: cards.length, age });
  }
  if (list.length <= 12) {
    function grow(at, cards, used) {
      if (at === list.length) {
        add(cards);
        return;
      }
      grow(at + 1, cards, used);
      if (used + list[at].cost <= limit)
        grow(at + 1, [...cards, list[at]], used + list[at].cost);
    }
    grow(0, [], 0);
  } else {
    trace.bounded = true;
    const groups = new Map();
    const importance = new Map(list.map((c) => [c.id, 0]));
    for (const [i, j] of part.jobs.entries()) {
      let g = groups.get(masks[i]);
      if (!g) {
        const cards = list.filter((c) => j.needs.includes(c.id));
        groups.set(
          masks[i],
          (g = { cards, time: cards.reduce((n, c) => n + c.cost, 0), n: 0 }),
        );
        add(cards);
      }
      g.n++;
      for (const id of j.needs)
        importance.set(id, importance.get(id) + 1 / j.needs.length);
    }
    add([]);
    for (const c of list) add([c]);
    function sequence(order) {
      const taken = new Set();
      let sum = 0;
      for (const g of order) {
        const next = g.filter((c) => !taken.has(c));
        const cost = next.reduce((t, c) => t + c.cost, 0);
        if (!cost || sum + cost > limit) continue;
        for (const c of next) taken.add(c);
        sum += cost;
        add([...taken]);
      }
    }
    const sets = [...groups.values()];
    sequence(
      sets.sort((a, b) => b.n / b.time - a.n / a.time).map((g) => g.cards),
    );
    sequence(
      sets.sort((a, b) => b.n - a.n || a.time - b.time).map((g) => g.cards),
    );
    for (const order of [
      list,
      [...list].sort(
        (a, b) => importance.get(b.id) / b.cost - importance.get(a.id) / a.cost,
      ),
      [...list].sort((a, b) => a.cost - b.cost),
    ])
      sequence(order.map((c) => [c]));
  }
  return rows;
}

function joint(cards, jobs, budget, change, prev, trace) {
  if (!cards.length) return [];
  const limit = budget + (prev === null ? change : 0);
  const indices = new Map(cards.map((c, i) => [c.id, 1n << BigInt(i)]));
  const topics = new Map();
  for (const c of cards)
    if (!topics.has(tag(c)))
      topics.set(
        tag(c),
        tag(c) === prev || change === 0 ? 0n : 1n << BigInt(topics.size),
      );
  const parts = components(cards, jobs);
  let remaining = 0n;
  for (const p of [...parts].reverse()) {
    p.future = remaining;
    for (const c of p.cards) remaining |= topics.get(tag(c));
  }
  let states = [{ time: 0, mask: 0n, chosen: 0n, agents: 0, count: 0, age: 0 }];
  for (const part of parts) {
    const opts = candidates(part, limit, topics, indices, trace);
    const quota = Math.max(10, Math.floor(50000 / opts.length));
    if (states.length > quota) states = onlyBetter(states, quota, trace);
    const next = [];
    for (const s of states)
      for (const o of opts) {
        const time = s.time + o.time + change * countBits(o.mask & ~s.mask);
        if (time > limit) continue;
        next.push({
          time,
          mask: (s.mask | o.mask) & part.future,
          chosen: s.chosen | o.chosen,
          agents: s.agents + o.agents,
          count: s.count + o.count,
          age: s.age + o.age,
        });
      }
    states = onlyBetter(next, 1000, trace);
  }
  const best = states.sort(byScore)[0];
  return orderTopics(
    cards.filter((c) => best.chosen & indices.get(c.id)),
    prev,
  );
}

function greedy(cards, jobs, room, change, previous, policy) {
  const out = [],
    pool = [...cards];
  const weights = new Map(cards.map((c) => [c.id, 0]));
  for (const j of jobs)
    for (const id of j.needs) weights.set(id, weights.get(id) + 1);
  const cost = (c) =>
    c.cost + (previous !== null && tag(c) !== previous ? change : 0);
  while (pool.length) {
    if (policy === "density")
      pool.sort(
        (a, b) =>
          weights.get(b.id) / cost(b) - weights.get(a.id) / cost(a) ||
          byTime(a, b),
      );
    const i = pool.findIndex((c) => cost(c) <= room);
    if (i < 0) break;
    const x = pool.splice(i, 1)[0];
    room -= cost(x);
    previous = tag(x);
    out.push(x);
  }
  return out;
}

function crowded(cards, budget, change, next, tolerance, advance, hardBand) {
  const goal = Math.min(DAY, Math.max(0, DAY - next));
  // Explicit human priority and near-term due times remain ahead of this policy.
  const ordered = cards.filter((c) => c.tier < 2).sort(priority);
  let prev = null,
    room = budget;
  function spend(c) {
    const seconds = c.cost + (prev !== null && prev !== tag(c) ? change : 0);
    if (seconds > room) return false;
    room -= seconds;
    prev = tag(c);
    return true;
  }
  ordered.forEach(spend);
  const pool = cards.filter((c) => c.tier >= 2);
  const threshold = Math.min(advance * HOUR, goal);
  if (!pool.length || pool[0].age + pool[0].cost < threshold) return null;
  let selected = 0;
  while (room && pool.length) {
    let head = -1,
      choice = -1,
      match = false,
      big = false,
      first;
    for (let i = 0; i < pool.length; i++) {
      const c = pool[i];
      if (head >= 0 && c.issued > first.issued + tolerance * HOUR) break;
      const same = prev !== null && tag(c) === prev;
      if (c.cost + (same || prev === null ? 0 : change) > room) continue;
      if (head < 0) {
        head = i;
        choice = i;
        first = c;
        if (selected === 0) break;
      }
      const hard = c.cost >= 180 && c.issued <= first.issued + hardBand * HOUR;
      if ((same && !match) || (same === match && !big && hard)) {
        choice = i;
        match = same;
        big = hard;
      }
    }
    if (choice < 0) break;
    const c = pool.splice(choice, 1)[0];
    spend(c);
    ordered.push(c);
    selected++;
  }
  return ordered;
}

// A second traversal for linked work. A past decision is relevant only until the last
// dependent question is processed. Topics likewise expire after the last use.
// The compressed state contains exactly these choices plus time spent.
function frontier(cards, jobs, budget, change, prev, trace) {
  const n = cards.length,
    bit = (i) => 1n << BigInt(i);
  const index = new Map(cards.map((c, i) => [c.id, i]));
  const neighbours = cards.map(() => new Set());
  for (const j of jobs)
    for (const a of j.needs)
      for (const b of j.needs)
        if (a !== b) neighbours[index.get(a)].add(index.get(b));
  // Prefer closing existing boundaries, then opening one well-connected node.
  const remaining = new Set(cards.map((_, i) => i)),
    active = new Set();
  const sequence = [];
  while (remaining.size) {
    let best = -Infinity,
      choice;
    for (const i of remaining) {
      let closed = 0,
        linked = 0;
      for (const x of active)
        if (neighbours[x].has(i)) {
          linked++;
          closed += Number(neighbours[x].size === 1);
        }
      const score =
        closed * 100000 +
        (linked > 0 ? 10000 : 0) +
        linked * 100 +
        neighbours[i].size;
      if (score > best) {
        best = score;
        choice = i;
      }
    }
    sequence.push(choice);
    remaining.delete(choice);
    for (const x of active) {
      neighbours[x].delete(choice);
      if (neighbours[x].size === 0) active.delete(x);
    }
    for (const x of neighbours[choice]) neighbours[x].delete(choice);
    if (neighbours[choice].size > 0) active.add(choice);
  }
  const sorted = sequence.map((i) => cards[i]);
  const pos = new Map(sorted.map((c, i) => [c.id, i]));
  const finished = sorted.map(() => new Map());
  for (const j of jobs) {
    const ids = j.needs.map((id) => pos.get(id));
    const end = Math.max(...ids),
      before = ids.reduce((m, i) => m | bit(i), 0n) ^ bit(end);
    const m = finished[end];
    m.set(before, (m.get(before) ?? 0) + 1);
  }
  const tags = new Map();
  const topics = sorted.map((c) => {
    const t = tag(c);
    if (!change || t === prev) return 0n;
    if (!tags.has(t)) tags.set(t, bit(n + tags.size));
    return tags.get(t);
  });
  let visible = 0n;
  const keep = Array(n);
  for (let i = n - 1; i >= 0; i--) {
    keep[i] = visible;
    visible |= topics[i];
    for (const m of finished[i].keys()) visible |= m;
  }
  const limit = budget + (prev === null ? change : 0);
  let states = [{ mask: 0n, time: 0, agents: 0, count: 0, age: 0, chosen: 0n }];
  for (let i = 0; i < n; i++) {
    const next = [],
      c = sorted[i],
      b = bit(i),
      topic = topics[i],
      last = [...finished[i]];
    for (const s of states) {
      const mask = s.mask & keep[i];
      next.push({ ...s, mask });
      const time = s.time + c.cost + (topic && !(s.mask & topic) ? change : 0);
      if (time > limit) continue;
      let agents = s.agents;
      for (const [needed, weight] of last)
        if ((s.chosen & needed) === needed) agents += weight;
      next.push({
        mask: mask | ((b | topic) & keep[i]),
        time,
        agents,
        count: s.count + 1,
        age: s.age + c.age,
        chosen: s.chosen | b,
      });
    }
    states = onlyBetter(next, 3000, trace);
  }
  const best = states.sort(byScore)[0];
  return orderTopics(
    sorted.filter((c, i) => best.chosen & bit(i)),
    prev,
  );
}

export function plan(snapshot, params = {}, log) {
  validate(snapshot);
  object(params, [
    "now",
    "budget",
    "change",
    "next",
    "policy",
    "retain",
    "base",
    "typical",
    "correct",
    "refine",
  ]);
  const {
    now = snapshot.now,
    budget = 300,
    change = 30,
    next = 3 * HOUR,
    policy = "joint",
    retain = 600,
    base = 90,
    typical = false,
    correct = true,
    refine = false,
  } = params;
  check(
    int(now, snapshot.now) &&
      int(budget, 1, DAY) &&
      int(change, 0, HOUR) &&
      int(next, budget, 7 * DAY) &&
      int(retain, 0, DAY) &&
      int(base, 1, DAY) &&
      typeof typical === "boolean" &&
      typeof correct === "boolean" &&
      typeof refine === "boolean",
    "settings",
  );
  check(["joint", "steady", "fifo", "density"].includes(policy), "policy");
  const calibration = calibrate(log, typical);
  const estimate = (c) =>
    Math.ceil((c.seconds ?? base) * (correct ? calibration[c.kind].factor : 1));
  const awake = snapshot.cards.filter((c) => (c.notBefore ?? 0) <= now);
  const cards = awake
    .map((c) => {
      const nominal = c.seconds ?? base;
      const cost = estimate(c);
      const age = now - c.issued;
      const tier = c.urgent
        ? 0
        : c.due !== undefined && c.due <= now + next + cost
          ? 1
          : age >= DAY
            ? 2
            : 3;
      return {
        ...c,
        nominal,
        cost,
        age,
        tier,
        recent: Boolean(retain && c.previous && now - c.previous.at <= retain),
      };
    })
    .sort(byTime);
  const backlog =
    policy === "steady"
      ? crowded(cards, budget, change, next, 24, 12, 12)
      : null;
  const solve = policy === "steady" || policy === "joint";
  const lead = [];
  let room = budget,
    prev = null;
  for (const c of backlog ?? cards.filter((c) => c.tier < 3).sort(priority)) {
    const cost = c.cost + (prev !== null && prev !== tag(c) ? change : 0);
    if (cost > room) continue;
    lead.push(c);
    prev = tag(c);
    room -= cost;
  }
  const prefix = new Set(lead.map((c) => c.id));
  const rest = cards.filter(
    (c) => c.tier === 3 && c.cost <= room && !prefix.has(c.id),
  );
  const allowed = new Set(rest.map((c) => c.id));
  const jobs = snapshot.jobs
    .map((j) => ({ ...j, needs: j.needs.filter((id) => !prefix.has(id)) }))
    .filter((j) => j.needs.length && j.needs.every((x) => allowed.has(x)));
  const trace = { bounded: solve && rest.length > 192 };
  let tail = trace.bounded
    ? []
    : solve
      ? joint(rest, jobs, room, change, prev, trace)
      : greedy(rest, jobs, room, change, prev, policy);
  if (trace.bounded) {
    // Fallback alternatives protect against the bounded search selecting fewer agents.
    const choices = [
      tail,
      greedy(rest, jobs, room, change, prev, "fifo"),
      greedy(rest, jobs, room, change, prev, "density"),
    ];
    tail = choices
      .map((a) => ({
        cards: a,
        count: a.length,
        agents: potential(a, jobs),
        age: a.reduce((n, c) => n + c.age, 0),
        time: summarise(a, jobs, change, prev).seconds,
      }))
      .sort(byScore)[0].cards;
  }
  const canRefine =
    solve && rest.length > 0 && rest.length <= 96 && jobs.length <= 256;
  if (trace.bounded && canRefine && !refine) trace.canRefine = true;
  if (refine && canRefine) {
    const second = { bounded: false };
    const alternative = frontier(rest, jobs, room, change, prev, second);
    function score(a) {
      const summary = summarise(a, jobs, change, prev);
      return {
        agents: summary.agents,
        count: a.length,
        age: a.reduce((n, x) => n + x.age, 0),
        time: summary.seconds,
      };
    }
    const first = score(tail),
      other = score(alternative);
    check(other.time <= room, "budget");
    check(!beats(first, other) || second.bounded, "refinement");
    check(!beats(other, first) || trace.bounded, "refinement");
    if (beats(other, first)) tail = alternative;
    trace.refinement = {
      extraAgents: Math.max(0, other.agents - first.agents),
      exhaustive: !second.bounded,
    };
    trace.bounded = trace.bounded && second.bounded;
  }
  const picked = [...lead, ...tail];
  const summary = summarise(picked, snapshot.jobs, change);
  check(summary.seconds <= budget, "budget");
  const seen = new Set();
  let time = 0,
    last = null;
  const order = picked.map((c) => {
    const setup = last !== null && last !== tag(c) ? change : 0;
    time += setup + c.cost;
    last = tag(c);
    seen.add(c.id);
    const gain = snapshot.jobs.filter(
      (j) => j.needs.includes(c.id) && j.needs.every((x) => seen.has(x)),
    ).length;
    return {
      id: c.id,
      cost: c.cost,
      nominal: c.nominal,
      setup,
      finish: time,
      gain,
      tier: c.tier,
      late: c.due !== undefined && now + time > c.due,
      approval: c.kind === "approval",
      recent: c.recent,
    };
  });
  const left = cards
    .filter((c) => !seen.has(c.id))
    .sort(priority)
    .map((c) => ({
      id: c.id,
      cost: c.cost,
      tier: c.tier,
      recent: c.recent,
      tooBig: c.cost > budget,
    }));
  const warnings = left
    .filter((e) => e.tier < 3)
    .map((e) => e.id)
    .concat(order.filter((e) => e.late).map((e) => e.id));
  const asleep = snapshot.cards.filter((c) => (c.notBefore ?? 0) > now);
  const deferredRisk = asleep.filter(
    (c) => c.due !== undefined && c.notBefore + estimate(c) > c.due,
  ).length;
  return {
    ...summary,
    ...trace,
    backlog: backlog !== null,
    // Absolute necessary time for every awake card with minimal topic changes.
    minimum:
      cards.reduce((t, c) => t + c.cost, 0) +
      Math.max(0, new Set(cards.map(tag)).size - 1) * change,
    approvals: cards.filter((c) => c.kind === "approval").length,
    policy,
    now,
    budget,
    order,
    left,
    warnings,
    snoozed: asleep.length,
    deferredRisk,
    omitted: snapshot.omitted ?? 0,
    unconfirmed: snapshot.unconfirmed ?? 0,
    known: snapshot.jobs.length,
    // Presented order is only a fallback when the source contains no work facts.
    missingPriority:
      cards.length > 1 &&
      !snapshot.jobs.length &&
      cards.every(
        (c) => c.due === undefined && !c.urgent && c.seconds === undefined,
      ),
    provisional: cards.filter((c) => c.seconds === undefined).length,
    calibration,
  };
}
