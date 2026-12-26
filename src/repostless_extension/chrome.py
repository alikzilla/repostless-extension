"""Подключение к обычному Chrome пользователя или к отдельному окну со своим профилем."""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path

from .cdp import CDP, CDPError

DEFAULT_PROFILE = Path.home() / ".repostless-extension" / "chrome-profile"
START_TIMEOUT_S = 30
APPROVE_TIMEOUT_S = 120
ENABLE_HINT = "откройте в Chrome chrome://inspect/#remote-debugging и включите удалённую отладку"


def everyday_chrome_dir() -> Path:
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/Google/Chrome"
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local")) / "Google/Chrome/User Data"
    return Path.home() / ".config/google-chrome"


def everyday_chrome_url(folder: Path | None = None) -> str:
    """ws-адрес уже открытого обычного Chrome. Он меняется после перезапуска Chrome."""
    file = (folder or everyday_chrome_dir()) / "DevToolsActivePort"
    try:
        port, path = file.read_text().split()[:2]
    except FileNotFoundError:
        raise CDPError(f"удалённая отладка выключена: {ENABLE_HINT}") from None
    except PermissionError:
        raise CDPError(
            f"система не дала прочитать {file}. Откройте этот файл сами и передайте адрес: "
            "--connect ws://127.0.0.1:<первая строка><вторая строка>"
        ) from None
    except ValueError:
        raise CDPError(f"не понял содержимое {file}") from None
    return f"ws://127.0.0.1:{port}{path}"


def find_chrome() -> str | None:
    if os.environ.get("CHROME_PATH"):
        return os.environ["CHROME_PATH"]
    known = [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        str(Path.home() / "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    for path in known:
        if Path(path).exists():
            return path
    return shutil.which("google-chrome") or shutil.which("google-chrome-stable") or shutil.which("chromium")


async def _attach(profile: Path) -> CDP | None:
    """Подключиться к Chrome, уже запущенному с этим профилем."""
    try:
        port, path = (profile / "DevToolsActivePort").read_text().split()[:2]
        return await CDP.connect(f"ws://127.0.0.1:{port}{path}")
    except (OSError, ValueError, TimeoutError):
        return None


@asynccontextmanager
async def open_chrome(profile: Path = DEFAULT_PROFILE, connect: str | None = None, extra_args: tuple[str, ...] = ()):
    """CDP-соединение. Chrome, который запустили сами, в конце закрываем; чужой оставляем открытым."""
    if connect:
        # Долгий тайм-аут: Chrome спрашивает у человека разрешение на подключение.
        print("[repostless-extension] подтвердите подключение в окне Chrome (жду до 2 мин)", file=sys.stderr, flush=True)
        try:
            cdp = await CDP.connect(connect, timeout=APPROVE_TIMEOUT_S)
        except TimeoutError:
            raise CDPError("подключение в Chrome не подтвердили") from None
        except ConnectionRefusedError:
            raise CDPError(f"Chrome не принимает подключения: {ENABLE_HINT}") from None
        try:
            yield cdp
        finally:
            await cdp.close()
        return

    process = None
    cdp = await _attach(profile)
    if cdp is None:
        binary = find_chrome()
        if not binary:
            raise CDPError("не нашёл Google Chrome: установите его или укажите путь в CHROME_PATH")
        profile.mkdir(parents=True, exist_ok=True)
        profile.chmod(0o700)  # внутри вход в TikTok
        (profile / "DevToolsActivePort").unlink(missing_ok=True)
        process = subprocess.Popen(
            [
                binary,
                f"--user-data-dir={profile}",
                "--remote-debugging-port=0",
                "--no-first-run",
                "--no-default-browser-check",
                *extra_args,
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        deadline = time.monotonic() + START_TIMEOUT_S
        while cdp is None and time.monotonic() < deadline and process.poll() is None:
            await asyncio.sleep(0.2)
            cdp = await _attach(profile)
        if cdp is None:
            process.terminate()
            raise CDPError("Chrome не запустился")
    try:
        yield cdp
    finally:
        if process:
            try:
                await cdp.send("Browser.close")
            except CDPError:
                pass
        await cdp.close()
        if process:
            try:
                await asyncio.to_thread(process.wait, 10)
            except subprocess.TimeoutExpired:
                process.terminate()
