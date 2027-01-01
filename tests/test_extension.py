"""Расширение в настоящем Chromium. Вместо TikTok отвечает подставная страница, в сеть тест не ходит."""

import csv
import io
import json
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import expect, sync_playwright

EXTENSION = Path(__file__).parents[1] / "extension"
PAGES = 6
SITE = "https://repostless.example.workers.dev/host"
SITE_PAGE = """<!doctype html><script>
window.got = [];
addEventListener('message', e => e.data?.from === 'repost-collector' && got.push(e.data));
window.ask = m => postMessage({ to: 'repost-collector', ...m }, '*');
</script>"""
PAGE = """<!doctype html><meta charset="utf-8"><title>t</title><body style="margin:0;font-family:sans-serif">
<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">%s</script>
%s
<p data-e2e="liked-tab" onclick="fetch('/api/favorite/item_list/?nick=' + location.pathname.slice(2) + '&cursor=0')">Liked</p>
<p data-e2e="repost-tab" %s>Reposts</p><div id="feed" style="height:2000px"></div>
<script>
let cursor = 0, busy = false;
const load = async () => {
  if (busy || cursor >= %d) return;
  busy = true;
  const url = '/api/repost/item_list/?nick=' + location.pathname.slice(2) + '&cursor=' + cursor++;
  if (cursor %% 2) await (await fetch(url)).text();
  else await new Promise(done => { const x = new XMLHttpRequest(); x.open('GET', url); x.onload = done; x.send(); });
  feed.style.height = 2000 + cursor * 1000 + 'px';
  busy = false;
};
if (!['/', '/@guest'].includes(location.pathname)) load();
document.querySelector('[data-e2e=repost-tab]').onclick = () => addEventListener('scroll', load);
</script>"""


def fake_tiktok(route):
    url = urlsplit(route.request.url)
    if route.request.url == SITE:
        return route.fulfill(content_type="text/html", body=SITE_PAGE)
    if url.netloc == "cdn.test":
        headers = {"Access-Control-Allow-Origin": "*", "Content-Type": "image/jpeg"}
        return route.fulfill(status=404 if "broken" in url.path else 200, headers=headers, body="jpg")
    if url.path == "/oembed":
        return route.fulfill(status=400 if url.query.endswith("video%2F1") else 200, json={"html": ""})
    if url.path.startswith("/api/favorite"):
        likes = [
            {"id": "0", "author": {"uniqueId": "both"}},
            {"id": "901", "author": {"uniqueId": "ph"}, "imagePost": {"images": [{"imageURL": {"urlList": ["https://cdn.test/a.jpg"]}}]}},
            {"id": "902", "author": {"uniqueId": "ph"}, "imagePost": {"images": [{"imageURL": {"urlList": ["https://cdn.test/broken.jpg"]}}]}},
        ]
        return route.fulfill(json={"statusCode": 0, "hasMore": False, "itemList": likes})
    if url.path.startswith("/api/repost"):
        query = parse_qs(url.query)
        n = int(query["cursor"][0])
        if query["nick"][0] == "blocked":
            return route.fulfill(body="")
        items = [
            {"id": str(n * 100 + i), "desc": '=1+1;"x"', "author": {"uniqueId": query["nick"][0]}, "stats": {"diggCount": 3}}
            for i in range(10)
        ]
        return route.fulfill(json={"statusCode": 0, "hasMore": n < PAGES - 1, "itemList": items})
    nick = url.path[2:]
    captcha = '<div id="captcha_container">пазл</div><script>setTimeout(() => captcha_container.remove(), 1500)</script>'
    login = '<button data-e2e="top-login-button">Log in</button>'
    top = {"puzzle": captcha, "guest": login}.get(nick, "")
    detail = {"statusCode": 10221} if nick == "ghost" else {"userInfo": {"user": {"uniqueId": nick, "nickname": "Имя"}}}
    data = json.dumps({"__DEFAULT_SCOPE__": {"webapp.user-detail": detail}})
    route.fulfill(content_type="text/html", body=PAGE % (data, top, "hidden" if nick == "guest" else "", PAGES))


@pytest.fixture(scope="module")
def context(tmp_path_factory):
    with sync_playwright() as pw:
        args = [f"--disable-extensions-except={EXTENSION}", f"--load-extension={EXTENSION}", "--host-resolver-rules=MAP * ~NOTFOUND"]
        context = pw.chromium.launch_persistent_context(
            str(tmp_path_factory.mktemp("profile")), channel="chromium", headless=True, args=args, accept_downloads=True
        )
        context.route("https://**/*", fake_tiktok)
        yield context
        context.close()


@pytest.fixture
def page(context):
    page = context.new_page()
    yield page
    page.close()


def download(page, button):
    with page.expect_download() as info:
        page.get_by_role("button", name=button).click()
    return info.value.suggested_filename, Path(info.value.path()).read_text(encoding="utf-8")


def test_button_collects_everything(page):
    page.goto("https://www.tiktok.com/@ann")
    page.get_by_role("button", name="Собрать все репосты").click()
    expect(page.get_by_text(f"Готово: {PAGES * 10}")).to_be_visible(timeout=15000)

    name, text = download(page, "JSON")
    data = json.loads(text)
    assert name == "reposts-ann.json" and data["complete"] is True
    assert len({p["id"] for p in data["reposts"]}) == PAGES * 10

    name, text = download(page, "Таблица")
    rows = list(csv.reader(io.StringIO(text.removeprefix("\ufeff")), delimiter=";"))
    assert name == "reposts-ann.csv" and len(rows) == PAGES * 10 + 1
    assert rows[1][0] == "https://www.tiktok.com/@ann/video/0" and rows[1][4] == """'=1+1;"x\""""


def test_autostart_and_captcha(page):
    page.goto("https://www.tiktok.com/@puzzle#collect-reposts")
    expect(page.get_by_text("Решите её")).to_be_visible()
    expect(page.get_by_text(f"Готово: {PAGES * 10}")).to_be_visible(timeout=15000)


def test_other_profile_without_reload_does_not_mix(page):
    page.goto("https://www.tiktok.com/@ann")
    page.evaluate("history.pushState(null, '', '/@bob')")
    expect(page.get_by_text("Репосты @bob")).to_be_visible()
    page.get_by_role("button", name="Собрать все репосты").click()
    expect(page.get_by_text(f"Готово: {PAGES * 10}")).to_be_visible(timeout=15000)
    _, text = download(page, "JSON")
    assert {p["author"]["username"] for p in json.loads(text)["reposts"]} == {"bob"}


def test_stop_keeps_what_was_collected(page):
    page.goto("https://www.tiktok.com/@ann#collect-reposts")
    page.get_by_role("button", name="Остановить").click()
    expect(page.get_by_text("но это не все")).to_be_visible()
    page.get_by_role("button", name="Дальше").click()
    expect(page.get_by_text(f"Готово: {PAGES * 10}")).to_be_visible(timeout=15000)


@pytest.mark.parametrize("nick, message", [("guest", "Войдите в TikTok"), ("blocked", "TikTok ответил без данных")])
def test_says_what_went_wrong(page, nick, message):
    page.goto(f"https://www.tiktok.com/@{nick}#collect-reposts")
    expect(page.get_by_text(message)).to_be_visible(timeout=30000)


def test_popup_opens_profile(context, page):
    page.goto("https://www.tiktok.com/")
    expect(page.locator("#repost-collector")).to_be_hidden()
    admin = context.new_page()
    admin.goto("chrome://extensions")
    extension_id = admin.evaluate("async () => (await chrome.developerPrivate.getExtensionsInfo())[0].id")
    admin.goto(f"chrome-extension://{extension_id}/popup.html")
    admin.get_by_label("Чьи репосты собрать?").fill("https://www.tiktok.com/@ann?lang=ru")
    with context.expect_page() as opened:
        admin.get_by_role("button").click()
    opened.value.wait_for_url("https://www.tiktok.com/@ann#collect-reposts", wait_until="commit")
    # Первую загрузку вкладки, открытой расширением, Playwright не подменяет, а сеть в тесте закрыта.
    opened.value.goto("about:blank")
    opened.value.goto("https://www.tiktok.com/@ann#collect-reposts")
    expect(opened.value.get_by_text(f"Готово: {PAGES * 10}")).to_be_visible(timeout=15000)
    opened.value.close()


def collect_for_game(context, nick, limits=None):
    """Страница ведущего просит собрать ник; возвращает всё, что ей ответило расширение."""
    host = context.new_page()
    host.goto(SITE)
    host.evaluate("ask({ e: 'ping' })")
    host.wait_for_function("got.some(m => m.e === 'ready')")
    with context.expect_page() as opened:
        host.evaluate("m => ask({ e: 'open', ...m })", {"nick": nick, **({"limits": limits} if limits else {})})
    tab = opened.value
    tab.wait_for_url("**/@*#repostless=*", wait_until="commit")
    url = tab.url
    # Первую загрузку такой вкладки Playwright не подменяет, поэтому открываем её ещё раз.
    tab.goto("about:blank")
    tab.goto(url)
    if nick != "ghost":
        expect(tab.locator("#repost-collector")).to_have_attribute("data-curtain", "")
    host.wait_for_function("got.some(m => m.e === 'done')", timeout=30000)
    host.wait_for_timeout(300)
    assert tab.is_closed()
    got = host.evaluate("got")
    host.close()
    return got


def test_game_gets_reposts_and_likes(context):
    got = collect_for_game(context, "ann")
    result = got[-1]["result"]
    posts = {m["post"]["id"]: m for m in got if m["e"] == "post"}
    assert result == {"status": "ok", "sources": {"reposts": "ok", "likes": "ok"}, "profile": {"nickname": "Имя", "avatar": ""}}
    # Без количества берём по 40. Видео, которое нельзя встроить, и битый фото-пост выпали.
    assert "1" not in posts and "902" not in posts and 40 <= len(posts) <= 41
    assert posts["0"]["post"]["kind"] == "repost" and posts["901"]["post"]["kind"] == "like"
    assert posts["901"]["media"]["images"] == ["data:image/jpeg;base64,anBn"]


def test_game_collects_only_what_was_asked(context):
    got = collect_for_game(context, "ann", {"reposts": 15, "likes": 1})
    posts = [m["post"] for m in got if m["e"] == "post"]
    # Вместо видео, которое нельзя встроить, взят следующий загруженный пост: ровно 15, а не 14.
    assert sum(p["kind"] == "repost" for p in posts) == 15 and "1" not in {p["id"] for p in posts}
    assert [p["id"] for p in posts if p["kind"] == "like"] == ["901"]
    progress = [(m["reposts"], m["likes"]) for m in got if m["e"] == "progress"]
    assert progress == sorted(progress) and progress[-1] == (15, 1)


def test_game_without_likes_does_not_open_them(context):
    got = collect_for_game(context, "ann", {"reposts": 5, "likes": 0})
    assert got[-1]["result"]["sources"] == {"reposts": "ok"}
    assert [m["post"]["kind"] for m in got if m["e"] == "post"] == ["repost"] * 5


def test_button_collects_given_number(page):
    page.goto("https://www.tiktok.com/@ann")
    page.get_by_label("Сколько репостов").fill("25")
    page.get_by_role("button", name="Собрать 25").click()
    expect(page.get_by_text("Готово: 25")).to_be_visible(timeout=15000)
    _, text = download(page, "JSON")
    data = json.loads(text)
    assert data["count"] == len(data["reposts"]) == 25 and data["complete"] is False
    page.get_by_role("button", name="Ещё").click()
    expect(page.get_by_text("Готово: 50")).to_be_visible(timeout=15000)


@pytest.mark.parametrize("nick, status", [("ghost", "not_found"), ("guest", "ok"), ("blocked", "ok")])
def test_game_statuses(context, nick, status):
    result = collect_for_game(context, nick)[-1]["result"]
    assert result["status"] == status
    if nick != "ghost":
        assert result["sources"] == {"reposts": {"guest": "login", "blocked": "error"}[nick], "likes": "ok"}
