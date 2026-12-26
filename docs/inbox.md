# Connect a local decision inbox

Use [inbox.html](../inbox.html) to explore a single snapshot in a browser. Use `inbox` for a plan or an HTML export from one file, and `follow` to recalculate as a local producer emits new frames. All commands use Node.js 22 or later. The planner never opens your work tools, grants permission or sends an answer. A connector controls what to read.

```sh
node src/cli.mjs inbox examples/inbox.json --budget 300
node src/cli.mjs inbox examples/inbox.json --html review.html --output plan.json
node src/cli.mjs inbox examples/inbox.json --direct-only
node examples/feed.mjs | node src/cli.mjs follow --budget 300
```

## One input

The [five-question example](../examples/inbox.json) uses a version 1 envelope. A bare [snapshot](format.md#snapshot) works too. Timestamps are Unix seconds.

```json
{
  "version": 1,
  "offsetMinutes": 540,
  "snapshot": {
    "version": 1, "now": 1800000000, "label": "Layout",
    "cards": [
      {"id":"review","revision":4,"scope":"design","topic":"footer","issued":1799999920,"kind":"review","title":"Check contrast","prompts":[{"text":"Is the text legible?","options":[]}]}
    ],
    "jobs": []
  },
  "media": [{"id":"review","revision":4,"images":1}],
  "observations": [
    {"id":"designer","scope":"design","state":"waiting","via":"link","at":1799999990,"refs":[{"id":"review","revision":4}]}
  ]
}
```

This card takes an estimated 90 seconds, including 30 seconds to inspect the image. The source sends a count, so the dashboard has no image to display. The job is inferred. It vanishes from the count with `--direct-only`.

- Put confirmed dependencies in `snapshot.jobs`. An explicit job supersedes a wait observation with the same ID. All its requirements must be selected to count it.
- For other waits, provide one observation per agent. Supply a stable ID, the scope, the observation time, and the exact revisions seen by the producer. `link` and `session` observations can name multiple required decisions. Use `thread` only when precisely one current request can explain that wait. An adapter must establish this correspondence before passing it in.
- The states `waiting` and `blocked` may contribute. The states `working`, `done` and `unknown` add no dependencies. A missing card, mismatched revision or scope, repeated edge, observation before issuance or ambiguous thread yields no inferred job. Invalid envelopes and inconsistent image metadata fail validation.
- Keep only current observations. An old observation can still match if the question has never changed. The adapter must drop waits when a worker resumes, and must not present a held conversation as another request.
- The returned `declaredReady` and `inferredReady` count jobs whose listed requirements fit in the budget. `evidence` shows the supporting links. `ignored` distinguishes ambiguity, mismatches and disabled inference. No count establishes that a process resumed.

## Time estimates

Any supplied `seconds` takes precedence as the nominal time. Otherwise the estimate starts at 30 seconds for a choice, 60 for a review with a prompt, and 90 for an approval or a review with no prompt. Add 15 seconds for each started block of 160 characters after the first, 30 seconds per extra prompt, 10 per option beyond two in each prompt and 30 per image. The reading count includes the title, details, prompts and options. Rule estimates stop at 30 minutes. These are adjustable defaults. The time spent awaiting a reply never enters this calculation.

The [timing rules](format.md#timing) then apply to the nominal value. To use uncorrected estimates pass `--method raw`. The `inbox` and `follow` commands use the rule above and reject `--base`. The inbox timer pauses when the page loses focus. You can enter the actual active seconds before saving a sample. Save your timing file before replacing the list or closing the page.

A supplied `due` takes precedence. To allow labelled deadline lines, set a fixed UTC offset in minutes between −840 and 840. The parser checks the title, prompt text and detail. It accepts a complete line such as `Deadline: 2027-01-15 08:20 UTC` or `回答期限：明日 17:20`. A relative day uses the request's issuance date in the selected zone. Explicit UTC and JST suffixes override the offset. Invalid, conflicting or incomplete labels cannot set a deadline. For regions with offset changes, send the absolute Unix timestamp. The UI flags text-derived deadlines for verification.

## Follow an input stream

The [example producer](../examples/feed.mjs) writes three complete frames. Each is one UTF-8 JSON line, up to 2 MiB. Send a fresh frame on every relevant change and when you need to advance time. Nothing polls, sleeps, sends a response or keeps a question history in the background. EOF ends the command.

```json
{"version":1,"seq":1,"at":1800000000,"sources":[{"key":"writing","input":{"version":1,"now":1800000000,"label":"Writing","cards":[],"jobs":[]}},{"key":"design","input":null}]}
```

Each line yields one JSON line before EOF. Read `ok` and `complete` first. The frame above confirms that the writing queue is empty while the design source is unavailable. The plan applies only to the writing queue.

| State | How to handle it |
| --- | --- |
| `ok: false` | Reject this update. The result has a null schedule. Inspect the producer's schema and ordering. |
| `complete: false` | Check `coverage`. Unavailable, missing and stale sources contribute no cards. A null schedule means none of the sources could be used. |
| `complete: true` | Every expected source supplied a current snapshot. Look up local questions by the IDs in `schedule.order` and `schedule.left`. |

Supply a strictly increasing positive `seq` and a nondecreasing timestamp `at`. Start with the full roster, using `input: null` for known outages. Keys match `^[a-z][a-z0-9_-]{0,19}$`. New keys join the roster until EOF. If a previously seen key disappears, its state is `missing`. The planner treats a snapshot more than 120 seconds behind the frame, or earlier than the last accepted snapshot from that source, as stale. A future snapshot invalidates the frame. The producer supplies the clock, so historical replay works too. Detect a silent producer separately.

Use up to 32 sources. Card IDs and scopes are prefixed with the key and a slash. Make room for this prefix within the [limits](format.md). Agent IDs must be unique across the included sources. Two workers waiting on one question and one worker waiting on two questions have different effects. Keep each worker's ID stable.

```js
import { createFeed, triage, inboxFile } from "./index.mjs";

// Run from the repository root.
const readFrame = createFeed({ budget: 300 });
const input = inboxFile({version: 1, now: 1800000000, label: "Example", cards: [], jobs: []});
const one = triage(input.snapshot, input);
const next = readFrame({version: 1, seq: 1, at: 1800000000, sources: [{key: "writing", input}]});
console.log(one.schedule.seconds, next.complete);
```

## Keep private data local

The HTML export embeds its inputs, including prompt and answer text. The `--snapshot` file holds the original base snapshot without promoting inferred dependencies. Save the original envelope to reproduce the inference. Plan and stream output omit the question bodies, but IDs and timings can still identify work. Use opaque identifiers and keep your own files out of shared repositories. The browser renders text without executing it. Synthetic samples are for illustration only.
