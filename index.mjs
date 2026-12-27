// The public entry point uses the same defaults as the CLI and browser.
import { plan as run } from "./src/engine.mjs";
export function plan(snapshot, options = {}, timings) {
  return run(
    snapshot,
    { policy: "steady", typical: true, ...options },
    timings,
  );
}
export {
  allowance,
  calibrate,
  clock,
  combineLogs,
  validate,
  validateLog,
} from "./src/engine.mjs";
export { materialize } from "./src/events.mjs";
export { pool } from "./src/pool.mjs";
export { createFeed } from "./src/feed.mjs";
export { alternatives, nextDecision } from "./src/next.mjs";
export { render } from "./src/cli.mjs";
export { renderInbox } from "./src/board.mjs";
export {
  estimateDecision,
  deadlineHint,
  inboxFile,
  inboxSummary,
  prepareInbox,
  triage,
} from "./src/inbox.mjs";
