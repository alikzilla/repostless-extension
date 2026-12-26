"""Командная строка. JSON идёт в stdout или файл, журнал — в stderr."""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

from websockets.exceptions import WebSocketException

from .cdp import CDPError
from .chrome import DEFAULT_PROFILE, everyday_chrome_url, open_chrome
from .scrape import TABS, log, login, normalize_username, scrape


def _tabs(value: str) -> list[str]:
    names = list(dict.fromkeys(x.strip() for x in value.split(",") if x.strip()))
    unknown = [n for n in names if n not in TABS]
    if unknown or not names:
        raise argparse.ArgumentTypeError(f"доступны вкладки: {', '.join(TABS)}")
    return names


def _username(value: str) -> str:
    try:
        return normalize_username(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from None


def _count(value: str) -> int:
    if not value.isdigit() or int(value) < 1:
        raise argparse.ArgumentTypeError("нужно целое число от 1")
    return int(value)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="repostless-extension", description="Посты TikTok-профиля в JSON через настоящий Chrome")
    commands = parser.add_subparsers(dest="command", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--profile", type=Path, default=DEFAULT_PROFILE, help="папка профиля Chrome (по умолчанию %(default)s)")

    commands.add_parser("login", parents=[common], help="войти в TikTok в отдельном окне (для --own-window)")
    get = commands.add_parser("get", parents=[common], help="собрать посты профиля")
    get.add_argument("username", type=_username, help="ник, @ник или ссылка на профиль")
    get.add_argument("--tabs", type=_tabs, default=["reposts"], help="через запятую: reposts, likes, videos (по умолчанию reposts)")
    get.add_argument("--count", type=_count, default=30, help="сколько постов с каждой вкладки (по умолчанию 30)")
    get.add_argument("--out", type=Path, help="записать JSON в файл")
    where = get.add_mutually_exclusive_group()
    where.add_argument("--connect", metavar="WS", help="ws-адрес Chrome, если скрипт не нашёл его сам")
    where.add_argument("--own-window", action="store_true", help="отдельное окно со своим профилем вместо вашего Chrome")
    return parser.parse_args(argv)


async def _run(args: argparse.Namespace) -> int:
    if args.command == "login":
        async with open_chrome(args.profile) as cdp:
            return 0 if await login(cdp) else 1
    connect = None if args.own_window else args.connect or everyday_chrome_url()
    async with open_chrome(args.profile, connect) as cdp:
        result = await scrape(cdp, args.username, args.tabs, args.count)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text + "\n", encoding="utf-8")
        log(f"записал {args.out}")
    else:
        print(text)
    return 0 if result["status"] == "ok" else 1


def main() -> None:
    try:
        sys.exit(asyncio.run(_run(parse_args())))
    except KeyboardInterrupt:
        sys.exit(130)
    except (CDPError, OSError, WebSocketException) as exc:
        log(f"ошибка: {exc}")
        sys.exit(1)
