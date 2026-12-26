// The builder appends this to the same closure as engine.mjs. No network, storage, innerHTML or evaluation.
const payload = JSON.parse(document.getElementById("payload").textContent);
const root = document.getElementById("view"),
  nav = document.getElementById("nav"),
  statusBox = document.getElementById("status"),
  source = document.getElementById("source");
const F = payload.facts;
const emptyLog = () => ({ version: 1, samples: [] });
const blank = {
  version: 1,
  label: "手元の確認",
  now: Math.floor(Date.now() / 1000),
  cards: [],
  jobs: [],
};
const defaults = {
  policy: "steady",
  budget: 300,
  change: 30,
  next: 10800,
  base: 90,
  retain: 600,
  correct: true,
  typical: true,
};
let live = payload.mode === "demo" ? blank : validate(payload.snapshot);
let usingExample = payload.mode === "demo",
  sample = validate(payload.example);
let liveLog = validateLog(payload.log),
  demoLog = emptyLog();
let currentTab = "work",
  research = "team",
  setting = { ...defaults, ...payload.settings };
let N = 50,
  layout = "linked",
  gap = 10800,
  rate = 36,
  limit = 14,
  ttl = 0;
let active = null,
  timer = null,
  editing = null,
  linking = false,
  removePending = null,
  showMethods = false;
let localChanges = false,
  tabDisplay = 0;
const KINDS = { choice: "選択", review: "内容確認", approval: "個別承認" };
const POLS = {
  steady: "長い待ちを防ぐ",
  joint: "再開数を優先",
  fifo: "先着順",
  density: "人数÷秒数",
};
const methods = { typical: "標準", reserve: "余裕を取る", raw: "補正しない" };
const writeLog = (l) => {
  if (usingExample) demoLog = l;
  else liveLog = l;
};
const getLog = () => (usingExample ? demoLog : liveLog);
const getQueue = () => (usingExample ? sample : live);
const sep = () => el("hr", { class: "sep" });
const P = (s, k = "help") => el("p", { class: k }, s);
const note = (s) => P(s, "note");
const num = (x, d = 1) =>
  Number(x).toLocaleString("ja-JP", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
const pc = (x, d = 1) => num(100 * x, d) + "%";
const stamp = (t) =>
  new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(t * 1000);
const duration = (t) =>
  t < 60
    ? t + "秒"
    : t < 3600
      ? Math.floor(t / 60) + "分" + (t % 60 ? (t % 60) + "秒" : "")
      : Math.floor(t / 3600) +
        "時間" +
        (Math.floor((t % 3600) / 60) ? Math.floor((t % 3600) / 60) + "分" : "");
const elapsed = (t) => (t < 60 ? "1分未満" : duration(Math.floor(t / 60) * 60));
function el(name, attr = {}, ...children) {
  const node = document.createElement(name);
  for (const [k, v] of Object.entries(attr)) {
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "checked" || k === "selected" || k === "disabled")
      node[k] = !!v;
    else if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  for (const c of children.flat(5))
    if (c !== null && c !== undefined && c !== false)
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}
const div = (c, ...a) => el("div", { class: c }, ...a);
const flex = (...a) => div("flex", ...a);
const head = (...a) => div("barhead", ...a);
const txt = (...a) => el("span", {}, ...a),
  strong = (x) => el("strong", {}, x),
  title = (...a) => el("h2", {}, ...a),
  sub = (x) => el("h3", {}, x);
const button = (label, fn, kind = "", params = {}) =>
  el("button", { type: "button", class: kind, onclick: fn, ...params }, label);
const field = (label, value) => el("label", { class: "field" }, label, value);
const details = (label, ...a) =>
  el("details", {}, el("summary", {}, label), div("fold", ...a));
const option = (key, title, selected) =>
  el(
    "option",
    { value: key, selected: String(key) === String(selected) },
    title,
  );
function pick(label, data, value, fn) {
  const node = el(
    "select",
    {
      "aria-label": label,
      onchange: (e) => {
        fn(e.target.value);
        draw(label);
      },
    },
    ...Object.entries(data).map(([v, t]) => option(v, t, value)),
  );
  return field(label, node);
}
function pickNum(label, values, value, fn, formatter = duration) {
  const table = Object.fromEntries(
    [...new Set([...values, value])]
      .sort((a, b) => a - b)
      .map((v) => [v, formatter(v)]),
  );
  return pick(label, table, value, (x) => fn(+x));
}
function segments(name, values, value, fn) {
  return div(
    "seg",
    ...Object.entries(values).map(([v, label]) =>
      button(
        label,
        () => {
          fn(v);
          draw("seg:" + name + ":" + v);
        },
        "",
        {
          "aria-pressed": String(v) === String(value),
          "data-focus": "seg:" + name + ":" + v,
        },
      ),
    ),
  );
}
const figure = (key, value) =>
  el("div", {}, el("dt", {}, key), el("dd", {}, value));
const metrics = (...v) => el("dl", { class: "kpi" }, ...v);
function line(s, v, f, color = "a") {
  const bar = div("band", el("span", { class: color }));
  bar.setAttribute("aria-hidden", "true");
  bar.firstChild.style.width = Math.max(0, Math.min(1, f)) * 100 + "%";
  return div("line", head(txt(s), strong(v)), bar);
}
function gridtable(columns, rows) {
  return el(
    "table",
    {},
    el(
      "thead",
      {},
      el("tr", {}, ...columns.map((c) => el("th", { scope: "col" }, c))),
    ),
    el(
      "tbody",
      {},
      ...rows.map((row) => el("tr", {}, ...row.map((v) => el("td", {}, v)))),
    ),
  );
}
function notify(s = "", bad = false) {
  statusBox.className = bad ? "error" : "";
  statusBox.textContent = s;
}
function refresh(message) {
  draw();
  notify(message);
}
function safeNavigate(fn) {
  if (active) {
    notify("先に計測を終了するか、取り消してから移動。", true);
    return;
  }
  fn();
  editing = null;
  linking = false;
  removePending = null;
  notify();
  draw();
}
function tab(t) {
  safeNavigate(() => {
    currentTab = t;
  });
}
let otherSettings = { ...defaults };
let otherTtl = 0;
function swap() {
  safeNavigate(() => {
    usingExample = !usingExample;
    [setting, otherSettings] = [otherSettings, setting];
    [ttl, otherTtl] = [otherTtl, ttl];
    showMethods = false;
    currentTab = "work";
    tabDisplay = 0;
  });
}
function infoSource() {
  const q = getQueue();
  return usingExample
    ? "架空の例 · 自分の記録には含めない"
    : q.label +
        "　" +
        stamp(q.now) +
        (localChanges ? " 時点（手元で編集）" : " 取得（日本時間）");
}
function updateQueue(q) {
  if (active) throw new Error("active");
  validate(q);
  if (q.now > getQueue().now) ttl = 0;
  if (usingExample) sample = q;
  else {
    live = q;
    localChanges = true;
  }
  editing = null;
  linking = false;
  removePending = null;
  tabDisplay = 0;
}
const nonce = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
function download(name, object) {
  try {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(object, null, 2) + "\n"], {
        type: "application/json",
      }),
    );
    const a = el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    notify(
      "保存を開始したよ。アプリ内で保存できない場合は、HTMLをブラウザで開いて同じ操作ができる。",
    );
  } catch {
    notify("保存できなかった。HTMLをブラウザで開いて試してみて。", true);
  }
}
function upload(label, kind) {
  const file = el("input", {
    type: "file",
    accept: ".json,application/json",
    "aria-label": label,
    hidden: "",
  });
  const action = button(label, () => {
    if (active || usingExample) {
      notify("先に計測や操作例を終了してね。", true);
      return;
    }
    file.click();
  });
  file.onchange = async () => {
    const blob = file.files[0];
    if (!blob) return;
    try {
      if (blob.size > 2097152) throw new Error("file");
      const data = JSON.parse(await blob.text());
      if (active || usingExample) throw new Error("active");
      if (kind === "log") {
        const n = liveLog.samples.length;
        liveLog = combineLogs(liveLog, data);
        refresh(
          liveLog.samples.length - n + "件の計測を追加。重複分は除外した。",
        );
      } else {
        validate(data);
        if (
          live.cards.length > 0 &&
          live.label === data.label &&
          (data.now < live.now ||
            data.cards.some((c) =>
              live.cards.some(
                (old) =>
                  old.id === c.id &&
                  old.revision &&
                  (c.revision ?? 0) < old.revision,
              ),
            ))
        ) {
          notify(
            "今の一覧より古いデータが含まれるので、読み込みを見送った。",
            true,
          );
          return;
        }
        if (localChanges || live.cards.length) {
          const panel = div(
            "notice",
            P(
              "今のリストを「" +
                data.label +
                "」の" +
                data.cards.length +
                "件に置き換える。手元での変更は消える。",
            ),
            flex(
              button("読み込む", () => {
                if (active || usingExample) return;
                live = data;
                localChanges = false;
                ttl = 0;
                editing = null;
                linking = false;
                tabDisplay = 0;
                refresh("確認リストを読み込んだ。");
              }),
              button("取り消す", () => panel.remove()),
            ),
          );
          root.prepend(panel);
          return;
        }
        live = data;
        localChanges = false;
        ttl = 0;
        editing = null;
        linking = false;
        tabDisplay = 0;
        refresh("確認リストを読み込んだ。");
      }
    } catch {
      notify(
        "形式、上限、IDの重複を確認してね。今のデータは変えていない。",
        true,
      );
    } finally {
      file.value = "";
    }
  };
  return [action, file];
}
function deadline(c, t) {
  if (c.due == null) return null;
  if (c.due === t) return "今が期限";
  if (c.due < t) return "期限を" + elapsed(t - c.due) + "超過";
  return "期限まで" + elapsed(c.due - t);
}
const defaultSecs = (c) => c.seconds ?? setting.base;
function addForm(q, old) {
  const titleInput = el("input", {
    type: "text",
    maxlength: 200,
    value: old?.title || "",
    placeholder: "例　表紙の写真を選ぶ",
  });
  const seconds = el("input", {
    type: "number",
    value: old ? defaultSecs(old) : setting.base,
    min: 1,
    max: 86400,
  });
  const scope = el("input", { value: old?.scope ?? "手元", maxlength: 96 });
  const topic = el("input", { value: old?.topic ?? "個人", maxlength: 96 });
  const type = el(
    "select",
    {},
    ...Object.entries(KINDS).map(([k, v]) =>
      option(k, v, old?.kind ?? "review"),
    ),
  );
  const priorityFlag = el("input", { type: "checkbox", checked: old?.urgent });
  const due = el("input", {
    type: "number",
    step: "1",
    min: "0",
    max: "10080",
    value:
      old?.due != null
        ? Math.max(0, Math.ceil((old.due - q.now - ttl) / 60))
        : "",
    placeholder: "指定なし",
  });
  const originalDue = due.value;
  const toSave = () => {
    try {
      const baseTime =
        usingExample || old
          ? q.now + ttl
          : Math.max(q.now + ttl, Math.floor(Date.now() / 1000));
      const data = {
        ...old,
        id: old?.id ?? "d" + nonce(),
        kind: type.value,
        title: titleInput.value.trim(),
        seconds: Number(seconds.value),
        scope: scope.value.trim(),
        topic: topic.value.trim(),
        urgent: priorityFlag.checked,
        issued: old?.issued ?? baseTime,
      };
      if (due.value !== originalDue) {
        if (due.value === "") delete data.due;
        else if (!due.validity.valid) throw new Error();
        else data.due = baseTime + Number(due.value) * 60;
      }
      if (old && old.kind === "approval" && data.kind !== "approval")
        throw new Error();
      if (
        old &&
        old.scope !== data.scope &&
        q.jobs.some((a) => a.needs.includes(old.id))
      )
        throw new Error();
      updateQueue({
        ...q,
        now: baseTime,
        cards: old
          ? q.cards.map((c) => (c === old ? data : c))
          : [...q.cards, data],
      });
      refresh("手元のリストに反映した。元の項目には変更なし。");
    } catch {
      notify(
        "見出しと作業範囲、見積もりを確認。個別承認の種類と、依存のある作業範囲は固定。",
        true,
      );
    }
  };
  if (old?.kind === "approval") type.disabled = true;
  return div(
    "panel marg",
    sub(old ? "この画面で条件を変える" : "確認を追加する"),
    div("marg", field("見出し", titleInput)),
    div(
      "controls marg",
      field("作業範囲", scope),
      field("話題", topic),
      field("種類", type),
    ),
    div(
      "controls marg",
      field("見積もり（秒）", seconds),
      field("基準時刻から期限まで（分）", due),
      el("label", { class: "mini" }, priorityFlag, "優先して扱う"),
    ),
    div(
      "actions marg",
      button("反映", toSave, "primary"),
      button("取り消す", () => {
        editing = null;
        draw();
      }),
    ),
    note("手元だけで試す設定。リストを保存しないと画面を閉じた時点で消える。"),
  );
}
function jobForm(q) {
  const choices = q.cards
    .filter((c) => (c.notBefore ?? 0) <= q.now + ttl)
    .map((c) => [c, el("input", { type: "checkbox" })]);
  const id = el("input", { placeholder: "例　映像編集", maxlength: 96 });
  function add() {
    try {
      const selected = choices.filter((x) => x[1].checked).map((x) => x[0]);
      const job = {
        id: id.value.trim(),
        scope: selected[0].scope,
        needs: selected.map((c) => c.id),
      };
      updateQueue({ ...q, jobs: q.jobs.concat(job) });
      refresh("このAIが待つ確認を登録した。");
    } catch {
      notify(
        "重複していないAI名と、同じ作業範囲の確認を1つ以上選んでね。",
        true,
      );
    }
  }
  return div(
    "panel marg",
    sub("AIが待っている確認を登録"),
    note(
      "そのAIが作業を始めるのに必要な確認をすべて選ぶ。1体につき1回だけ登録。",
    ),
    div("space", field("AI名", id)),
    div(
      "marg",
      ...choices.map(([c, box]) =>
        div("space", el("label", { class: "mini" }, box, c.title)),
      ),
    ),
    div(
      "actions marg",
      button("登録", add, "primary"),
      button("取り消す", () => {
        linking = false;
        draw();
      }),
    ),
  );
}
function previewChoice(q, p, c) {
  const box = div("notice");
  const proposed = div(
    "",
    button(
      "優先した場合を比べる",
      () => {
        const force = {
          ...q,
          cards: q.cards.map((x) => (x === c ? { ...x, urgent: true } : x)),
        };
        const alt = plan(force, { ...setting, now: p.now }, getLog());
        const chosen = new Set(alt.order.map((x) => x.id));
        const was = new Set(p.order.map((x) => x.id));
        const titleById = new Map(q.cards.map((x) => [x.id, x.title]));
        const names = (ids) => ids.map((id) => titleById.get(id)).join("、");
        const lost = [...was].filter((x) => !chosen.has(x));
        const added = [...chosen].filter((x) => !was.has(x));
        const newly = alt.warnings.filter((x) => !p.warnings.includes(x));
        const ordinal = alt.order.findIndex((x) => x.id === c.id);
        box.replaceChildren(
          strong(
            ordinal < 0
              ? "優先しても今回の枠には入らない"
              : "優先すると" + (ordinal + 1) + "番目",
          ),
          P(
            "必要な時間　" +
              duration(p.seconds) +
              " → " +
              duration(alt.seconds),
          ),
          ...(p.known
            ? [
                P(
                  "再開条件がそろうAI　" +
                    p.agents +
                    "体 → " +
                    alt.agents +
                    "体",
                ),
              ]
            : []),
          ...(lost.length
            ? [P("枠から外れる確認　" + names(lost), "copy")]
            : []),
          ...(added.length ? [P("枠に入る確認　" + names(added), "copy")] : []),
          ...(newly.length
            ? [P("新たに注意が必要　" + names(newly), "warning copy")]
            : []),
          note("同じ時間で優先を指定した場合の比較。元の条件はそのまま。"),
          button(
            "比較を閉じる",
            () => {
              box.hidden = true;
              proposed.firstChild.hidden = false;
            },
            "link",
          ),
        );
        proposed.firstChild.hidden = true;
        box.hidden = false;
      },
      "link",
      { "aria-label": c.title + "を優先した場合を比べる" },
    ),
    box,
  );
  box.hidden = true;
  return proposed;
}
function cardRow(q, p, e, position) {
  const c = q.cards.find((c) => c.id === e.id),
    selected = position !== null;
  const dependencies = q.jobs.filter((j) => j.needs.includes(c.id));
  const level = c.kind === "approval" ? "個別承認" : KINDS[c.kind];
  const due = deadline(c, p.now);
  const soon = c.due != null && c.due <= p.now + setting.next + e.cost;
  const origin =
    c.source && !c.title.startsWith(c.source + " ") ? c.source + " · " : "";
  const reason =
    e.tier === 0
      ? "優先指定"
      : e.tier === 1
        ? "次に回すと期限に間に合わない可能性"
        : e.tier === 2
          ? "24時間以上待っている"
          : e.tooBig
            ? "今の枠より長い"
            : selected
              ? e.gain
                ? e.gain + "体の条件がそろう"
                : dependencies.length
                  ? "ほかの確認と合わせて必要"
                  : e.recent
                    ? "前の回答に続く確認"
                    : ""
              : "";
  const labels = [
    level,
    c.topic,
    c.seconds == null ? "時間は仮置き" : null,
    elapsed(p.now - c.issued) + "待ち",
  ].filter(Boolean);
  const desc = div(
    "",
    head(el("h3", { class: "copy" }, origin + c.title), txt(duration(e.cost))),
    div("meta", labels.join(" · ")),
    due ? P(due, soon ? "warning small" : "small") : null,
    reason
      ? P(reason, e.tier < 2 || e.tooBig ? "small warning" : "small")
      : null,
    e.late
      ? P("今始めても計画どおりでは期限を超える。", "small warning")
      : null,
  );
  if (e.recent)
    desc.append(
      el(
        "blockquote",
        { class: "copy" },
        strong("直前の回答　"),
        c.previous.text ?? "同じ作業で回答済み。内容は元の項目で確認。",
      ),
    );
  const extra = [];
  if (c.detail) extra.push(P(c.detail, "copy"));
  if (!e.recent && c.previous?.text)
    extra.push(
      el(
        "blockquote",
        { class: "copy" },
        strong("以前の回答　"),
        c.previous.text,
      ),
    );
  for (const [idx, x] of (c.prompts || []).entries()) {
    extra.push(
      div(
        "marg",
        strong((c.prompts.length > 1 ? idx + 1 + ". " : "") + x.text),
      ),
    );
    if (x.options.length)
      extra.push(
        el("ul", {}, ...x.options.map((o) => el("li", { class: "copy" }, o))),
      );
  }
  if (c.kind === "approval")
    extra.push(
      P("承認は元の依頼で個別に行う。ほかの判断とまとめて処理しない。", "note"),
    );
  if (dependencies.length)
    extra.push(
      sub("この確認を待っているAI"),
      el(
        "ul",
        {},
        ...dependencies.map((j) => {
          const other = j.needs
            .filter((id) => id !== c.id)
            .map((id) => q.cards.find((k) => k.id === id));
          return el(
            "li",
            {},
            j.id +
              (other.length
                ? "　ほかに必要な確認　" +
                  other
                    .map((k) =>
                      (k.notBefore ?? 0) > p.now ? "保留中の項目" : k.title,
                    )
                    .join("、")
                : "　この確認のみ"),
          );
        }),
      ),
    );
  if (selected)
    extra.push(
      note(
        "開始から" +
          duration(e.finish) +
          "で終了予定" +
          (e.setup
            ? "。話題の切り替えに" + duration(e.setup) + "を含む。"
            : "。"),
      ),
    );
  extra.push(
    note(
      "作業範囲　" +
        c.scope +
        "　見積もり　" +
        duration(defaultSecs(c)) +
        (c.revision ? "　取得版 " + c.revision : ""),
    ),
  );
  const acts = div(
    "actions space",
    button("時間を計る", () => begin(c), "", {
      "aria-label": c.title + "の時間を計る",
    }),
    button(
      "条件を変える",
      () => {
        editing = c.id;
        linking = false;
        draw();
      },
      "",
      { "aria-label": c.title + "の条件を変える" },
    ),
  );
  if (!c.source)
    acts.append(
      button(
        "一覧から外す",
        () => {
          removePending = c.id;
          draw();
        },
        "link",
        { "aria-label": c.title + "を一覧から外す" },
      ),
    );
  if (removePending === c.id) {
    acts.append(
      div(
        "notice",
        P("手元のリストから外す。依存があるAIの登録も一緒に外れる。"),
        flex(
          button("外す", () => {
            updateQueue({
              ...q,
              cards: q.cards.filter((x) => x !== c),
              jobs: q.jobs.filter((j) => !j.needs.includes(c.id)),
            });
            refresh("この画面から外した。元の依頼に変更なし。");
          }),
          button("戻る", () => {
            removePending = null;
            draw();
          }),
        ),
      ),
    );
  }
  desc.append(details("設問と作業の条件", ...extra), acts);
  if (!c.urgent && (position === null || position > 0) && !e.tooBig)
    desc.append(previewChoice(q, p, c));
  if (editing === c.id) desc.append(addForm(q, c));
  return el(
    "li",
    { class: "card" },
    div("index", selected ? String(position + 1) : "–"),
    desc,
  );
}
function setMode(v) {
  setting.typical = v !== "reserve";
  setting.correct = v !== "raw";
}
const method = () =>
  !setting.correct ? "raw" : setting.typical ? "typical" : "reserve";
function budgetForm() {
  const input = (value, min, max) =>
    el("input", { type: "number", min, max, value, step: 1 });
  const remaining = input(56, 0, 1440),
    later = input(3, 0, 96),
    floor = input(7, 0, 1440),
    last = input(14, 0, 1440),
    cap = input(28, 1, 1440);
  const output = div("space");
  output.setAttribute("aria-live", "polite");
  const fields = [remaining, later, floor, last, cap];
  function recalc() {
    output.replaceChildren();
    if (
      !fields.every((x) => x.value !== "" && x.validity.valid) ||
      (Number(later.value) > 1 && Number(last.value) < Number(floor.value))
    ) {
      output.append(
        note(
          "各欄に整数を入力してね。最後の回には、ほかの回と同じか、それ以上の時間を残す。",
        ),
      );
      return;
    }
    const future = Number(later.value);
    const { budget, reserve, short } = allowance({
      remaining: remaining.value * 60,
      later: future,
      floor: future > 1 ? floor.value * 60 : 0,
      lastFloor: last.value * 60,
      cap: cap.value * 60,
    });
    if (!budget) {
      output.append(
        P(
          short
            ? "後の分を確保するにはあと" + duration(short) + "必要。"
            : "後の分を残すと、今使える時間はない。",
          "warning",
        ),
      );
      return;
    }
    output.append(
      strong("今回は最大" + duration(budget)),
      note(
        "あとで使う分を" +
          duration(reserve) +
          "確保。入力例は仮の値で、予定の登録や変更はしない。",
      ),
    );
    if (budget > setting.next) {
      output.append(note("次に開く時刻と重なるので、今回の上限を短くしてね。"));
      return;
    }
    output.append(
      button(
        "この時間で比べる",
        () => {
          setting.budget = budget;
          refresh("今回の候補を" + duration(budget) + "で再計算した。");
        },
        "primary",
      ),
    );
  }
  for (const f of fields) f.addEventListener("input", recalc);
  recalc();
  return details(
    "今日の残り時間から計算",
    div(
      "controls",
      field("今日あと何分", remaining),
      field("今回を除く残り回数", later),
      field("後の各回に残す分", floor),
      field("最後の回に残す分", last),
      field("今回の上限（分）", cap),
    ),
    output,
  );
}
function settingsPanel() {
  const first = div(
    "controls",
    pickNum(
      "今使える時間",
      [60, 120, 180, 300, 420, 600, 840, 900, 960, 1200, 1800],
      setting.budget,
      (x) => {
        setting.budget = x;
        setting.next = Math.max(x, setting.next);
      },
    ),
    pickNum(
      "次に開けるまで",
      [900, 1800, 3600, 10800, 21600, 43200, 54000, 86400].filter(
        (a) => a >= setting.budget,
      ),
      setting.next,
      (x) => (setting.next = x),
    ),
    pick("並べ方", POLS, setting.policy, (x) => (setting.policy = x)),
  );
  const more = details(
    "時間の仮定と補正",
    div(
      "controls",
      pickNum(
        "話題の切り替え",
        [0, 10, 15, 30, 45, 60],
        setting.change,
        (x) => (setting.change = x),
      ),
      pickNum(
        "未設定の見積もり",
        [30, 45, 60, 90, 120, 180],
        setting.base,
        (x) => (setting.base = x),
      ),
      pickNum(
        "直前の回答の強調",
        [0, 120, 300, 600, 1800],
        setting.retain,
        (x) => (setting.retain = x),
      ),
      pick("時間の補正", methods, method(), setMode),
    ),
    note(
      "「標準」は種類別に直近15件までの実測比の中央値。「余裕を取る」は直近31件までの75パーセンタイル。5件未満では補正しない。",
    ),
  );
  more.open = showMethods;
  more.ontoggle = () => {
    if (more.isConnected) showMethods = more.open;
  };
  return div("pad", first, more, budgetForm());
}
function localTools(q) {
  const cmds = [
    button("確認を追加", () => {
      editing = "";
      linking = false;
      draw();
    }),
    q.cards.length
      ? button("AIの条件を登録", () => {
          linking = true;
          editing = null;
          draw();
        })
      : null,
  ];
  if (!usingExample) cmds.push(upload("リストを読む", "queue"));
  const used = div("actions", ...cmds);
  if (q.jobs.length) {
    const rows = q.jobs.map((j) =>
      head(
        txt(j.id + " · " + j.needs.length + "件"),
        button(
          "登録を外す",
          () => {
            updateQueue({ ...q, jobs: q.jobs.filter((x) => x !== j) });
            refresh("AIの登録を1件外した。");
          },
          "link",
          { "aria-label": j.id + "の登録を外す" },
        ),
      ),
    );
    used.append(details("登録したAI " + q.jobs.length + "体", ...rows));
  }
  if (!usingExample && q.cards.length)
    used.append(
      details(
        "一覧を保存",
        note("設問、以前の回答、作業名を含む。自分の端末で管理する。"),
        button("リストのJSONを保存", () => download("my-queue.json", q)),
      ),
    );
  return div(
    "section",
    used,
    editing === "" ? addForm(q) : linking ? jobForm(q) : null,
    note("入力はこの画面の中だけで使用。閉じる前に必要な分だけ保存できる。"),
  );
}
function relationships(q, p) {
  const map = new Map(q.cards.map((c) => [c.id, c]));
  const selected = new Set(p.order.map((c) => c.id));
  const grouped = new Map();
  for (const a of q.jobs) {
    const key = JSON.stringify(a.needs.slice().sort());
    if (!grouped.has(key))
      grouped.set(key, { agents: [], needs: a.needs.map((id) => map.get(id)) });
    grouped.get(key).agents.push(a.id);
  }
  const groups = [...grouped.values()];
  const show = (g) => g.needs.every((c) => selected.has(c.id));
  groups.sort(
    (a, b) =>
      Number(show(b)) - Number(show(a)) || b.agents.length - a.agents.length,
  );
  const v = details(
    "どの作業が進められる？",
    ...groups.map((g) =>
      div(
        "pathrow",
        div(
          "nodes",
          ...g.needs.map((c) => {
            const ok = selected.has(c.id);
            return div(
              "branch",
              el(
                "span",
                {
                  class: ok ? "check" : "hollow",
                  "aria-label": ok ? "今回の候補" : "枠外",
                },
                ok ? "●" : "○",
              ),
              txt((c.notBefore ?? 0) > p.now ? "保留中" : c.title),
            );
          }),
        ),
        div("edge", txt("→")),
        div(
          "nodes",
          sub(g.agents.join("、")),
          P(
            show(g)
              ? "すべて今回の候補"
              : "残り" +
                  g.needs.filter((c) => !selected.has(c.id)).length +
                  "件",
            "small",
          ),
        ),
      ),
    ),
    note("● は今回扱う候補、○ は枠の外。承認や回答はここでは行わない。"),
  );
  return v;
}
function workspace() {
  const q = getQueue();
  const reference = q.now + ttl;
  const p = plan(q, { ...setting, now: reference }, getLog());
  const n = p.order.length + p.left.length;
  const top = head(
    div(
      "",
      sub(usingExample ? "旅の動画を仕上げる例" : "取得時点の確認リスト"),
      P(
        usingExample
          ? "時間を変えて、選ばれる項目を比べられる。"
          : n
            ? n + "件の確認あり"
            : "元の項目は自動更新しない。",
      ),
    ),
    button(
      usingExample ? "自分の一覧に戻る" : "操作例を試す",
      swap,
      usingExample ? "" : "primary",
    ),
  );
  const wrap = div("", top);
  if (!usingExample && live.cards.length) {
    wrap.append(
      note(
        "基準時刻　" +
          stamp(reference) +
          "。自動更新なし。最新の項目は元の画面で確認。",
      ),
    );
    if (reference + 60 < Math.floor(Date.now() / 1000))
      wrap.append(
        button(
          "現在時刻で再計算",
          () => {
            ttl = Math.max(0, Math.floor(Date.now() / 1000) - q.now);
            refresh("経過時間だけを更新。元の項目は再取得していない。");
          },
          "link",
        ),
      );
  }
  if (p.unconfirmed)
    wrap.append(
      P(
        "依存先が変わった" +
          p.unconfirmed +
          "体は要確認。新しい状況が届くまで再開数の集計から外す。",
        "notice",
      ),
    );
  if (p.omitted || p.snoozed)
    wrap.append(
      P(
        "保留中の" +
          (p.snoozed + p.omitted) +
          "件は対象外。" +
          (p.deferredRisk
            ? "保留が明けてすぐに始めても期限を超える見込みが" +
              p.deferredRisk +
              "件ある。"
            : ""),
        "note",
      ),
    );
  if (usingExample)
    wrap.append(
      button(
        "例を最初に戻す",
        () => {
          sample = payload.example;
          setting = { ...defaults };
          tabDisplay = 0;
          editing = null;
          linking = false;
          removePending = null;
          draw();
        },
        "link",
      ),
    );
  if (!n) {
    return div(
      "",
      wrap,
      div(
        "panel marg bottom",
        title(
          usingExample ? "例の確認はすべて対象外" : "この時点では確認待ちが0件",
        ),
        P(
          "4つの確認を6体のAIが待つ例で、優先順位の変化を試せる。",
          "help space",
        ),
      ),
      localTools(q),
      F ? linkResearch("team", "仮想のチームで再開数を比べる") : null,
    );
  }
  wrap.append(settingsPanel());
  const stats = div(
    "panel",
    metrics(
      figure("今回の候補", p.order.length + " / " + n + "件"),
      figure("必要な時間", duration(p.seconds)),
      figure(
        "再開条件がそろうAI",
        p.known ? p.agents + " / " + p.known + "体" : "未登録",
      ),
    ),
    line(
      "今回の時間配分",
      "残り " + duration(p.budget - p.seconds),
      p.seconds / p.budget,
    ),
    note(
      (p.minimum > p.budget
        ? "この見積もりで全部に答えるには少なくともあと" +
          duration(p.minimum - p.budget) +
          "。"
        : "") +
        (p.known
          ? "必要な判断がすべて済んだ場合の見込み。"
          : "元の記録に依存情報がない場合、再開数は出さない。"),
    ),
  );
  if (p.provisional)
    stats.append(
      note(p.provisional + "件は1件" + duration(setting.base) + "と仮定。"),
    );
  if (p.missingPriority)
    stats.append(
      note(
        "期限や見積もり、作業の依存関係が未登録。並びは仮の目安だよ。急ぐものは「条件を変える」で優先に指定できる。",
      ),
    );
  if (p.bounded)
    stats.append(
      P(
        "件数が多いため候補を絞った近似。最適な組み合わせの保証はない。",
        "note",
      ),
    );
  if (p.backlog)
    stats.append(
      P("次の確認機会と待ち時間を考慮して、古い質問を先に選んだ。", "note"),
    );
  if (p.canRefine)
    stats.append(
      button(
        "別の組み合わせも調べる",
        () => {
          setting.refine = true;
          draw();
        },
        "link",
      ),
    );
  if (p.refinement) {
    stats.append(
      note(
        p.refinement.extraAgents
          ? "同じ持ち時間で、再開条件がそろうAIが" +
              p.refinement.extraAgents +
              "体増えた。"
          : "別の組み合わせでも再開できる数は増えなかった。",
      ),
      button(
        "最初の計算に戻す",
        () => {
          setting.refine = false;
          draw();
        },
        "link",
      ),
    );
  }
  if (p.warnings.length)
    stats.append(
      div(
        "notice",
        strong("枠外または遅れるおそれのある確認 " + p.warnings.length + "件"),
        P(
          p.warnings
            .map((id) => q.cards.find((a) => a.id === id).title)
            .join("、"),
        ),
      ),
    );
  if (p.approvals)
    stats.append(note("承認が必要な" + p.approvals + "件は個別に判断。"));
  if (p.known) stats.append(relationships(q, p));
  wrap.append(stats);
  if (!p.order.length)
    wrap.append(
      P(
        "今の枠に入る項目がない。使える時間を増やして再計算できる。",
        "warning marg",
      ),
    );
  wrap.append(
    el("ol", { class: "list" }, ...p.order.map((x, i) => cardRow(q, p, x, i))),
  );
  if (p.left.length) {
    const block = details(
      "今回の枠に入らない確認　" + p.left.length + "件",
      el(
        "ul",
        { class: "list" },
        ...p.left.slice(0, tabDisplay + 12).map((e) => cardRow(q, p, e, null)),
      ),
      tabDisplay + 12 < p.left.length
        ? button("続きを見る", () => {
            tabDisplay += 12;
            draw();
          })
        : null,
    );
    block.open =
      p.left.some(
        (e) => e.tier < 3 || e.id === editing || e.id === removePending,
      ) || tabDisplay > 0;
    wrap.append(block);
  }
  wrap.append(localTools(q));
  return wrap;
}
function begin(c) {
  if (active) return;
  active = {
    card: c,
    t: clock(),
    time: defaultSecs(c),
    demo: usingExample,
    pausedByPage: false,
  };
  active.t.start(performance.now());
  currentTab = "timing";
  draw();
}
function finish(keep) {
  if (!active) return;
  if (keep) {
    const total = Math.floor(active.t.elapsed(performance.now()) / 1000);
    if (total < 1 || total > 7200) {
      notify("1秒以上、2時間以内の記録だけ保存できる。", true);
      return;
    }
    try {
      const s = {
        nonce: nonce(),
        kind: active.card.kind,
        nominal: active.time,
        active: total,
      };
      writeLog(combineLogs(getLog(), { version: 1, samples: [s] }));
    } catch {
      notify("記録を追加できない。件数を確認してね。", true);
      return;
    }
  }
  active = null;
  currentTab = "timing";
  refresh(
    keep
      ? usingExample
        ? "例の記録に追加。実際の見積もりには使わない。"
        : "記録を追加。保存するには「記録を書き出す」を選ぶ。"
      : "計測を取り消した。",
  );
}
function formatClock(now) {
  const s = Math.floor(now / 1000);
  return [Math.floor(s / 60), s % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
function timerView() {
  const t = active.t,
    c = active.card;
  const display = div("log", formatClock(t.elapsed(performance.now())));
  timer = setInterval(() => {
    if (active && t.running)
      display.textContent = formatClock(t.elapsed(performance.now()));
  }, 250);
  const toggle = button(
    t.running ? "一時停止" : "再開",
    () => {
      if (t.running) t.pause(performance.now());
      else {
        t.start(performance.now());
        active.pausedByPage = false;
      }
      draw();
    },
    "primary",
  );
  return div(
    "",
    P(usingExample ? "架空の例の計測" : "手元で計測中", "small"),
    title(c.title),
    P(KINDS[c.kind] + " · 元の見積もり " + duration(active.time)),
    div(
      "panel marg",
      display,
      flex(
        toggle,
        button("終了して記録", () => finish(true)),
        button("取り消す", () => finish(false), "link"),
      ),
    ),
    active.pausedByPage
      ? P("画面を離れたので停止中。続ける場合は再開。", "notice")
      : null,
    note(
      "判断に使った時間だけを記録する。別の作業をするときは一時停止。このページが非表示になると自動で止まる。計測を終えても、元の依頼への返信や承認にはならない。",
    ),
    c.prompts ? div("marg", ...c.prompts.map((x) => P(x.text, "copy"))) : null,
  );
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && active?.t.running) {
    active.t.pause(performance.now());
    active.pausedByPage = true;
    draw();
  }
});
function timing() {
  if (active) return timerView();
  const l = getLog(),
    stats = calibrate(l, method() === "typical");
  const count = l.samples.length;
  const modeText = method();
  const rows = Object.entries(stats).map(([kind, v]) => [
    KINDS[kind],
    v.n + "件",
    !setting.correct
      ? "補正なし"
      : v.n < 5
        ? "あと" + (5 - v.n) + "件"
        : num(v.factor, 2) + "倍",
    duration(Math.ceil(90 * (setting.correct ? v.factor : 1))),
  ]);
  const pane = div(
    "",
    head(
      title(usingExample ? "操作例の計測" : "回答に使った時間"),
      button(usingExample ? "自分の記録に戻る" : "操作例に切り替え", swap),
    ),
    P(
      "質問の到着から返信までの時間には、離席中の時間も含まれる。ここでは自分で計った時間だけを使う。",
      "help space",
    ),
    div(
      "panel marg",
      head(
        sub("計測 " + count + " 件"),
        segments("cal", methods, modeText, setMode),
      ),
      div("marg", gridtable(["種類", "対象", "補正", "仮に90秒"], rows)),
      note(
        "5件から反映。標準は直近15件までの中央値、余裕を取る場合は直近31件までの75パーセンタイル。元の見積もりと計測値の比を0.5〜3倍に収める。",
      ),
    ),
  );
  if (Object.values(stats).some((v) => v.clipped))
    pane.append(
      P("補正の範囲を超える種類がある。元の見積もりも見直してね。", "notice"),
    );
  if (usingExample) {
    pane.append(
      div(
        "actions marg",
        button("架空の記録5件を試す", () => {
          demoLog = {
            version: 1,
            samples: [100, 120, 120, 135, 165].map((active, i) => ({
              kind: "choice",
              nominal: 90,
              active,
              nonce: (i + 1).toString(16).padStart(32, "0"),
            })),
          };
          refresh("操作例の「選択」に5件反映した。実際の記録はそのまま。");
        }),
        button("例の記録をリセット", () => {
          demoLog = emptyLog();
          draw();
        }),
      ),
    );
  } else {
    pane.append(
      div(
        "actions marg",
        upload("記録を読み込む", "log"),
        button("記録を書き出す", () => download("timings.json", l), "", {
          disabled: !count,
        }),
      ),
    );
  }
  pane.append(
    div(
      "marg",
      button("確認リストから時間を計る", () => tab("work"), "primary"),
    ),
    note(
      "含まれるのは種類、見積秒数、計測秒数、重複防止用の乱数。設問や回答、案件名は記録しない。閉じると消えるので、続けて使う場合は書き出しておく。",
    ),
  );
  if (count) {
    pane.append(
      div(
        "marg",
        sub("直近の記録"),
        gridtable(
          ["種類", "見積もり", "計測時間", "操作"],
          l.samples
            .slice(-8)
            .reverse()
            .map((s, i) => [
              KINDS[s.kind],
              duration(s.nominal),
              duration(s.active),
              button(
                "除く",
                () => {
                  writeLog({
                    ...l,
                    samples: l.samples.filter((x) => x.nonce !== s.nonce),
                  });
                  refresh(
                    "この画面の集計から除いた。保存済みファイルには影響しない。",
                  );
                },
                "link",
                { "aria-label": i + 1 + "件目を計測から除く" },
              ),
            ]),
        ),
      ),
    );
  }
  return pane;
}
const linkResearch = (name, label) =>
  button(
    label,
    () => {
      research = name;
      tab("evidence");
    },
    "link",
  );
function loadPane() {
  const all = F.runs.filter((x) => x.rate === rate);
  if (!all.some((x) => x.seconds === limit * 60)) limit = 14;
  const rows = all.filter((x) => x.seconds === 840);
  const b = all.filter((x) => x.policy === "steady");
  const current = b.find((x) => x.seconds === limit * 60);
  const max = b.length > 1;
  return div(
    "",
    title("質問が増えたとき、どのくらい待つか"),
    P(
      "仮想の質問を28日間発生させ、同じ条件を100回ずつ試した。1人が1日4回、各枠の開始時に質問を選ぶ。",
      "help space",
    ),
    div(
      "marg",
      segments(
        "rate",
        {
          20: "20件 / 日",
          28: "28件 / 日",
          32: "32件 / 日",
          36: "36件 / 日",
          48: "48件 / 日",
        },
        rate,
        (v) => {
          rate = +v;
          limit = 14;
        },
      ),
    ),
    div(
      "grid marg",
      div(
        "panel",
        sub("14分ずつ確保した場合"),
        note("24時間以内に回答できなかった割合"),
        rows.map((x, i) =>
          line(POLS[x.policy], pc(x.late, 2), x.late, ["d", "b", "a"][i]),
        ),
        note("棒の幅は0〜100%。0.00%でも、今後の遅れがないとは限らない。"),
      ),
      div(
        "",
        sub("時間のかかる質問への影響"),
        div(
          "marg",
          gridtable(
            ["並べ方", "難問の遅れ", "最終残り"],
            rows.map((x) => [
              POLS[x.policy],
              pc(x.hardLate, 2),
              num(x.waiting) + "件",
            ]),
          ),
        ),
        note(
          "見積もり180秒の質問を難問とした。最終残りは、観測終了時点の未回答数の平均。直近24時間に来た分を含む。",
        ),
      ),
    ),
    div(
      "section marg",
      sub("長い待ちを防ぐ設定で時間を変える"),
      max
        ? div(
            "marg",
            segments(
              "limit",
              Object.fromEntries(
                b.map((x) => [x.seconds / 60, x.seconds / 60 + "分"]),
              ),
              limit,
              (x) => (limit = +x),
            ),
          )
        : note("この件数は14分のみ検証。"),
      div(
        "marg",
        metrics(
          figure("1日の確保時間", limit * 4 + "分"),
          figure("24時間超", pc(current.late, 2)),
          figure("難問の24時間超", pc(current.hardLate, 2)),
          figure("最も長い待ち", num(current.worst) + "時間"),
        ),
      ),
      note(
        "全試行のうち24時間超は" +
          num(current.den, 0) +
          "件中" +
          num(current.late_events, 0) +
          "件。集計終了時点で24時間を超えた未回答分も含む。最も長い待ちは観測終了までの経過時間。",
      ),
    ),
    details(
      "試算の前提",
      P(
        "1日の質問数を固定し、時刻を24時間に均等な確率で発生させた。所要時間は45秒、90秒、180秒。話題が変わるたびに30秒を足した。約4%の質問には6時間の期限がある。毎日同じ条件を仮定した結果で、実際の運用では結果が変わる。",
      ),
      note(
        "「長い待ちを防ぐ」は、優先指定と直近の期限を優先し、最古の待ちが12時間に近づくか次の機会で丸1日を超えそうなときに、先に古い質問を1つ取る。その後は話題と所要時間を考慮する。期限を保証する機能はない。",
      ),
    ),
  );
}
function teamPane() {
  const rows = F.focus.filter(
    (x) => x.layout === layout && x.n === N && x.gap === gap,
  );
  return div(
    "",
    title("確認を組み合わせると、何体が動けるか"),
    P(
      "14分間で必要な判断がすべて済むAIの数。実際に再開できるかは、回答内容にもよる。",
      "help space",
    ),
    div(
      "controls marg",
      pickNum(
        "待っているAI",
        [10, 30, 50, 100],
        N,
        (x) => (N = x),
        (v) => v + "体",
      ),
      pick(
        "必要な確認",
        {
          single: "1体につき1件",
          linked: "複数の確認",
          shared: "共通の確認あり",
        },
        layout,
        (v) => (layout = v),
      ),
      pickNum("次の機会まで", [10800, 54000], gap, (v) => (gap = v)),
    ),
    div(
      "grid marg",
      div(
        "panel",
        sub("再開条件がそろうAIの平均"),
        rows.map((r, i) =>
          line(
            POLS[r.policy],
            num(r.gains, 2) + "体",
            r.gains / N,
            ["d", "b", "a"][i],
          ),
        ),
      ),
      div(
        "",
        sub("今回の枠に入る件数"),
        div(
          "marg",
          gridtable(
            ["並べ方", "回答", "注意あり"],
            rows.map((r) => [
              POLS[r.policy],
              num(r.answered, 1) + "件",
              num(r.warnings, 1) + "件",
            ]),
          ),
        ),
        note(
          "注意ありは優先、期限が近い、または長く待っているのに枠に入らない項目と、枠内でも期限を超える項目。",
        ),
      ),
    ),
    note(
      "仮想の各条件を200回比較。すでに届いている質問だけで計算した。ここでの体数と、1日の質問件数には対応関係がない。",
    ),
    details(
      "探索の限界と検算",
      P(
        "依存のまとまりが大きいときは、すべての組み合わせを調べず候補を絞る。選択中の条件では、再開数優先の" +
          pc(rows.find((x) => x.policy === "joint").bounded) +
          "が近似だった。",
      ),
      note(
        "別の50体、複数の確認、14分の200例で、再開数優先を整数計画で検算。全例の合計は最適な場合の" +
          num(F.oracle.maximum, 0) +
          "体に対し" +
          num(F.oracle.joint, 0) +
          "体。" +
          F.oracle.same +
          "例で最適な再開数と一致した。",
      ),
      F.frontier
        ? sub("初めて使う400例で、もう一度組み合わせを探した結果")
        : null,
      ...(F.frontier || []).map((r) =>
        P(
          r.agents +
            "体の" +
            r.n +
            "例で、最大の再開数と一致したのは初回" +
            r.first.verified +
            "例、再計算後" +
            r.second.verified +
            "例。最大の差は再計算後で" +
            r.second.largest_gap +
            "体。",
        ),
      ),
      F.frontier
        ? note(
            "14分枠で、複数の判断が必要な例を使い、期限などで先に決めた分を固定して比較した。上のグラフは初回の計算。再計算で候補を絞った場合は最適な組み合わせを保証できない。",
          )
        : null,
    ),
  );
}
let clockGroup = "original",
  arrivalStyle = "uniform",
  dayRate = 36;
function dailyPane() {
  const r = F.daily.find(
    (x) =>
      x.rate === dayRate &&
      x.profile === arrivalStyle &&
      x.pattern === clockGroup,
  );
  const modes = ["fixed", "flex", "guard"],
    labels = ["均等", "変動", "最後を確保"];
  const minutes = (v) => num(v, 1) + "分";
  const row = (label, key, format = (x) => pc(x, 2)) => [
    label,
    ...modes.map((m) => format(r[m][key])),
  ];
  return div(
    "",
    title("1日56分をどう使うか"),
    P(
      "最初から均等に分けるか、混んでいるときに長く使うか。開く時刻と質問が届く時間帯を変えて比べられる。",
      "help space",
    ),
    div(
      "controls marg openings",
      pickNum(
        "1日の質問数",
        [20, 32, 36, 48],
        dayRate,
        (x) => (dayRate = x),
        (x) => x + "件",
      ),
      pick(
        "質問が届く時間帯",
        {
          uniform: "昼夜にばらける",
          cluster: "朝・昼・夕方に集中",
          evening: "夜に集中",
        },
        arrivalStyle,
        (x) => (arrivalStyle = x),
      ),
      pick(
        "確認を始める時刻",
        {
          original: "10:46・13:46・16:46・19:46",
          day: "7:46・11:46・15:46・19:46",
          wide: "7:46・12:46・17:46・21:46",
          three: "7:46・13:46・19:46",
        },
        clockGroup,
        (x) => (clockGroup = x),
      ),
    ),
    div(
      "grid marg",
      div(
        "panel",
        sub("24時間以内に回答できなかった割合"),
        modes.map((m, i) =>
          line(labels[i], pc(r[m].late, 2), r[m].late, ["c", "a", "b"][i]),
        ),
        note(
          "難問は1件3分かかる想定。短い期限は質問から6時間。優先度と回答順の決め方は共通。",
        ),
      ),
      div(
        "",
        gridtable(
          ["条件", ...labels],
          [
            row("難問の24時間超", "hardLate"),
            row("夕方の24時間超", "pmLate"),
            row("短い期限を超過", "deadlineMiss"),
            row("1日平均", "spend", minutes),
            row("初回の平均", "first", minutes),
            row("最後の平均", "last", minutes),
            row("1回の最長", "peak", minutes),
            row("均等枠を超えた回", "over", (x) => pc(x, 1)),
          ],
        ),
        note(
          "夕方は17時から20時までに届いた分。1日平均は実際に枠を使った時間の試算。",
        ),
      ),
    ),
    div(
      "section",
      sub("あとに残す時間の違い"),
      P(
        clockGroup === "three"
          ? "均等なら各18分40秒。変動なら次の各回に9分20秒ずつ残す。最後を確保する場合は最終回に18分40秒残す。"
          : "均等なら各14分。変動なら次の各回に7分ずつ残す。最後を確保する場合は最終回に14分残す。",
      ),
      note(
        "時間を変えられる2方式の上限は1回28分。前の回で余った時間はその日のうちに使える。確認を始めたあとで届いた質問は次の回に回す。",
      ),
      note(
        (arrivalStyle === "uniform"
          ? "到着時刻は24時間に均等に分布。"
          : arrivalStyle === "cluster"
            ? "8割は9時、13時、17時からの各30分に集中。"
            : "8割は18時45分から19時30分に集中。") +
          "同じ質問で28日分を100回ずつ試算。追加検証用の独立した試行で、他のタブとは乱数が異なる。",
      ),
    ),
  );
}
function duePane() {
  const data = F.gaps,
    r = data[0];
  return div(
    "",
    title("枠が開く前に期限が来るとき"),
    P(
      "6時間以内の回答が必要な仮想の質問。1日4回、各14分で、確認する時刻だけを変えた。",
      "help space",
    ),
    div(
      "grid marg",
      div(
        "panel",
        sub("6時間の期限を過ぎた割合"),
        data.map((x, i) =>
          line(
            x.hours.split("-").join("・") + "時終了",
            pc(x.miss / x.deadlines, 2),
            x.miss / x.deadlines,
            i === 0 ? "c" : "a",
          ),
        ),
      ),
      div(
        "",
        sub("11・14・17・20時終了の場合"),
        div(
          "metric marg",
          div("stat", num(r.impossible, 0) + " / " + num(r.miss, 0)),
          P("件"),
        ),
        P(
          "期限を過ぎた質問のうち、ほかの質問がゼロでも、枠の開始を待つと間に合わないもの。",
          "help",
        ),
        note(
          "期限が短いときは、次に答えられる時刻を入れてから確認する。順番だけでは解消できないことがある。",
        ),
      ),
    ),
    note(
      "昼夜を通して毎日20、32、36、48件。各28日間を100回ずつ試算し、期限まで観測できた" +
        num(r.deadlines, 0) +
        "件を集計。即時通知や夜間の回答は設定していない。",
    ),
  );
}
function evidence() {
  const panel = {
    load: loadPane,
    team: teamPane,
    due: duePane,
    day: dailyPane,
  }[research]();
  return div(
    "",
    div(
      "bottom",
      segments(
        "research",
        {
          team: "再開できる数",
          load: "24時間の待ち",
          due: "短い期限",
          ...(F.daily ? { day: "時間の配分" } : {}),
        },
        research,
        (x) => (research = x),
      ),
    ),
    div("titleline bottom", P("仮想条件での比較", "small")),
    panel,
    div(
      "actions marg",
      button(
        usingExample ? "例の確認リストへ" : "操作例を試す",
        () => (usingExample ? tab("work") : swap()),
        "primary",
      ),
      button("計測の仕組みを見る", () => tab("timing"), "link"),
    ),
  );
}
function draw(focus) {
  clearInterval(timer);
  source.textContent =
    currentTab === "evidence" ? "架空の質問を使った試算" : infoSource();
  const tabs = {
    work: "確認リスト",
    timing: "時間を計る",
    ...(F ? { evidence: "検証結果" } : {}),
  };
  nav.replaceChildren(
    ...Object.entries(tabs).map(([k, label]) =>
      button(label, () => tab(k), "", { "aria-pressed": k === currentTab }),
    ),
  );
  root.replaceChildren(
    currentTab === "work"
      ? workspace()
      : currentTab === "timing"
        ? timing()
        : evidence(),
  );
  if (!focus && editing !== null) {
    const editingField = root.querySelector(
      'input[placeholder="例　表紙の写真を選ぶ"]',
    );
    if (editingField) editingField.focus();
  }
  if (focus) {
    const item = [...root.querySelectorAll("[data-focus],[aria-label]")].find(
      (x) =>
        x.dataset.focus === focus || x.getAttribute("aria-label") === focus,
    );
    item?.focus({ preventScroll: true });
  }
}
try {
  draw();
} catch {
  notify("データと画面の形式が合わない。元の項目には変更なし。", true);
}
