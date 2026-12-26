"""Ответ TikTok `*/item_list` → посты."""

from __future__ import annotations

from typing import Any

_STATS = {
    "likes": "diggCount",
    "comments": "commentCount",
    "saves": "collectCount",
    "shares": "shareCount",
    "plays": "playCount",
}


def _int(value: Any) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _first_url(image: Any) -> str:
    urls = ((image or {}).get("imageURL") or {}).get("urlList") or []
    return urls[0] if urls else ""


def parse_post(item: dict) -> dict | None:
    post_id = str(item.get("id") or "")
    if not post_id:
        return None
    author = item.get("author") or {}
    music = item.get("music") or {}
    video = item.get("video") or {}
    photo = item.get("imagePost") or {}
    images = [url for url in map(_first_url, photo.get("images") or []) if url]
    kind = "photo" if photo.get("images") else "video"
    stats, stats_v2 = item.get("stats") or {}, item.get("statsV2") or {}
    nick = author.get("uniqueId") or ""
    return {
        "id": post_id,
        "type": kind,
        "url": f"https://www.tiktok.com/@{nick}/{kind}/{post_id}",
        "author": {
            "username": nick,
            "nickname": author.get("nickname") or "",
            "avatar": author.get("avatarThumb") or "",
        },
        "description": item.get("desc") or "",
        "created_at": _int(item.get("createTime")),
        "duration": _int(video.get("duration")) if kind == "video" else None,
        "cover": (_first_url(photo.get("cover")) or next(iter(images), "")) if kind == "photo" else video.get("cover") or "",
        "images": images,
        "music": {"title": music.get("title") or "", "url": music.get("playUrl") or ""},
        "stats": {name: _int(stats[key] if stats.get(key) is not None else stats_v2.get(key)) for name, key in _STATS.items()},
    }


def parse_item_list(payload: dict) -> tuple[list[dict], bool]:
    """Посты одной страницы и признак, что есть ещё."""
    posts = [post for post in map(parse_post, payload.get("itemList") or []) if post]
    return posts, bool(payload.get("hasMore"))
