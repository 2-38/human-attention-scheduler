// A producer writes one full frame after each update. Replace the two inputs with your own adapters.
const start = 1800000000;
function input(key, at, answered = false) {
  const writing = key === "writing";
  const id = "check";
  const title = writing ? "Pick a headline" : "Review the sample layout";
  const card = {
    id,
    scope: "review",
    topic: "draft",
    title,
    revision: 1,
    issued: start - 120,
    kind: writing ? "choice" : "review",
  };
  const source = {
    version: 1,
    label: key,
    now: at,
    cards: answered ? [] : [card],
    jobs: [],
  };
  if (writing && !answered)
    source.jobs = [{ id: "editor", scope: "review", needs: [id] }];
  return {
    version: 1,
    snapshot: source,
    observations:
      writing || answered
        ? []
        : [
            {
              id: "designer",
              state: "waiting",
              scope: "review",
              via: "link",
              at,
              refs: [{ id, revision: 1 }],
            },
          ],
  };
}
for (const seq of [1, 2, 3]) {
  const at = start + seq;
  const sources = [
    { key: "writing", input: input("writing", at, seq >= 2) },
    { key: "design", input: seq === 2 ? null : input("design", at) },
  ];
  console.log(JSON.stringify({ version: 1, seq, at, sources }));
}
