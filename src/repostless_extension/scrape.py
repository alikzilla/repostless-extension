"""Открыть профиль, пролистать вкладки и прочитать ответы, которые страница получила сама."""

from __future__ import annotations

import asyncio
import base64
import json
import re
import sys
import time
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from .cdp import CDP, CDPError
from .parse import parse_item_list

BASE_URL = "https://www.tiktok.com"
TABS = {
    "reposts": ("/api/repost/item_list", "[data-e2e='repost-tab'],[data-e2e='reposts-tab']"),
    "likes": ("/api/favorite/item_list", "[data-e2e='liked-tab'],[data-e2e='likes-tab']"),
    "videos": ("/api/post/item_list", "[data-e2e='videos-tab']"),
}
CAPTCHA = (
    "#captcha-verify-container-main-page,#tiktok-verify-ele,#captcha_container,"
    ".captcha-verify-container,[id*='captcha-verify'],iframe[src*='captcha']"
)
PROFILE_WAIT_S = 30
TAB_WAIT_S = 15
CAPTCHA_WAIT_S = 180
IDLE_S = 12
SCROLL_PAUSE_S = 2

_VISIBLE = "[...document.querySelectorAll(%s)].find(e => e.getClientRects().length)"
_PROFILE_JS = """(() => {
  try {
    const data = JSON.parse(document.querySelector('script#__UNIVERSAL_DATA_FOR_REHYDRATION__').textContent);
    const detail = data.__DEFAULT_SCOPE__['webapp.user-detail'];
    const user = (detail.userInfo || {}).user;
    return {code: detail.statusCode || 0, user: user && user.uniqueId ? {
      username: user.uniqueId, nickname: user.nickname || '', avatar: user.avatarThumb || '', private: !!user.privateAccount} : null};
  } catch { return null; }
})()"""


class CaptchaTimeout(Exception):
    pass


def log(message: str) -> None:
    print(f"[repostless-extension] {message}", file=sys.stderr, flush=True)


def normalize_username(value: str) -> str:
    """ник, @ник или ссылка на профиль → ник."""
    value = value.strip()
    match = re.search(r"tiktok\.com/@([^/?#]+)", value)
    nick = match.group(1) if match else value.removeprefix("@")
    if not re.fullmatch(r"[A-Za-z0-9._]{1,32}", nick):
        raise ValueError(f"не похоже на ник TikTok: {value}")
    return nick


@dataclass
class Collected:
    posts: dict[str, dict] = field(default_factory=dict)
    has_more: bool = True
    responses: int = 0
    # Ответ 200 без данных: так TikTok отвечает, когда не хочет отдавать вкладку.
    blank: int = 0
    last_new: float = 0.0

    def add(self, body: bytes) -> None:
        try:
            payload = json.loads(body)
        except ValueError:
            payload = None
        if not isinstance(payload, dict) or payload.get("statusCode") not in (0, None):
            self.blank += 1
            return
        posts, self.has_more = parse_item_list(payload)
        self.responses += 1
        for post in posts:
            if post["id"] not in self.posts:
                self.posts[post["id"]] = post
                self.last_new = time.monotonic()


class ProfilePage:
    """Одна вкладка браузера. События других вкладок сюда не приходят."""

    def __init__(self, cdp: CDP, target: str, session: str):
        self.cdp, self.target, self.session = cdp, target, session
        self.collected = {name: Collected() for name in TABS}
        self._requests: dict[str, str] = {}
        self._bodies: set[asyncio.Task] = set()
        cdp.on_event = self._on_event

    @classmethod
    async def open(cls, cdp: CDP) -> ProfilePage:
        target = (await cdp.send("Target.createTarget", url="about:blank"))["targetId"]
        session = (await cdp.send("Target.attachToTarget", targetId=target, flatten=True))["sessionId"]
        page = cls(cdp, target, session)
        await cdp.send("Network.enable", session)
        await cdp.send("Page.enable", session)
        # В фоновой вкладке Chrome притормаживает таймеры и догрузку.
        await cdp.send("Page.bringToFront", session)
        return page

    def _on_event(self, message: dict) -> None:
        if message.get("sessionId") != self.session:
            return
        method, params = message["method"], message["params"]
        if method == "Network.responseReceived":
            path = urlsplit(params["response"]["url"]).path
            for name, (api, _) in TABS.items():
                if path.startswith(api):
                    self._requests[params["requestId"]] = name
        elif method == "Network.loadingFailed":
            self._requests.pop(params["requestId"], None)
        elif method == "Network.loadingFinished" and params["requestId"] in self._requests:
            name = self._requests.pop(params["requestId"])
            task = asyncio.create_task(self._read_body(name, params["requestId"]))
            self._bodies.add(task)
            task.add_done_callback(self._bodies.discard)

    async def _read_body(self, name: str, request_id: str) -> None:
        try:
            result = await self.cdp.send("Network.getResponseBody", self.session, requestId=request_id)
        except CDPError as exc:
            log(f"{name}: не прочитал ответ ({exc})")
            return
        body = result["body"]
        self.collected[name].add(base64.b64decode(body) if result.get("base64Encoded") else body.encode())

    async def goto(self, url: str) -> None:
        result = await self.cdp.send("Page.navigate", self.session, url=url)
        if result.get("errorText"):
            raise CDPError(f"страница не открылась: {result['errorText']}")

    async def evaluate(self, js: str):
        try:
            result = await self.cdp.send("Runtime.evaluate", self.session, expression=js, returnByValue=True)
        except CDPError as exc:
            # Страница перезагружается прямо сейчас: спросим в следующий раз.
            if "context" in str(exc).lower() or "navigated" in str(exc).lower():
                return None
            raise
        return result["result"].get("value")

    async def visible(self, selector: str) -> bool:
        return bool(await self.evaluate(f"!!({_VISIBLE % json.dumps(selector)})"))

    async def click(self, selector: str) -> None:
        await self.evaluate(f"({_VISIBLE % json.dumps(selector)})?.click()")

    async def wait_out_captcha(self) -> bool:
        """False — капчи не было. True — была, и человек её решил."""
        if not await self.visible(CAPTCHA):
            return False
        log(f"капча: решите её в окне Chrome (жду до {CAPTCHA_WAIT_S // 60} мин)")
        deadline = time.monotonic() + CAPTCHA_WAIT_S
        while time.monotonic() < deadline:
            await asyncio.sleep(1)
            if not await self.visible(CAPTCHA):
                log("капча решена")
                return True
        raise CaptchaTimeout

    async def poll(self, check, wait_s: float):
        """Ждать, пока check() вернёт не-пустое. Время на капчу не считается."""
        deadline = time.monotonic() + wait_s
        while time.monotonic() < deadline:
            if await self.wait_out_captcha():
                deadline = time.monotonic() + wait_s
            value = await check()
            if value:
                return value
            await asyncio.sleep(0.5)
        return None

    async def close(self) -> None:
        for task in self._bodies:
            task.cancel()
        try:
            await self.cdp.send("Target.closeTarget", targetId=self.target)
        except CDPError:
            pass


async def is_logged_in(cdp: CDP, session: str, base_url: str = BASE_URL) -> bool:
    cookies = (await cdp.send("Network.getCookies", session, urls=[base_url]))["cookies"]
    return any(c["name"] == "sessionid" and c["value"] for c in cookies)


async def login(cdp: CDP, wait_s: int = 600) -> bool:
    """Открыть страницу входа и ждать. Человек входит сам, пароль скрипт не видит."""
    page = await ProfilePage.open(cdp)
    try:
        if await is_logged_in(cdp, page.session):
            log("вход уже есть")
            return True
        await page.goto(f"{BASE_URL}/login")
        log(f"войдите в TikTok в открывшемся окне Chrome (жду до {wait_s // 60} мин)")
        deadline = time.monotonic() + wait_s
        while time.monotonic() < deadline:
            if await is_logged_in(cdp, page.session):
                await asyncio.sleep(3)  # даём TikTok дописать остальные cookies
                log("вход сохранён")
                return True
            await asyncio.sleep(1)
        log("вход не выполнен")
        return False
    finally:
        await page.close()


async def _collect(page: ProfilePage, name: str, count: int, logged_in: bool, private: bool) -> str:
    selector, data = TABS[name][1], page.collected[name]
    if not await page.poll(lambda: page.visible(selector), TAB_WAIT_S):
        return "private" if private else "hidden" if logged_in else "login_required"
    await page.click(selector)
    # Первая страница могла прийти ещё до клика, вместе с профилем.
    data.last_new = time.monotonic()
    while len(data.posts) < count and (data.has_more or not data.responses):
        await asyncio.sleep(SCROLL_PAUSE_S)
        if await page.wait_out_captcha():
            data.last_new = time.monotonic()
        if time.monotonic() - data.last_new > IDLE_S:
            break
        await page.evaluate("window.scrollTo(0, document.body.scrollHeight)")
    if data.posts:
        return "ok"
    if data.responses:
        return "empty"
    return "blocked" if data.blank else "no_data"


async def scrape(cdp: CDP, username: str, tabs: list[str], count: int, base_url: str = BASE_URL) -> dict:
    nick = normalize_username(username)
    result = {"username": nick, "status": "error", "user": None, "tabs": {}}
    page = await ProfilePage.open(cdp)
    current = None
    try:
        logged_in = await is_logged_in(cdp, page.session, base_url)
        if not logged_in:
            log("входа в TikTok нет, репосты могут быть не видны")
        log(f"открываю @{nick}")
        await page.goto(f"{base_url}/@{nick}")
        profile = await page.poll(lambda: page.evaluate(_PROFILE_JS), PROFILE_WAIT_S)
        if not profile:
            result["status"] = "profile_unrecognized"
            return result
        if not profile["user"]:
            result["status"] = "not_found"
            return result
        result["user"] = profile["user"]
        for current in tabs:
            status = await _collect(page, current, count, logged_in, profile["user"]["private"])
            data = page.collected[current]
            posts = list(data.posts.values())[:count]
            result["tabs"][current] = {
                "status": status,
                "has_more": bool(posts) and (data.has_more or len(data.posts) > count),
                "posts": posts,
            }
            log(f"{current}: {status}, постов {len(posts)}")
        statuses = [tab["status"] for tab in result["tabs"].values()]
        result["status"] = "ok" if "ok" in statuses else statuses[0]
    except CaptchaTimeout:
        log("капчу не решили")
        # Уже собранное не теряем.
        if current:
            posts = list(page.collected[current].posts.values())[:count]
            result["tabs"][current] = {"status": "captcha", "has_more": True, "posts": posts}
        result["status"] = "ok" if any(tab["posts"] for tab in result["tabs"].values()) else "captcha"
    finally:
        await page.close()
    return result
