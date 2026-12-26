"""Test the self-contained synthetic example in a fresh temporary profile.

usage: python -B test/browser.py demo.html [chromium|webkit]
Playwright is used for validation only, never required by the desk.
"""

import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


def check_app(page, uri, temp):
    events = []
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: events.append(r.url))
    page.on(
        "console", lambda m: errors.append(m.text[:200]) if m.type == "error" else None
    )
    page.set_default_timeout(3000)

    def btn(t):
        return page.get_by_role("button", name=t, exact=True)

    def text():
        return page.locator("main").inner_text()

    def select(t, x):
        page.get_by_role("combobox", name=t, exact=True).select_option(str(x))

    def fld(t):
        return page.get_by_label(t, exact=True)

    def no_clip():
        clipped = page.evaluate(
            """()=>[...document.querySelectorAll('html,body,button,li,h1,h2,h3,section,span,td,p,table,div,details')].filter(x=>x.offsetWidth>0&&x.scrollWidth>x.clientWidth+2&&getComputedStyle(x).display!=='inline').map(x=>x.tagName+' '+x.className+(x.innerText||'').slice(0,20))"""
        )
        assert not clipped, clipped[:6]
        assert not errors, errors

    def summary(q):
        page.locator("summary", has_text=q).first.click()

    def record(path, file):
        with page.expect_download(timeout=4000) as save:
            btn(path).click()
        save.value.save_as(temp / file)
        return json.loads((temp / file).read_text())

    def load(name, file):
        fld(name).set_input_files(temp / file)

    def wait_message(msg):
        page.locator("#status", has_text=msg).wait_for(timeout=2200)

    def home():
        page.goto(uri, wait_until="load")
        assert "4 / 6体" in text()
        btn("自分の一覧に戻る").click()

    home()
    assert "0件" in text()
    btn("確認を追加").click()
    fld("見出し").fill("手元の確認")
    fld("基準時刻から期限まで（分）").fill("5")
    btn("反映").click()
    assert "未登録" in text() and "期限まで5分" in text()
    btn("AIの条件を登録").click()
    fld("AI名").fill("編集担当")
    fld("手元の確認").check()
    btn("登録").click()
    assert "1 / 1体" in text()
    summary("一覧を保存")
    snapshot = record("リストのJSONを保存", "q.json")
    assert len(snapshot["jobs"]) == 1
    assert snapshot["now"] >= page.evaluate("Math.floor(Date.now()/1000)") - 30
    btn("手元の確認の時間を計る").click()
    # Advance only the monotonic browser test clock, never write a user measurement.
    page.evaluate(
        """()=>{const ref=performance.now.bind(performance);performance.now=()=>ref()+1800}"""
    )
    btn("一時停止").click()
    btn("再開").click()
    page.evaluate(
        """()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));delete document.hidden}"""
    )
    assert "画面を離れたので停止中" in text()
    btn("終了して記録").click()
    log = record("記録を書き出す", "timings.json")
    assert len(log["samples"]) == 1 and set(log["samples"][0]) == {
        "nonce",
        "kind",
        "active",
        "nominal",
    }
    assert "確認" not in json.dumps(log, ensure_ascii=False)
    btn("操作例に切り替え").click()
    btn("時間を計る").click()
    btn("架空の記録5件を試す").click()
    assert "1.33倍" in text()
    btn("余裕を取る").click()
    assert "1.50倍" in text()
    btn("自分の記録に戻る").click()
    btn("時間を計る").click()
    assert "計測 1 件" in text()
    load("記録を読み込む", "timings.json")
    wait_message("0件の計測")
    btn("確認リスト").click()
    btn("手元の確認を一覧から外す").click()
    btn("外す").click()
    assert "0件" in text()
    home()
    load("リストを読む", "q.json")
    wait_message("確認リストを読み込んだ")
    assert "手元の確認" in text()
    home()
    btn("操作例を試す").click()
    summary("今回の枠に入らない")
    btn("冒頭の音を確認するを優先した場合を比べる").click()
    assert "4体 → 3体" in text() and "枠から外れる確認" in text()
    btn("比較を閉じる").click()
    assert "4 / 6体" in text() and "枠から外れる確認" not in text()
    summary("今日の残り時間から")
    assert "今回は最大28分" in text()
    fld("今日あと何分").fill("20")
    assert "あと8分必要" in text()
    fld("今日あと何分").fill("30")
    assert "今回は最大2分" in text()
    btn("この時間で比べる").click()
    assert "0 / 6体" in text()
    home()
    load("リストを読む", "q.json")
    wait_message("確認リストを読み込んだ")
    payload = '</script><img onerror="globalThis.BROKEN=1"> TEST'
    (temp / "attack.json").write_text(
        json.dumps(
            dict(
                snapshot, label="bad", cards=[dict(snapshot["cards"][0], title=payload)]
            )
        )
    )
    load("リストを読む", "attack.json")
    btn("読み込む").click()
    assert (
        "TEST" in text()
        and not page.locator("img").count()
        and not page.evaluate("!!globalThis.BROKEN")
    )
    (temp / "bad.json").write_text('{"version":1}')
    load("リストを読む", "bad.json")
    wait_message("形式、上限")
    assert "TEST" in text()
    home()
    now = snapshot["now"]
    linked = {
        "version": 1,
        "now": now,
        "label": "複数の確認",
        "cards": [
            {
                "id": str(i),
                "scope": "sample",
                "kind": "choice",
                "title": f"映像{i}",
                "issued": now - 100 + i,
                "topic": "動画",
                "seconds": 60,
            }
            for i in range(14)
        ],
        "jobs": [
            {"id": "作業" + str(i), "scope": "sample", "needs": [str(i), str(i + 1)]}
            for i in range(13)
        ],
    }
    (temp / "linked.json").write_text(json.dumps(linked))
    load("リストを読む", "linked.json")
    wait_message("確認リストを読み込んだ")
    assert "候補を絞った近似" in text()
    btn("別の組み合わせも調べる").click()
    assert "4 / 13体" in text() and "候補を絞った近似" not in text()
    btn("最初の計算に戻す").click()
    assert "候補を絞った近似" in text()
    no_clip()
    home()
    view_count = 0
    for width, theme in [
        (320, "light"),
        (375, "dark"),
        (580, "light"),
        (880, "dark"),
        (1280, "light"),
    ]:
        page.set_viewport_size({"width": width, "height": 805})
        page.emulate_media(color_scheme=theme)
        home()
        no_clip()
        btn("操作例を試す").click()
        assert "4 / 6体" in text()
        summary("どの作業")
        no_clip()
        assert "すべて今回の候補" in text()
        select("今使える時間", 120)
        assert "0 / 6体" in text()
        select("今使える時間", 420)
        assert "6 / 6体" in text()
        for p in ["joint", "fifo", "density", "steady"]:
            select("並べ方", p)
            no_clip()
            view_count += 1
        summary("時間の仮定")
        select("話題の切り替え", 0)
        btn("自分の一覧に戻る").click()
        btn("時間を計る").click()
        no_clip()
        btn("検証結果").click()
        btn("再開できる数").click()
        summary("探索の限界")
        assert "再計算後199例" in text()
        no_clip()
        for a in ("single", "shared", "linked"):
            select("必要な確認", a)
            for n in (10, 30, 50, 100):
                select("待っているAI", n)
                for gap in (10800, 54000):
                    select("次の機会まで", gap)
                    no_clip()
                    view_count += 1
        btn("24時間の待ち").click()
        for count in (20, 28, 32, 36, 48):
            btn(f"{count}件 / 日").click()
            if count >= 32:
                for budget in (14, 16, 18, 20, 22, 24):
                    btn(f"{budget}分").click()
                    no_clip()
                    view_count += 1
                    assert f"{budget * 4}分" in text()
            else:
                no_clip()
                view_count += 1
        btn("短い期限").click()
        assert "5,507 / 5,519" in text()
        no_clip()
        btn("時間の配分").click()
        for style in ("uniform", "cluster", "evening"):
            select("質問が届く時間帯", style)
            for n in (20, 32, 36, 48):
                select("1日の質問数", n)
                for h in ("original", "day", "wide", "three"):
                    select("確認を始める時刻", h)
                    assert ("各18分40秒" if h == "three" else "各14分") in text()
                    assert "NaN" not in text()
                    no_clip()
                    view_count += 1
    assert not errors, errors
    assert not [e for e in events if not (e == uri or e.startswith("blob:"))]
    print(
        f"Passed {view_count} scenario states, plus adding, removal, dependency, timing, record round trip, refusal of invalid inputs, no outbound requests."
    )


if __name__ == "__main__":
    with TemporaryDirectory() as temp, sync_playwright() as pw:
        b = getattr(pw, sys.argv[2] if len(sys.argv) > 2 else "chromium").launch()
        try:
            check_app(b.new_page(), Path(sys.argv[1]).resolve().as_uri(), Path(temp))
        finally:
            b.close()
