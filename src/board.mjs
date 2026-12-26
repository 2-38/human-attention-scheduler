import { readFileSync } from "node:fs";
import { inboxFile, triage } from "./inbox.mjs";
import { validateLog } from "./engine.mjs";

const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
function literal(state) {
  return JSON.stringify(state).replace(
    /[<>&\u2028\u2029]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
// The browser uses the checked-in solver. Payloads are inert JSON, never script templates.
export function renderInbox({
  input,
  settings = {},
  inferred = true,
  log = { version: 1, samples: [] },
}) {
  const file = inboxFile(input);
  triage(file.snapshot, { ...file, inferred }, settings, validateLog(log));
  const data = literal({ file, settings, inferred, log });
  const code = [
    read("engine.mjs"),
    read("inbox.mjs").replace(/^import .*from "\.\/engine\.mjs";$/m, ""),
    read("panel.mjs"),
  ]
    .join("\n")
    .replace(/^export /gm, "");
  if (/<\/script/i.test(code) || /^import /m.test(code))
    throw Error("template");
  const page = read("board.html");
  const output = page.replace(
    "<!-- CONTENT -->",
    () =>
      '<script type="application/json" id="payload">' +
      data +
      "</script>\n" +
      '<script>\n(()=>{"use strict";\n' +
      code +
      "\n})();\n</script>",
  );
  if (output === page || Buffer.byteLength(output) > 4 * 1024 * 1024)
    throw Error("size");
  return output;
}
