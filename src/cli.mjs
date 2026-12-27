#!/usr/bin/env node
// Local JSON planner and self-contained HTML renderer.
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  realpathSync,
  statSync,
} from "node:fs";
import { parseArgs } from "node:util";
import { materialize } from "./events.mjs";
import { pool } from "./pool.mjs";
import { inboxFile, triage, inboxSummary } from "./inbox.mjs";
import { renderInbox } from "./board.mjs";
import { follow } from "./feed.mjs";
import { nextDecision } from "./next.mjs";

import { plan, validate, validateLog } from "./engine.mjs";

const asset = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const encode = (x) =>
  JSON.stringify(x)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
const load = (file) => {
  if (
    file !== "-" &&
    (!statSync(file).isFile() || statSync(file).size > 2 * 1024 * 1024)
  )
    throw new Error("file");
  const data = readFileSync(file === "-" ? 0 : file, "utf8");
  if (data.length > 2 * 1024 * 1024) throw new Error("file");
  return JSON.parse(data);
};
export function render({
  snapshot,
  mode = "input",
  log = { version: 1, samples: [] },
  facts = null,
  settings = {},
}) {
  const example = validate(JSON.parse(asset("../examples/queue.json")));
  const state = {
    mode,
    snapshot: validate(snapshot),
    log: validateLog(log),
    settings,
    example,
    facts,
  };
  const page = asset("page.html");
  const js =
    asset("engine.mjs").replace(/^export /gm, "") + "\n" + asset("app.mjs");
  if (/<\/script/i.test(js)) throw new Error("template");
  const output = page.replace(
    "<!-- APP -->",
    () =>
      '<script type="application/json" id="payload">' +
      encode(state) +
      "</script>\n" +
      '<script>\n(()=>{"use strict";\n' +
      js +
      "\n})();\n</script>",
  );
  if (output === page || Buffer.byteLength(output) > 3 * 1024 * 1024)
    throw new Error("size");
  return output;
}
const usage = `Human Attention Scheduler • offline planner

  node src/cli.mjs demo --html example.html
  node src/cli.mjs plan examples/queue.json --budget 300 --refine
  node src/cli.mjs inbox examples/inbox.json --budget 300 --html my-inbox.html
  node src/cli.mjs next examples/inbox.json
  node src/cli.mjs next examples/inbox.json --budget 120
  node examples/feed.mjs | node src/cli.mjs follow --budget 300
  node src/cli.mjs plan - < examples/queue.json
  node src/cli.mjs events examples/events.json --at 1800000000
  node src/cli.mjs pool video=one.json sound=two.json

  --budget SEC      Available time (default 300, no limit for next)
  --next SEC        Time until the next opportunity, default 10800
  --change SEC      Cost of switching scope or topic, default 30
  --base SEC        Estimate for an untimed question, default 90
  --retain SEC      Highlight a recent answer for this long, default 600
  --method NAME     typical | reserve | raw
  --policy NAME     steady | joint | fifo | density
  --refine          Check eligible residual queues with a second method
  --direct-only     Use only declared dependencies in inbox, next or follow mode
  --log FILE        Apply an explicit timing log
  --snapshot FILE   Write an importable snapshot
  --html FILE       Write an offline decision desk containing the input
  --output FILE     Write the plan as JSON

Existing files are never overwritten. Without output paths the plan goes to stdout.
No command submits answers, approves requests or contacts a service.`;
function emit(path, s) {
  writeFileSync(path, s, { flag: "wx", mode: 0o600 });
}
async function main() {
  const flags = {};
  for (const k of [
    "at",
    "policy",
    "budget",
    "change",
    "base",
    "next",
    "retain",

    "log",
    "html",
    "output",
    "snapshot",
    "method",
  ])
    flags[k] = { type: "string" };
  for (const k of ["help", "refine", "direct-only"])
    flags[k] = { type: "boolean" };
  const { positionals, values: v } = parseArgs({
    options: flags,
    allowPositionals: true,
    strict: true,
  });
  if (v.help || !positionals.length) {
    console.log(usage);
    return;
  }
  const [mode, file] = positionals;
  if (
    !["demo", "plan", "events", "pool", "inbox", "follow", "next"].includes(
      mode,
    ) ||
    (v["direct-only"] && !["inbox", "follow", "next"].includes(mode)) ||
    (["inbox", "follow", "next"].includes(mode) && v.base !== undefined) ||
    (mode === "next" &&
      (v.html !== undefined ||
        v.snapshot !== undefined ||
        (v.budget === undefined &&
          (v.policy !== undefined || v.change !== undefined || v.refine)))) ||
    (mode === "follow" &&
      (v.log === "-" ||
        [v.html, v.snapshot, v.output].some((x) => x !== undefined))) ||
    (mode === "pool"
      ? positionals.length < 3 || positionals.length > 33
      : positionals.length !==
        (mode === "plan" ||
        mode === "events" ||
        mode === "inbox" ||
        mode === "next"
          ? 2
          : 1)) ||
    (v.at !== undefined && (mode !== "events" || !/^\d+$/.test(v.at))) ||
    (mode === "demo" && v.log) ||
    [v.log, file].filter((f) => f === "-").length > 1
  )
    throw new Error("args");
  if (v.method && !["raw", "typical", "reserve"].includes(v.method))
    throw new Error("args");
  const settings = {
    policy: v.policy ?? "steady",
    refine: !!v.refine,
    correct: v.method !== "raw",
    typical: v.method !== "reserve",
    next: 10800,
    budget: 300,
    base: 90,
    change: 30,
    retain: 600,
  };
  for (const k of ["budget", "change", "next", "base", "retain"])
    if (v[k] !== undefined) {
      if (!/^\d+$/.test(v[k])) throw new Error("args");
      settings[k] = Number(v[k]);
    }
  const log = v.log ? validateLog(load(v.log)) : undefined;
  // Unbudgeted next ranks all eligible rows (both order and left). Use the
  // smallest valid slot to skip expensive searches for a multi-answer plan.
  if (mode === "next" && v.budget === undefined) settings.budget = 1;
  if (mode === "follow") {
    await follow(process.stdin, process.stdout, settings, log, {
      inferred: !v["direct-only"],
    });
    return;
  }
  const paths = [v.snapshot, v.output, v.html].filter((x) => x !== undefined);
  if (
    paths.some((p) => !p || p === "-" || existsSync(p)) ||
    paths.length !== new Set(paths).size
  )
    throw new Error("target");
  let snapshot, provenance, input;
  const inferred = !v["direct-only"];
  if (mode === "inbox" || mode === "next") {
    input = inboxFile(load(file));
    snapshot = input.snapshot;
  } else if (mode === "pool") {
    const queues = positionals.slice(1).map((x) => {
      const p = x.indexOf("="),
        key = x.slice(0, p),
        name = x.slice(p + 1);
      if (p <= 0 || !name || name === "-") throw Error("pool");
      return { key, snapshot: load(name) };
    });
    const state = pool(queues);
    snapshot = state.snapshot;
    provenance = state.audit;
  } else if (mode === "events") {
    const input = load(file);
    const state = materialize(
      input,
      v.at === undefined ? input.now : Number(v.at),
    );
    snapshot = state.snapshot;
    provenance = state.audit;
  } else
    snapshot = validate(
      mode === "demo"
        ? JSON.parse(asset("../examples/queue.json"))
        : load(file),
    );
  if (mode === "next") {
    const result = nextDecision(
      triage(snapshot, { ...input, inferred }, settings, log),
      { withinBudget: v.budget !== undefined },
    );
    const data = JSON.stringify(result, null, 2) + "\n";
    if (v.output) emit(v.output, data);
    else process.stdout.write(data);
    return;
  }
  const result = input
    ? inboxSummary(triage(snapshot, { ...input, inferred }, settings, log))
    : plan(snapshot, settings, log);
  if (provenance) result.replay = provenance;
  const summary = JSON.stringify(result, null, 2) + "\n";
  let html;
  if (v.html && input) html = renderInbox({ input, settings, log, inferred });
  else if (v.html) {
    const local = new URL("../research/summary.json", import.meta.url);
    const facts = existsSync(local) ? load(fileURLToPath(local)) : null;
    html = render({ mode, snapshot, settings, log, facts });
  }
  if (v.snapshot) emit(v.snapshot, JSON.stringify(snapshot, null, 2) + "\n");
  if (v.html) emit(v.html, html);
  if (v.output) emit(v.output, summary);
  if (!paths.length) process.stdout.write(summary);
  else
    console.log(
      "Saved. Selected " +
        result.order.length +
        " of " +
        (result.left.length + result.order.length) +
        " eligible decisions.",
    );
}
if (
  process.argv[1] &&
  process.argv[1] !== "-" &&
  existsSync(process.argv[1]) &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    await main();
  } catch (e) {
    const reasons = {
      inbox: "Check the v1 inbox, revisions, observations and image counts.",
      pool: "Check source names, distinct labels, agent IDs, and snapshot times within 120 seconds.",
      events: "Inconsistent event sequence, revision or dependency.",
      target: "Provide distinct, unused output paths.",
      duration: "Duration is invalid.",
      settings: "Invalid time budget, next opportunity or cost setting.",
      scope: "Check missing and cross-scope references.",
      size: "Input is over a size or count limit.",
      file: "Use a regular JSON file no larger than 2 MiB.",
      args: "Check arguments.",
    };
    console.error(
      (Object.hasOwn(reasons, e.message)
        ? reasons[e.message]
        : "Invalid input or file access failure.") +
        "  node src/cli.mjs --help",
    );
    process.exitCode = 1;
  }
}
