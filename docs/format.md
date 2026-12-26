# Input and decisions

The desk reads explicit JSON. Every clock other than the stopwatch uses integer Unix seconds. All durations are integer seconds. A snapshot is frozen at its `now` until a caller supplies another observation. Refreshing elapsed time in the browser never fetches a new queue.

## Snapshot

For estimates, observed dependencies and live inputs, see the [inbox and streaming guide](inbox.md). The basic `plan` command still uses only supplied jobs and a fixed fallback for missing durations.

[Full working example](../examples/queue.json)

```json
{
  "version": 1,
  "label": "Edit",
  "now": 1800000000,
  "cards": [
    {"id": "intro", "scope": "film", "topic": "timeline", "title": "Choose the opening", "issued": 1799999900, "kind": "choice", "seconds": 90},
    {"id": "length", "scope": "film", "topic": "timeline", "title": "Confirm duration", "issued": 1799999950, "kind": "review", "seconds": 60}
  ],
  "jobs": [{"id": "captions", "scope": "film", "needs": ["intro", "length"]}]
}
```

A card requires a unique `id`, a `scope`, a `topic`, a `title`, its `issued` time and a `kind` of `choice`, `review` or `approval`. Jobs require a globally unique agent ID, one scope and a nonempty list of distinct card IDs within that scope. The same card may be needed by multiple jobs. Missing or cross-scope links are errors.

| Optional key | Meaning |
| --- | --- |
| `seconds` | Positive nominal estimate, up to one day. The default is 90 seconds. |
| `due` | Deadline for completion. Even urgent items may be late. |
| `urgent` | Boolean, explicit priority for a human to review. |
| `notBefore` | Hold until this time, including for urgent questions. `deferredRisk` counts holds whose estimated completion would be late even starting at release. A finish exactly at the deadline is on time. |
| `previous` | Object with `at` at or before issuance and optional `text`. Recency is evaluated against the planning time. |
| `prompts` | Array of objects with `text` and an `options` array of strings. Display only. |
| `detail`, `source`, `revision` | Context, provenance label and positive integer source version. |

The snapshot can report totals for `omitted` requests and `unconfirmed` agents. Only registered jobs contribute to the readiness count. Limits include 2,048 cards, 2,048 jobs, 192 questions per job, 4,096 references and 2 MiB per CLI input file. See [validation and planning](../src/engine.mjs) for all bounds.

## Planning

The public API and CLI default to `steady`, a five-minute budget and a three-hour gap to the next opportunity. Include expected switching time in your budget. The first topic is free, then each change in the pair (scope, topic) adds `change` seconds. An estimate is rounded up after correction. A late result is still shown. If the source is missing priority information the returned order is provisional.

1. Exclude held questions. Take feasible urgent cards and then cards due by the next opening plus their own estimated duration. A protected question that does not fit stays visible with a warning.
2. Under `steady`, switch to the older queue when the oldest remaining age plus service reaches 12 hours, or 24 hours minus the next gap, whichever comes first. Start with the oldest feasible card. Within a 24-hour band, prefer the current topic and then long work (at least 180 seconds) within 12 hours of the oldest feasible card. Other policies first protect cards already a day old.
3. On the remaining time, `joint` and the normal path of `steady` compare feasible sets by more fully covered jobs, then more cards, larger total waiting age and finally shorter duration. `fifo` takes the earliest feasible card. `density` orders by number of references per second, including setup. The latter can overvalue partial dependencies.
4. `order` contains incremental `gain`, elapsed `finish`, estimates and risk flags. `left` keeps unmatched choices. `warnings` includes skipped protected items and selected late cards. `minimum` sums every awake cost and the minimum topic switches, ignoring priority order. Meeting the estimate cannot guarantee a deadline or an actual restart.

A bounded search can prune candidates for components above 12 questions, high state counts or more than 192 residual cards. The planner also considers FIFO and density alternatives. `--refine` adds a frontier search when there are at most 96 residual cards and 256 eligible jobs. It keeps the prefix and retains a better or equal objective. If both searches prune states, `bounded` stays true.

## Revisions and sources

[Event example](../examples/events.json) · [Event reducer](../src/events.mjs)

A feed contains `version`, `label`, `now` and `events`. Process consecutive positive `seq` values from 1 in nondecreasing `at` order. A repeated identical event is idempotent. Each event has an `id`, `type` and `revision`. A cutoff is inclusive. Only an observed prefix is used.

- `ask` supplies `card` fields except ID, issuance time and revision. Start at revision 1. A replacement increments it and keeps the original scope and kind.
- `closed` retires that exact card revision. It conveys no answer.
- `blocked` names an agent and its scope and lists `needs` as objects with `id` and `revision`. Each new observation increments the agent revision.
- `released` ends the current agent observation. A closing or revised card invalidates its dependants until a fresh observation arrives.

Use `pool` to combine separate, explicitly provided source files. Give each a distinct lower-case key and label. Snapshot times must be within 120 seconds of each other. Keys namespace cards and scopes. Agent identities must already be globally unique. The caller is responsible for source freshness.

## Timing

Measure only time spent actively considering the selected card. The local timer pauses when the page becomes hidden. Export a log explicitly to carry it forward. The log contains `version: 1` and `samples`. Each sample contains a unique 32-character lowercase hexadecimal `nonce`, `kind`, `nominal` and `active` in seconds. A conflicting nonce is rejected. Use `--log` with the oldest samples first.

After five examples of a kind, `typical` uses the median of the last 15 active-to-nominal ratios. `reserve` uses the upper quartile of up to 31. Both cap adjustments to 0.5–3 times the original estimate. `raw` leaves it alone. The desk treats demonstration samples separately. Waiting for a reply does not measure the time spent answering it.
