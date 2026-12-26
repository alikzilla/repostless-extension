import pytest

from repostless_extension.cdp import CDPError
from repostless_extension.chrome import everyday_chrome_url
from repostless_extension.cli import parse_args
from repostless_extension.parse import parse_item_list
from repostless_extension.scrape import Collected, normalize_username


def test_video_and_photo():
    image = lambda url: {"imageURL": {"urlList": [url]}}
    posts, more = parse_item_list({"hasMore": True, "itemList": [
        {"id": 1, "author": {"uniqueId": "ann"}, "video": {"cover": "c", "duration": 7}, "stats": {"diggCount": 5}, "statsV2": {"diggCount": "9", "playCount": "12"}},
        {"id": "2", "author": {"uniqueId": "bob"}, "imagePost": {"images": [image("a"), image("b")]}},
        {"desc": "без id"},
    ]})
    assert more and len(posts) == 2
    assert posts[0]["url"] == "https://www.tiktok.com/@ann/video/1"
    assert posts[0]["stats"]["likes"] == 5 and posts[0]["stats"]["plays"] == 12
    assert posts[1]["type"] == "photo" and posts[1]["images"] == ["a", "b"] and posts[1]["cover"] == "a"


def test_blank_response_is_not_an_empty_tab():
    data = Collected()
    data.add(b"")
    assert (data.blank, data.responses) == (1, 0)
    data.add(b'{"statusCode":0,"hasMore":false}')
    assert data.responses == 1 and not data.has_more


@pytest.mark.parametrize("value", ["ann.b_1", "@ann.b_1", "https://www.tiktok.com/@ann.b_1?lang=en"])
def test_username(value):
    assert normalize_username(value) == "ann.b_1"


@pytest.mark.parametrize("argv", [["get", "a/b"], ["get", "ann", "--tabs", "nope"], ["get", "ann", "--count", "0"]])
def test_bad_arguments(argv):
    with pytest.raises(SystemExit):
        parse_args(argv)


def test_everyday_chrome_address(tmp_path):
    with pytest.raises(CDPError, match="отладка выключена"):
        everyday_chrome_url(tmp_path)
    (tmp_path / "DevToolsActivePort").write_text("9222\n/devtools/browser/abc")
    assert everyday_chrome_url(tmp_path) == "ws://127.0.0.1:9222/devtools/browser/abc"
