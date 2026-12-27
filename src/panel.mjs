// The public page is entirely offline. A trusted native wrapper can supply a foreground reader.
(() => {
  const transport = null; /* local integration */
  const live = !!transport;
  const $ = (id) => document.getElementById(id);
  const node = (tag, text = "", className = "") => {
    const n = document.createElement(tag);
    n.textContent = String(text).replace(/[\u202a-\u202e\u2066-\u2069]/g, "");
    if (className) n.className = className;
    return n;
  };
  const button = (text, action, className = "") => {
    const b = node("button", text, className);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  };
  const pill = (s, cls = "") => node("span", s, "chip " + cls);
  const time = (s) =>
    !s
      ? "0秒"
      : (s >= 3600 ? Math.floor(s / 3600) + "時間" : "") +
        (s % 3600 >= 60 ? Math.floor((s % 3600) / 60) + "分" : "") +
        (s % 60 ? (s % 60) + "秒" : "");
  function when(sec, offset, detailed = false) {
    const d = new Date((sec + (offset ?? 0) * 60) * 1000);
    const n = (v) => String(v).padStart(2, "0");
    const zone =
      offset === 540
        ? " JST"
        : !offset
          ? " UTC"
          : " UTC" +
            (offset < 0 ? "−" : "+") +
            n(Math.floor(Math.abs(offset) / 60)) +
            ":" +
            n(Math.abs(offset) % 60);
    return (
      (detailed ? d.getUTCFullYear() + "/" : "") +
      (d.getUTCMonth() + 1) +
      "/" +
      d.getUTCDate() +
      " " +
      n(d.getUTCHours()) +
      ":" +
      n(d.getUTCMinutes()) +
      (detailed ? ":" + n(d.getUTCSeconds()) : "") +
      zone
    );
  }
  const kind = { choice: "選択", review: "確認", approval: "承認" };
  const via = {
    thread: "会話の入力待ち",
    link: "関連作業の待ち状態",
    session: "セッションの操作待ち",
  };
  const initial = JSON.parse($("payload").textContent);
  const defaults = {
    policy: "steady",
    budget: 300,
    change: 30,
    next: 10800,
    correct: true,
    typical: true,
    ...initial.settings,
  };
  let settings = { ...defaults },
    log = validateLog(initial.log),
    inferred = initial.inferred;
  let file = null,
    reports = [],
    metadata = new Map(),
    sourceOK = true,
    failed = false;
  let selected = "",
    current = null,
    measurement = null,
    saving = false,
    opening = false;
  let busy = false,
    serial = 0,
    lastRequest = -Infinity,
    loadedAt = 0,
    stale = false;
  let foreground = !document.hidden,
    pendingFocus = false;
  let tweaks = new Map();
  const ageLimit = 120000;
  const detailId = (x) => JSON.stringify([x.id, x.revision ?? 0, x.issued]);
  function message(text = "", warn = false) {
    $("message").classList.toggle("fail", warn);
    $("message").hidden = !text;
    $("message").textContent = text;
  }
  function updateInputs() {
    $("duration").value = +(settings.budget / 60).toFixed(5);
    $("later").value = +(settings.next / 60).toFixed(5);
    $("switch").value = settings.change;
    $("infer").checked = inferred;
    $("how").value = settings.correct
      ? settings.typical
        ? "typical"
        : "reserve"
      : "raw";
    document
      .querySelectorAll("[data-min]")
      .forEach((b) =>
        b.setAttribute(
          "aria-pressed",
          String(+b.dataset.min * 60 === settings.budget),
        ),
      );
  }
  function budget(sec) {
    if (!Number.isInteger(sec) || sec < 1 || sec > 86400) {
      updateInputs();
      message("1秒から24時間までの範囲で入力してください。", true);
      return;
    }
    settings.budget = sec;
    settings.next = Math.max(sec, settings.next);
    selected = "";
    $("list").scrollTop = 0;
    message();
    draw();
  }
  document
    .querySelectorAll("[data-min]")
    .forEach((b) =>
      b.addEventListener("click", () => budget(+b.dataset.min * 60)),
    );
  $("duration").onchange = () =>
    budget(Math.round($("duration").valueAsNumber * 60));
  $("switch").onchange = () => {
    const n = $("switch").valueAsNumber;
    if (Number.isInteger(n) && n >= 0 && n <= 3600) {
      settings.change = n;
      message();
    } else
      message("切り替えには0秒から3600秒までの整数を指定してください。", true);
    draw();
  };
  $("later").onchange = () => {
    const n = Math.round($("later").valueAsNumber * 60);
    if (n >= settings.budget && n <= 604800) {
      settings.next = n;
      message();
    } else message("今使える時間以上、7日以内にしてください。", true);
    draw();
  };
  $("infer").onchange = () => {
    inferred = $("infer").checked;
    draw();
  };
  $("how").onchange = () => {
    settings.correct = $("how").value !== "raw";
    settings.typical = $("how").value !== "reserve";
    draw();
  };
  $("reset").onclick = () => {
    tweaks.clear();
    settings = { ...defaults };
    inferred = initial.inferred;
    selected = "";
    message();
    draw();
  };
  function addStat(label, value) {
    const n = node("span", label + " ");
    n.append(node("span", value, "statNum"));
    $("stats").append(n);
  }
  const affected = () => reports.filter((x) => x.problems.length);
  function status() {
    const firstDate = file ? when(file.snapshot.now, file.offsetMinutes) : "";
    $("stamp").textContent = !file
      ? ""
      : (live ? "" : "取得時点　") + firstDate;
    $("devices").hidden = !reports.length;
    $("devices").textContent =
      reports.length - affected().length + "/" + reports.length + "台を確認";
    $("coverage").replaceChildren();
    for (const h of reports) {
      const card = node("section", "", "source");
      card.append(
        node(
          "strong",
          h.label +
            (h.problems.length ? "　未取得あり" : "　" + h.pending + "件"),
        ),
      );
      const count = h.roster.filter((r) => r.ok).length;
      const meta =
        h.problems.includes("roster") ||
        h.problems.includes("unavailable") ||
        h.problems.includes("invalid")
          ? "一覧を取得できません"
          : count + "/" + h.roster.length + "ボット　実行中" + h.active + "件";
      card.append(node("p", meta));
      for (const r of h.roster)
        card.append(
          node("p", r.name + "　" + (r.ok ? r.open + "件" : "未取得")),
        );
      if (h.hidden) card.append(node("p", "保留 " + h.hidden + "件"));
      if (h.unclear) card.append(node("p", "対応不明 " + h.unclear + "件"));
      if (h.problems.length && h.problems.every((p) => p === "detail"))
        card.append(node("p", "一部の質問は本文を取得できません"));
      $("coverage").append(card);
    }
    const warnings = [];
    if (failed || stale)
      warnings.push(
        !file
          ? "確認待ちを取得できませんでした。更新を試してください。"
          : "前回の内容を表示中です。最新の状態を取得してから元の画面を開いてください。",
      );
    if (!sourceOK)
      warnings.push(
        affected()
          .map((x) => x.label)
          .join("、") +
          "から一部の情報を取得できません。取得できた範囲で集計しています。",
      );
    $("notice").hidden = !warnings.length;
    $("notice").textContent = warnings.join(" ");
    $("refresh").disabled = busy || opening || saving;
    $("updateLabel").textContent = busy ? "更新中…" : "更新";
    $("pending").hidden = !!file || !busy;
    document.querySelectorAll(".origin").forEach((b) => {
      b.disabled = opening || busy || failed || stale;
      b.textContent = opening ? "項目の状態を確認中…" : "元の会話を開く ↗";
    });
    if ((failed || stale) && file && current?.r) summary(current.r);
  }
  function toggleAbout(show) {
    $("about").hidden = !show;
    $("devices").setAttribute("aria-expanded", String(show));
  }
  $("devices").onclick = () => toggleAbout($("about").hidden);
  $("closeAbout").onclick = () => toggleAbout(false);
  function summary(r) {
    const p = r.schedule;
    const total = p.order.length + p.left.length;
    $("period").textContent =
      (live ? "今使える時間" : file.snapshot.label) +
      (sourceOK && !stale && !failed ? "" : "　取得分");
    $("headline").textContent = total
      ? p.left.length
        ? p.order.length
          ? time(p.budget) +
            "で" +
            p.order.length +
            "件、残り" +
            p.left.length +
            "件"
          : time(p.budget) + "に収まる確認はありません"
        : time(p.budget) + "で全" + total + "件"
      : !sourceOK || failed || stale
        ? "全体の件数は不明"
        : p.unconfirmed
          ? "対応不明の作業があります"
          : "いま確認待ちはありません";
    $("meter").replaceChildren();
    $("meter").hidden = !total;
    const segment = (n, cls) => {
      const bar = node("span", "", cls);
      bar.style.width = (n / p.budget) * 100 + "%";
      $("meter").append(bar);
    };
    p.order.forEach((e, i) => {
      if (e.setup) segment(e.setup, "gap");
      segment(e.cost, i % 2 ? "alt" : "");
    });
    $("meter").setAttribute(
      "aria-label",
      "見込み" + time(p.seconds) + "、残り" + time(p.budget - p.seconds),
    );
    $("stats").replaceChildren();
    if (total) {
      addStat("見込み", time(p.seconds));
      addStat("余り", time(p.budget - p.seconds));
      if (p.switches)
        addStat("うち切り替え", time(p.switches * settings.change));
      if (p.known)
        addStat(
          "再開条件がそろうAI",
          "明示 " +
            r.declaredReady +
            "体" +
            (r.evidence.length ? "、推定 " + r.inferredReady + "体" : ""),
        );
      else addStat("待つAIとの対応", inferred ? "不明" : "明示分なし");
    } else addStat("使える時間", time(p.budget));
    const unresolved =
      p.unconfirmed - r.ignored.filter((i) => i.reason === "disabled").length;
    if (unresolved) addStat("対応不明", unresolved + "件");
    if (p.omitted + p.snoozed) addStat("保留", p.omitted + p.snoozed + "件");
    if (p.warnings.length)
      $("stats").append(
        pill("優先・期限に注意 " + p.warnings.length + "件", "attend"),
      );
    if (p.deferredRisk)
      $("stats").append(
        pill("保留中に期限超過の可能性 " + p.deferredRisk + "件", "attend"),
      );
    if (p.bounded) $("stats").append(pill("一部の組み合わせを比較", "attend"));
    $("correction").textContent =
      Object.entries(p.calibration)
        .map(
          ([k, v]) =>
            kind[k] +
            " " +
            v.n +
            "件" +
            (v.n >= 5 && settings.correct ? " ×" + v.factor.toFixed(2) : ""),
        )
        .join("　") + "。同じ種類を5件記録すると補正に使います。";
    $("writeTime").disabled = !log.samples.length;
  }
  function source(c) {
    const m = metadata.get(c.id);
    return m ? m.bot + " " + m.ref : c.source || c.scope + " / " + c.topic;
  }
  function why(c, e) {
    const reasons = [];
    if (e.tier === 0) reasons.push("緊急指定");
    if (e.tier === 1) reasons.push("次の確認までに期限を超える可能性");
    if (e.tier === 2) reasons.push("24時間以上経過");
    if (e.recent) reasons.push("前の回答に続く確認");
    if (c.due !== undefined)
      reasons.push("期限 " + when(c.due, file.offsetMinutes));
    return reasons;
  }
  function listRows(r, cards) {
    const p = r.schedule;
    const list = $("list");
    const old = list.scrollTop;
    list.replaceChildren();
    function section(title, rows, now) {
      const group = node("section");
      group.append(node("h2", title + "　" + rows.length + "件"));
      for (const [i, e] of rows.entries()) {
        const c = cards.get(e.id);
        const isSelected = selected === e.id;
        const b = button(
          "",
          () => {
            selected = e.id;
            for (const row of list.querySelectorAll(".listBtn"))
              row.setAttribute("aria-current", String(row === b));
            show(r, cards);
            if (matchMedia("(max-width: 760px)").matches) {
              $("focus").scrollIntoView({ block: "start" });
              $("detailTitle")?.focus({ preventScroll: true });
            }
          },
          "listBtn",
        );
        b.setAttribute("aria-current", String(isSelected));
        const body = node("span", "", "rowBody");
        const flags = [source(c), kind[c.kind]];
        if (e.late) flags.push("期限超過の見込み");
        else if (c.due !== undefined)
          flags.push("期限 " + when(c.due, file.offsetMinutes));
        else if (e.tier === 2) flags.push("24時間超");
        if (metadata.get(c.id)?.type === "incomplete") flags.push("詳細未取得");
        body.append(
          node("span", c.title, "rowTitle"),
          node(
            "span",
            flags.join(" · "),
            "subtitle" + (p.warnings.includes(e.id) ? " late" : ""),
          ),
        );
        b.append(
          node("span", now ? String(i + 1) : "–", "index"),
          body,
          node("span", time(e.cost), "dur num"),
        );
        group.append(b);
      }
      if (!rows.length)
        group.append(
          node(
            "p",
            p.left.length
              ? "この時間に収まる質問はありません。"
              : sourceOK
                ? "新しい確認が届くと、ここに並びます。"
                : "取得した範囲には質問がありません。",
            "hint",
          ),
        );
      list.append(group);
    }
    section("今回の候補", p.order, true);
    if (p.left.length) {
      section("残り", p.left, false);
      const howLong = Math.ceil(p.minimum / 60);
      list.append(
        node(
          "p",
          "全件の目安は最短で" +
            time(p.minimum) +
            "。話題が変わるときの時間を含みます。",
          "hint",
        ),
      );
      if (howLong > 0 && howLong <= 1440 && howLong * 60 > p.budget)
        list.append(
          button(howLong + "分で組み直す", () => budget(howLong * 60), "plain"),
        );
    }
    if (p.left.length || p.order.length) {
      const method = node("details", "", "more");
      method.append(node("summary", "この順番にした理由"));
      const describe = {
        steady:
          "通常は再開条件のそろうAIの数を優先します。混み合うと、長く待っている確認にも順番を回します。",
        joint: "再開条件がそろうAIの数を優先します。",
        fifo: "先に届いた質問から候補にします。",
        density: "時間あたりの再開数を優先します。",
      };
      method.append(
        node(
          "p",
          "緊急指定、次の確認までに期限を超えそうな質問、24時間以上の待ちを先に見ます。" +
            describe[p.policy] +
            " 複数の回答が必要なAIは、すべてそろったときだけ数えます。",
          "body",
        ),
      );
      if (!p.known)
        method.append(
          node(
            "p",
            "待ちの根拠がないときは、入る件数や待ち時間で並べます。",
            "body",
          ),
        );
      if (r.ignored.length)
        method.append(
          node(
            "p",
            "古い情報や対応が曖昧なもの、設定で除いた推定は順番に反映していません。",
            "body",
          ),
        );
      if (p.backlog) method.append(node("p", "今は混雑時の順番です。", "body"));
      list.append(method);
    }
    list.scrollTop = old;
  }
  function show(r, cards) {
    const root = $("focus");
    const p = r.schedule;
    const old = [...root.querySelectorAll("details[open]")].map((d) => d.id);
    const same = root.dataset.selection === selected;
    root.replaceChildren();
    root.dataset.selection = selected;
    const c = cards.get(selected);
    if (!c) {
      const empty = node("div", "", "empty");
      empty.append(
        node(
          "h2",
          failed || stale
            ? "再取得が必要です"
            : !sourceOK
              ? "未取得の端末があります"
              : p.unconfirmed
                ? "対応を特定できない作業があります"
                : "ここまで確認できました",
        ),
      );
      empty.append(
        node(
          "p",
          failed || !sourceOK || stale
            ? "端末の取得状況を確認してから、もう一度更新してください。"
            : p.unconfirmed
              ? "どの確認を待っているか不明な作業は、並べ替えの対象から外しています。"
              : live
                ? "一覧を開いている間は、約1分ごとに更新します。"
                : "このデータに今答えられる確認はありません。",
        ),
      );
      root.append(empty);
      return;
    }
    const m = metadata.get(c.id);
    const pos = p.order.findIndex((x) => x.id === selected);
    const e = pos < 0 ? p.left.find((x) => x.id === selected) : p.order[pos];
    const info = r.estimates.find((x) => x.id === selected);
    const original = current.original.get(selected);
    const raw = file.snapshot.cards.find((x) => x.id === selected);
    const key = detailId(c);
    const head = node("div", "", "spread");
    const flags = node("div", "", "flags");
    flags.append(
      pill(
        pos < 0 ? "残り" : "今回の " + (pos + 1) + " 件目",
        pos < 0 ? "" : "green",
      ),
      pill(kind[c.kind], c.kind === "approval" ? "attend" : ""),
    );
    const images = file.media?.find((i) => i.id === selected)?.images ?? 0;
    if (images) flags.append(pill("画像 " + images + "点"));
    if (e.late) flags.append(pill("期限超過の見込み", "attend"));
    if (m?.type === "incomplete") flags.append(pill("詳細未取得", "attend"));
    head.append(flags, node("span", "約" + time(e.cost), "numest"));
    const title = node("h2", c.title);
    title.id = "detailTitle";
    title.tabIndex = -1;
    root.append(
      head,
      title,
      node(
        "p",
        source(c) + "　" + when(c.issued, file.offsetMinutes) + " 受付",
        "tiny",
      ),
    );
    const parts = why(c, e);
    if (pos >= 0) {
      if (e.setup) parts.push("切り替え" + time(e.setup));
      if (e.gain) parts.push("ここで" + e.gain + "体の再開条件がそろう見込み");
      parts.push("開始から" + time(e.finish) + "で完了見込み");
    } else {
      const a = p.order.at(-1);
      const preceding = a && cards.get(a.id);
      const need =
        p.seconds +
        e.cost +
        (a && tag(preceding) !== tag(c) ? settings.change : 0);
      parts.push(
        need > p.budget
          ? "今の順に追加すると、あと" + time(need - p.budget) + "必要"
          : "今の組み合わせでは次回に回しています",
      );
    }
    root.append(node("p", parts.join(" ・ "), "how"));
    if (info.deadline.method === "label")
      root.append(
        node("p", "文面の期限を使用。元の質問で確認してください。", "note"),
      );
    if (info.deadline.method === "ambiguous")
      root.append(
        node("p", "期限の記載が曖昧なので、順番に反映していません。", "note"),
      );
    if (c.previous?.text && e.recent)
      root.append(node("p", "直前の回答　" + c.previous.text, "hint"));
    for (const q of c.prompts ?? []) {
      const wrap = node("div", "", "promptBox");
      wrap.append(node("p", q.text, "prompt"));
      if (q.options.length) {
        const opts = node("ol", "", "choices");
        for (const opt of q.options) opts.append(node("li", opt));
        wrap.append(opts);
      }
      root.append(wrap);
    }
    if (!c.prompts?.length)
      root.append(
        node(
          "p",
          c.detail || "質問の本文は元の画面で確認してください。",
          "detailsText",
        ),
      );
    if (images)
      root.append(node("p", "添付画像は元の画面で確認してください。", "note"));
    if (m?.type === "session")
      root.append(
        node(
          "p",
          "入力待ちの作業です。直前の発言には質問以外の内容も含まれます。",
          "tiny",
        ),
      );
    const actions = node("div", "", "timing spread");
    if (live && m?.canOpen) {
      const open = button(
        "元の会話を開く ↗",
        () => {
          if (opening || busy || failed || stale) return;
          opening = true;
          status();
          send({ op: "open", id: c.id, revision: c.revision });
        },
        "primary origin",
      );
      open.disabled = opening || busy || failed || stale;
      actions.append(open);
    } else if (live)
      actions.append(node("p", "元の端末で " + source(c) + " を確認", "sub"));
    else if (pos < 0 && e.cost > settings.budget)
      actions.append(button(time(e.cost) + "で試す", () => budget(e.cost)));
    const measure = button("時間を計る", () =>
      begin(raw, original.effort.seconds),
    );
    measure.disabled = !!measurement;
    measure.id = "measure";
    actions.append(measure);
    root.append(actions);
    function more(id, label) {
      const d = node("details", "", "more");
      d.id = id;
      d.open = same && old.includes(id);
      d.append(node("summary", label));
      root.append(d);
      return d;
    }
    if ((c.detail && c.prompts) || (c.previous?.text && !e.recent)) {
      const contextual = more(
        "context",
        c.previous?.text && !e.recent
          ? c.detail
            ? "補足と前回の回答"
            : "前回の回答"
          : "補足",
      );
      if (c.detail) contextual.append(node("p", c.detail, "detailsText"));
      if (c.previous?.text)
        contextual.append(
          node("p", when(c.previous.at, file.offsetMinutes) + "の回答", "tiny"),
          node("p", c.previous.text, "detailsText"),
        );
    }
    const adjust = more("adjust", "見積もりの根拠・変更");
    const how = original.effort;
    const pieces = [
      "基本" + time(how.base),
      how.reading ? "読む時間" + time(how.reading) : "",
      how.extraQuestions ? "追加の質問" + time(how.extraQuestions) : "",
      how.extraOptions ? "選択肢" + time(how.extraOptions) : "",
      how.inspection ? "画像" + time(how.inspection) : "",
    ].filter(Boolean);
    adjust.append(
      node(
        "p",
        how.method === "given"
          ? "指定された時間 " + time(how.seconds)
          : pieces.join(" ＋ ") +
              "。" +
              (how.capped ? "上限30分。" : "") +
              "回答を待っていた時間は含めていません。",
        "body",
      ),
    );
    const factor = settings.correct ? p.calibration[c.kind].factor : 1;
    if (factor !== 1)
      adjust.append(
        node(
          "p",
          "同じ種類の計測から、入力した秒数に " +
            factor.toFixed(2) +
            " 倍の補正をかけています。",
          "body",
        ),
      );
    const field = node("div", "", "fieldrow");
    const label = node("label", "補正前の目安", "inlineField");
    const input = node("input");
    input.type = "number";
    input.id = "nominal";
    input.min = 1;
    input.max = 86400;
    input.value = String(c.seconds);
    label.append(input, document.createTextNode("秒"));
    const apply = () => {
      if (
        !Number.isInteger(input.valueAsNumber) ||
        !input.checkValidity() ||
        !input.value
      ) {
        input.setCustomValidity("1〜86400秒の整数で入力してください。");
        input.reportValidity();
        return;
      }
      tweaks.set(key, input.valueAsNumber);
      draw();
    };
    input.oninput = () => input.setCustomValidity("");
    input.onkeydown = (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        apply();
      }
    };
    field.append(label, button("再計算", apply));
    if (tweaks.has(key))
      field.append(
        button(
          "元に戻す",
          () => {
            tweaks.delete(key);
            draw();
          },
          "plain",
        ),
      );
    adjust.append(
      field,
      node(
        "p",
        "調整はこの画面だけに反映します。" +
          (live ? "質問が更新されると元の見積もりに戻ります。" : ""),
        "tiny",
      ),
    );
    const jobs = r.queue.jobs.filter((j) => j.needs.includes(c.id));
    const dep = more(
      "depends",
      jobs.length ? "この回答を待つ作業　" + jobs.length + "件" : "待ちの根拠",
    );
    if (!jobs.length)
      dep.append(
        node("p", "この回答が必要な作業を特定できていません。", "body"),
      );
    const selectedIds = new Set(p.order.map((x) => x.id));
    for (const [i, j] of jobs.entries()) {
      const evidence = r.evidence.find((x) => x.id === j.id);
      const desc = evidence
        ? "推定 · " + via[evidence.via]
        : "明示された依存関係";
      const title = (live ? "作業 " + (i + 1) : j.id) + "　" + desc;
      const others = j.needs.filter((id) => id !== selected);
      const moreNeeded = others.map(
        (id) => cards.get(id)?.title ?? "保留中の質問",
      );
      dep.append(
        node("p", title, "reason"),
        node(
          "p",
          (moreNeeded.length
            ? "ほかに「" + moreNeeded.join("」「") + "」が必要。"
            : "必要なのはこの回答のみ。") +
            (j.needs.every((id) => selectedIds.has(id))
              ? "今回の候補でそろいます。"
              : "今回だけではそろいません。"),
          "hint",
        ),
      );
    }
    if (m?.related)
      dep.append(
        node(
          "p",
          "関連する作業が" +
            m.related +
            "件実行中です。入力待ちの数から外しました。",
          "hint",
        ),
      );
    if (jobs.length)
      dep.append(
        node(
          "p",
          "必要な判断がそろっても、回答内容によっては作業が進まないことがあります。",
          "tiny",
        ),
      );
    const back = button(
      "↑ 一覧に戻る",
      () => {
        const row = $("list").querySelector("[aria-current=true]");
        row?.focus({ preventScroll: true });
        $("list").scrollIntoView({ block: "start" });
      },
      "plain",
    );
    back.id = "back";
    root.append(back);
  }
  function draw() {
    status();
    if (!file) return;
    const original = prepareInbox(file.snapshot, { ...file, inferred });
    const adjusted = {
      ...file.snapshot,
      cards: file.snapshot.cards.map((c) =>
        tweaks.has(detailId(c))
          ? { ...c, seconds: tweaks.get(detailId(c)) }
          : c,
      ),
    };
    const r = triage(adjusted, { ...file, inferred }, settings, log);
    const p = r.schedule;
    const cards = new Map(r.queue.cards.map((c) => [c.id, c]));
    const eligible = [...p.order, ...p.left];
    if (!eligible.some((x) => x.id === selected))
      selected = eligible[0]?.id ?? "";
    current = {
      r,
      cards,
      original: new Map(original.estimates.map((x) => [x.id, x])),
    };
    $("dashboard").hidden = false;
    updateInputs();
    summary(r);
    listRows(r, cards);
    show(r, cards);
  }
  function install(data, replace = true) {
    const nextFile = inboxFile(data.file);
    const nextLog = validateLog(data.log ?? log);
    triage(nextFile.snapshot, { ...nextFile, inferred }, settings, nextLog);
    if (replace) {
      selected = "";
      tweaks.clear();
    } else {
      const active = new Set(nextFile.snapshot.cards.map(detailId));
      for (const k of tweaks.keys()) if (!active.has(k)) tweaks.delete(k);
    }
    file = nextFile;
    log = nextLog;
    reports = data.reports ?? [];
    metadata = new Map((data.meta ?? []).map((x) => [x.id, x]));
    loadedAt = Date.now();
    failed = false;
    stale = false;
    sourceOK = affected().length === 0;
    draw();
  }
  // Measure foreground work only. Navigating away, suspension or hiding pauses the timer.
  const activeNow = () => performance.now() / 1000;
  let tickAt = 0;
  function begin(card, nominal) {
    if (measurement) return;
    const timer = clock();
    tickAt = activeNow();
    timer.start(tickAt);
    measurement = { kind: card.kind, nominal, timer, title: card.title };
    $("actual").value = "";
    $("clockbox").hidden = false;
    $("measure").disabled = true;
    $("sampleName").textContent =
      kind[card.kind] + "　" + card.title.slice(0, 32);
    tick();
  }
  function pause() {
    if (!measurement) return;
    const t = activeNow();
    if (measurement.timer.running)
      measurement.timer.pause(t - tickAt > 3 ? tickAt : t);
    tick();
  }
  function tick() {
    if (!measurement) return;
    const t = activeNow(),
      { timer } = measurement;
    if (timer.running && t - tickAt > 3) timer.pause(tickAt);
    tickAt = t;
    const elapsed = Math.floor(timer.elapsed(t));
    if (elapsed >= 7200 && timer.running) timer.pause(t);
    $("timer").textContent = time(Math.min(7200, elapsed));
    $("measurement").textContent =
      (timer.running ? "この画面を離れると一時停止。" : "一時停止中。") +
      (live
        ? "記録するのは種類、見積秒数、実測秒数とランダムな番号だけです。"
        : "記録はこの画面を閉じると消えます。");
    $("pause").textContent = timer.running ? "一時停止" : "再開";
    const adjusted = $("actual").value !== "";
    $("actualRow").hidden = timer.running;
    $("actual").placeholder = String(Math.min(7200, elapsed));
    $("actual").disabled = saving;
    $("pause").disabled = saving || elapsed >= 7200 || adjusted;
    $("keep").disabled =
      saving || (adjusted ? !$("actual").validity.valid : elapsed < 1);
    $("discard").disabled = saving;
  }
  function clearSample() {
    measurement = null;
    saving = false;
    $("clockbox").hidden = true;
    if ($("measure")) $("measure").disabled = false;
  }
  $("pause").onclick = () => {
    if (!measurement) return;
    if (measurement.timer.running) pause();
    else {
      tickAt = activeNow();
      measurement.timer.start(tickAt);
      tick();
    }
  };
  $("actual").oninput = tick;
  $("discard").onclick = () => {
    if (!saving) clearSample();
  };
  $("keep").onclick = () => {
    if (!measurement || saving) return;
    pause();
    const { kind, nominal, timer } = measurement;
    const active =
      $("actual").value === ""
        ? Math.min(7200, Math.floor(timer.elapsed(activeNow())))
        : $("actual").valueAsNumber;
    if (!Number.isInteger(active) || active < 1 || active > 7200) return;
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("");
    const sample = { nonce, kind, nominal, active };
    if (live) {
      saving = true;
      tick();
      send({ op: "record", sample });
      return;
    }
    log = validateLog({
      version: 1,
      samples: [...log.samples.slice(-1999), sample],
    });
    clearSample();
    message("この画面に" + time(active) + "の記録を追加しました。");
    draw();
  };
  setInterval(tick, 300);
  window.addEventListener("blur", pause);
  if (!live) {
    async function importFile(input, timings) {
      if (!input.files.length) return;
      try {
        if (measurement) {
          message("計測を記録するか破棄してから読み込んでください。", true);
          return;
        }
        const f = input.files[0];
        if (f.size > 2 * 1024 * 1024) throw Error("size");
        const obj = JSON.parse(await f.text());
        if (timings) {
          log = validateLog(obj);
          draw();
        } else install({ file: obj, log: { version: 1, samples: [] } });
        message(
          timings
            ? "計測記録を読み込みました。"
            : "一覧を読み込みました。前の一覧の計測は引き継ぎません。",
        );
      } catch {
        message(
          "読み込めませんでした。JSONの形式と容量（2 MiBまで）を確認してください。",
          true,
        );
      } finally {
        input.value = "";
      }
    }
    $("file").onchange = () => importFile($("file"), false);
    $("readTime").onchange = () => importFile($("readTime"), true);
    $("writeTime").onclick = () => {
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(log, null, 2)], { type: "application/json" }),
      );
      const link = node("a");
      link.download = "timings.json";
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    $("storage").textContent =
      "計測記録は一覧の読み込みや画面を閉じる前に保存してください。書き出した記録には質問や回答の本文は入りません。";
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) pause();
    });
    install(initial);
    return;
  }
  // The native transport accepts only refresh, open-by-current-revision, and a timing record.
  function send(obj) {
    try {
      transport.postMessage(obj);
    } catch {
      receive({ op: "failure", action: obj.op });
    }
  }
  function refresh(force = false) {
    // One initial request can arrive before a newly opened window is visible.
    if (
      busy ||
      opening ||
      saving ||
      (serial > 0 && (!foreground || document.hidden))
    )
      return;
    if (!force && Date.now() - lastRequest < 60000) return;
    busy = true;
    lastRequest = Date.now();
    pendingFocus = false;
    const request = ++serial;
    status();
    send({ op: "refresh", request });
    setTimeout(() => {
      if (busy && request === serial)
        receive({ op: "failure", action: "refresh", request });
    }, 39000);
  }
  // A host can ask for a particular revision without authorizing any action.
  // A newer revision, or a different item with the same title, cannot stand in.
  let locate = null;
  function locateChoice(target) {
    const row = current?.cards.get(target.id);
    const eligible =
      current &&
      [...current.r.schedule.order, ...current.r.schedule.left].some(
        (entry) => entry.id === target.id,
      );
    if (
      !row ||
      !eligible ||
      !Number.isSafeInteger(target.revision) ||
      row.revision !== target.revision
    ) {
      message(
        "選んだ質問は更新されたか、一覧から外れました。最新の一覧を表示しています。",
        true,
      );
      return;
    }
    selected = target.id;
    draw();
    const button = $("list").querySelector("[aria-current=true]");
    button?.scrollIntoView({ block: "nearest" });
    if (matchMedia("(max-width: 760px)").matches)
      $("focus").scrollIntoView({ block: "start" });
  }
  function receive(msg) {
    try {
      if (msg.op === "locate") {
        if (busy || !current || stale || failed) {
          locate = { id: msg.id, revision: msg.revision };
          if (!busy) refresh(true);
        } else locateChoice(msg);
        return;
      }
      if (msg.op === "visibility") {
        if (foreground === msg.active) return;
        foreground = msg.active;
        if (!foreground) {
          pause();
          return;
        }
        pendingFocus = !busy;
        if (!busy && Date.now() - lastRequest > 1800) refresh(true);
        return;
      }
      if (msg.op === "opened" || msg.action === "open") {
        opening = false;
        const ok = msg.op === "opened";
        message(
          ok
            ? "元の会話を開きました。回答はそちらで入力してください。"
            : "元の会話を開けませんでした。項目の状態を再確認します。",
          !ok,
        );
        status();
        if (!ok) refresh(true);
        return;
      }
      if (msg.op === "recorded" || msg.action === "record") {
        saving = false;
        if (msg.op === "recorded") {
          log = validateLog(msg.log);
          clearSample();
          message("この端末に時間を記録しました。");
          draw();
        } else {
          message("記録を保存できませんでした。計測は残っています。", true);
          tick();
        }
        return;
      }
      if (!busy || (msg.request !== undefined && msg.request !== serial))
        return;
      busy = false;
      if (msg.op !== "data") throw Error();
      const draft = $("nominal");
      const card = current?.cards.get(selected);
      const memo =
        draft && card && document.activeElement === draft
          ? { id: detailId(card), value: draft.value }
          : null;
      const controls = ["duration", "switch", "later"];
      const editing = controls.includes(document.activeElement?.id)
        ? document.activeElement
        : null;
      const value = editing?.value;
      if (saving) msg.log = log;
      install(msg, false);
      const target = locate ?? msg.selection;
      locate = null;
      if (target) locateChoice(target);
      if (editing) editing.value = value;
      if (
        memo &&
        current.cards.has(selected) &&
        memo.id === detailId(current.cards.get(selected)) &&
        $("nominal")
      ) {
        $("nominal").value = memo.value;
        $("nominal").focus({ preventScroll: true });
      }
      if (msg.logProblem)
        message(
          "計測記録を取得できませんでした。基準の見積もりを使っています。",
          true,
        );
    } catch {
      busy = false;
      locate = null;
      failed = true;
      status();
    }
  }
  $("refresh").hidden = false;
  $("upload").hidden = true;
  $("files").hidden = true;
  $("storage").textContent = "記録はこの端末に保存。元の項目は変更しません。";
  $("readOnly").textContent =
    "表示中は約1分ごとに更新。回答と承認は元の画面で。";
  $("refresh").onclick = () => {
    message();
    refresh(true);
  };
  window.acceptDesk = receive;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      pause();
      return;
    }
    if (foreground) refresh(Date.now() - lastRequest > 1800);
  });
  setInterval(() => {
    if (!foreground || document.hidden) return;
    if (loadedAt && !stale && Date.now() - loadedAt > ageLimit) {
      stale = true;
      status();
    }
    refresh(pendingFocus && Date.now() - lastRequest > 1800);
  }, 1000);
  refresh(true);
})();
