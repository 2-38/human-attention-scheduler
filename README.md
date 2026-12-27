# Human Attention Scheduler

[日本語で読む](README.ja.md) · [Data format](docs/format.md) · [Experiments](research/README.md)

**Which decisions fit in the next five minutes?** Give the planner a set of pending questions, the decisions each agent needs, and a time budget. It returns an ordered shortlist, explains what each answer could unblock, and flags deadlines that may slip.

The planner runs locally. It has no service credentials, model dependency, or background process. All approvals stay with the person using it.

## Try it

Open the [five-minute inbox](https://github.com/2-38/human-attention-scheduler/raw/refs/heads/main/inbox.html) after saving it to your computer. It includes a fictional design review. Pick a time budget, click a question and expand its estimate or dependencies. In this example five minutes covers four questions in 4 min 40 s. Seven minutes covers all five. You can load a [JSON input](examples/inbox.json) without running a server.

![Four of five questions fit. One agent has explicit requirements and two more have matching wait observations.](docs/inbox.png)

The inbox fills missing durations from question type, reading length, choices and image count. You can adjust any estimate. It keeps explicit dependencies separate from observed waits. To disregard the latter, clear the inference option or pass `--direct-only`. The [inbox and streaming guide](docs/inbox.md) covers the format and its limits.

```sh
node src/cli.mjs inbox examples/inbox.json --budget 300
node examples/feed.mjs | node src/cli.mjs follow --budget 300
```

The second command simulates two input sources. `follow` reads a complete JSON frame from standard input on each update and emits a new plan immediately. A source that drops out is marked unavailable. The planner never recycles its old questions. Supply a local adapter that reads your own tools to use it with live data.

## Pick one question

If you have a moment between tasks, ask for one decision. Add a budget in seconds when you know how much time you have.

```sh
node src/cli.mjs next examples/inbox.json
node src/cli.mjs next examples/inbox.json --budget 60
```

In the first example, `first.id` is `share`. This 90-second approval is due soon. With 60 seconds available, the planner picks the first question on the one-minute schedule and reports the outstanding priority request in `attentionOutsideBudget`. A result can be `ready`, `no-fit` (see `minimumSeconds`), or `empty`. Questions on hold stay out of the shortlist. No command answers or dismisses a question.

Without a budget, the planner checks explicit priorities, deadlines and questions at least a day old. It then favors recent follow-ups, decisions that could satisfy the last condition for a job, and shorter answers. The output includes IDs, estimated seconds and counts. It omits question titles, prompts, options and prior answers. Keep the IDs private if they identify real work.

In JavaScript, pass the result of `triage` to `nextDecision(result)` for a single suggestion or `alternatives(result)` to browse independent starting points. To follow a time-limited schedule, use `nextDecision(result, { withinBudget: true })`. Recompute after an answer so the next choice reflects current dependencies.

## Explore the video example

[Save the self-contained demo](https://github.com/2-38/human-attention-scheduler/raw/refs/heads/main/demo.html) and open it in a browser. If GitHub displays the source, [download the ZIP](https://github.com/2-38/human-attention-scheduler/archive/refs/heads/main.zip), extract it and open `demo.html`. The dashboard is in Japanese. The CLI and programmatic API use English.

![The demo selects three decisions in four minutes. The dependency view connects them to four of six agents.](docs/decision-desk.png)

With Node.js 22 or newer, you can run the same example from the repository root without installing packages.

```sh
node src/cli.mjs demo
node src/cli.mjs plan examples/queue.json --budget 300 --html my-plan.html
node src/cli.mjs events examples/events.json --at 1800000000
npm run check
```

The demo has six agents waiting on four decisions about a video edit. Permission to share a photo is due soon. Three agents need both the opening scene and the running time. Another needs only the running time. Two need an audio decision.

| Budget | Suggested decisions | Time used | Agents whose listed conditions are met |
| --- | --- | ---: | ---: |
| 2 min | Permission | 1 min | 0 of 6 |
| 5 min | Permission, length, opening | 4 min | 4 of 6 |
| 7 min | All four | 6 min 30 s | 6 of 6 |

Try prioritizing audio in the five-minute example. It pushes the opening out of the budget and changes the count to three. The preview leaves the queue unchanged.

## Use it in another tool

```js
import { readFileSync } from "node:fs";
import { plan } from "./index.mjs";

const queue = JSON.parse(readFileSync("examples/queue.json", "utf8"));
const result = plan(queue, { budget: 300, next: 10800, refine: true });
console.table(result.order.map(({ id, finish, gain }) => ({ id, finish, gain })));
```

Each job names all the decisions it needs. The count increases only when the last required decision is included. It measures potential readiness. An answer may still change the work, so the planner never claims an agent restarted.

- `steady` protects older requests as the queue grows. `joint` favors groups of decisions that can unlock more work in one sitting. `fifo` and `density` are useful comparisons.
- Urgent flags, upcoming deadlines, deferred requests and the cost of switching topics affect the shortlist. A request that cannot fit stays visible.
- The optional second search (`--refine`) checks linked decisions with a different algorithm. A bounded result is approximate.

## Data and evidence

[Input format and policies](docs/format.md) · [Synthetic experiments](research/README.md)

Use fictitious data for shared examples. A rendered HTML file embeds its inputs, including any prompts, context, titles and timing samples you supplied. Keep your own exports private. There is no automatic upload or local storage. The example and personal timer keep separate records.

The experiments use generated queues. In a held-out comparison of 400 linked queues, the optional second search matched the reference maximum number of agents in 399 cases, up from 184 on the first pass. Both methods kept the same priority decisions and 14-minute limit. This comparison measures one opening. It does not establish a reduction in real human effort.

## Verify a change

`npm run check` runs the Node tests and compares both committed HTML files byte for byte with fresh renders. For browser checks, install Python Playwright and its Chromium and WebKit binaries in a test environment. Run `python -B test/browser.py demo.html chromium` and `python -B test/inbox_browser.py chromium`, then repeat with `webkit`. The tests use a temporary profile, check for unexpected network requests and exercise the planner, timer and imports.
