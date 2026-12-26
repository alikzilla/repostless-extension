"""Полный путь в настоящем Chrome, но на локальной странице вместо TikTok."""

import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import pytest

from repostless_extension import scrape as module
from repostless_extension.chrome import find_chrome, open_chrome

pytestmark = pytest.mark.skipif(not find_chrome(), reason="нет Chrome")

PAGE = """<!doctype html><title>t</title>
<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">%s</script>
%s
<p data-e2e="repost-tab">Reposts</p><p data-e2e="liked-tab">Liked</p><div style="height:3000px"></div>
<script>
let cursor = 0;
const load = () => cursor < 3 && fetch('/api/repost/item_list/?cursor=' + cursor++);
load();  // первая страница приходит до клика, как у TikTok
document.querySelector('[data-e2e=repost-tab]').onclick = () => addEventListener('scroll', load);
document.querySelector('[data-e2e=liked-tab]').onclick = () => fetch('/api/favorite/item_list/');
setInterval(() => scrollTo(0, 0), 200);
</script>"""


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        if url.path.startswith("/api/repost"):
            n = int(parse_qs(url.query)["cursor"][0])
            items = [{"id": str(n * 10 + i), "author": {"uniqueId": "x"}} for i in range(5)]
            body = json.dumps({"statusCode": 0, "hasMore": n < 2, "itemList": items})
        elif url.path.startswith("/api/"):
            body = ""
        else:
            found = "ghost" not in url.path
            detail = {"statusCode": 0, "userInfo": {"user": {"uniqueId": "ann", "nickname": "Ann"}}} if found else {"statusCode": 10221}
            captcha = '<div id="captcha_container">пазл</div><script>setTimeout(() => captcha_container.remove(), 1500)</script>'
            body = PAGE % (json.dumps({"__DEFAULT_SCOPE__": {"webapp.user-detail": detail}}), captcha if "puzzle" in url.path else "")
        data = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture(scope="module")
def results(tmp_path_factory):
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"

    async def run():
        async with open_chrome(tmp_path_factory.mktemp("chrome"), extra_args=("--headless=new",)) as cdp:
            get = lambda nick, tabs, count: module.scrape(cdp, nick, tabs, count, base)
            return {
                "all": await get("ann", ["reposts", "likes", "videos"], 100),
                "few": await get("puzzle", ["reposts"], 7),
                "ghost": await get("ghost", ["reposts"], 5),
            }

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(module, "SCROLL_PAUSE_S", 0.3)
        patch.setattr(module, "IDLE_S", 2)
        patch.setattr(module, "TAB_WAIT_S", 1)
        yield asyncio.run(run())
    server.shutdown()


def test_collects_every_page(results):
    tab = results["all"]["tabs"]["reposts"]
    assert tab["status"] == "ok" and len(tab["posts"]) == 15 and tab["has_more"] is False


def test_tab_statuses(results):
    assert results["all"]["status"] == "ok"
    assert results["all"]["tabs"]["likes"]["status"] == "blocked"
    assert results["all"]["tabs"]["videos"]["status"] == "login_required"


def test_count_limit_after_captcha(results):
    tab = results["few"]["tabs"]["reposts"]
    assert len(tab["posts"]) == 7 and tab["has_more"] is True


def test_missing_profile(results):
    assert results["ghost"]["status"] == "not_found"
