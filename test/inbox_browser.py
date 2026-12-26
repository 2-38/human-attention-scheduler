"""Run python -B test/inbox_browser.py [chromium|webkit] with Playwright installed."""

import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
URL = (ROOT / "inbox.html").as_uri()


def checks(page, tmp):
    requests = []
    errors = []
    page.set_default_timeout(4500)
    page.on("request", lambda r: requests.append(r.url))
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on(
        "console", lambda m: errors.append(m.text[:240]) if m.type == "error" else None
    )
    page.goto(URL)
    loc = page.locator

    def txt(selector):
        return loc(selector).inner_text()

    def wide():
        page.evaluate(
            "() => document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))"
        )
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (
            page.viewport_size
        )
        assert not errors, errors

    def change(selector, value):
        loc(selector).fill(str(value))
        loc(selector).press("Tab")

    def fixture(obj, control="#file"):
        path = tmp / "fixture.json"
        path.write_text(json.dumps(obj), encoding="utf-8")
        loc(control).set_input_files(str(path))
        page.wait_for_function(
            "() => !document.querySelector('#file').value && !document.querySelector('#readTime').value"
        )

    assert "4分40秒" in txt("#stats") and "推定 2体" in txt("#stats")
    assert loc(".listBtn").count() == 5 and "5分で4件" in txt("#headline")
    assert loc("#devices").is_hidden() and loc("#refresh").is_hidden()
    for width in [1280, 996, 768, 600, 390, 320]:
        page.set_viewport_size({"width": width, "height": 740})
        wide()
        loc(".listBtn").nth(2).click()
        assert "申込ボタン" in txt("#focus")
        if width < 760:
            loc("#back").click()
        wide()
        loc('[data-min="2"]').click()
        assert "2分" in txt("#headline")
        change("#duration", 7)
        assert "全5件" in txt("#headline")
        wide()
        loc('[data-min="5"]').click()
    page.set_viewport_size({"width": 1060, "height": 800})
    loc("#depends summary").click()
    assert "推定" in txt("#depends")
    loc("#adjust summary").click()
    loc("#nominal").fill("280")
    loc("#nominal").press("Enter")
    assert "残り4件" in txt("#headline"), txt("#headline")
    page.get_by_role("button", name="元に戻す").click()
    assert "5分で4件" in txt("#headline")
    loc("#prefs summary").click()
    loc("#infer").uncheck()
    assert "推定 2体" not in txt("#stats")
    loc("#infer").check()
    change("#switch", 0)
    # The released 30 seconds go to the older and longer request.
    assert "4分40秒" in txt("#stats") and "操作手順" in txt("#list section:first-child")
    assert "夜間表示" in txt("#list section:nth-child(2)")
    loc("#reset").click()
    change("#duration", 0)
    assert "5分で4件" in txt("#headline")
    loc("#measure").click()
    page.wait_for_function("() => !document.getElementById('keep').disabled")
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    assert "再開" in txt("#pause")
    loc("#actual").fill("7300")
    assert loc("#keep").is_disabled()
    loc("#actual").fill("34")
    loc("#keep").click()
    assert "承認 1件" in txt("#correction")
    with page.expect_download() as info:
        loc("#writeTime").click()
    dest = tmp / "record.json"
    info.value.save_as(dest)
    log = json.loads(dest.read_text())
    assert set(log["samples"][0]) == {"nonce", "kind", "active", "nominal"}
    assert log["samples"][0]["active"] == 34
    assert "試作版" not in dest.read_text()
    log["samples"] = [
        {"kind": "approval", "active": 180, "nominal": 90, "nonce": f"{i:032x}"}
        for i in range(5)
    ]
    fixture(log, "#readTime")
    assert "×2.00" in txt("#correction")
    assert "3分" in txt("#focus")
    item = json.loads((ROOT / "examples/inbox.json").read_text())
    attack = "</script><img src='https://example.invalid' onerror='document.body.hidden=true'>"
    item["snapshot"]["cards"][0]["title"] = attack
    fixture(item)
    assert "承認 0件" in txt("#correction")
    assert attack in txt("#detailTitle")
    assert not loc("img,iframe").count()
    for width in (390, 320):
        page.set_viewport_size({"width": width, "height": 720})
        page.emulate_media(color_scheme="dark")
        wide()
    fixture(dict(item, op="open"))
    assert "読み込めませんでした" in txt("#message")
    assert attack in txt("#detailTitle")
    fixture({"version": 1, "label": "empty", "now": 1000, "cards": [], "jobs": []})
    assert "いま確認待ちはありません" in txt("#headline")
    assert not loc(".listBtn").count()
    assert not errors, errors
    assert not [
        url for url in requests if url != URL and not url.startswith("blob:")
    ], requests
    print(
        "Inbox OK. Budgets, bounds, inference switch, edits, calibration, hostile text, screen widths, no HTTP."
    )


if __name__ == "__main__":
    with TemporaryDirectory() as path, sync_playwright() as engine:
        browser = getattr(
            engine, sys.argv[1] if len(sys.argv) > 1 else "chromium"
        ).launch()
        try:
            checks(browser.new_page(locale="ja-JP"), Path(path))
        finally:
            browser.close()
