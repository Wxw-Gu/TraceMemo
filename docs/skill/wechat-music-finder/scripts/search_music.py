#!/usr/bin/env python3
"""搜索可直链播放的音乐卡片元数据，支持落盘生成 payload 与发前强制自检。"""

import argparse
import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

SEARCH_API = "https://music.163.com/api/search/get/web"
DETAIL_API = "https://music.163.com/api/song/detail/"
OUTER_URL = "https://music.163.com/song/media/outer/url?id={song_id}.mp3"
SHARE_URL = "https://music.163.com/song?id={song_id}"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
    "Referer": "https://music.163.com/",
}
VARIANT_PENALTY_KEYWORDS = (
    "dj",
    "3d",
    "环绕",
    "remix",
    "伴奏",
    "演奏",
    "纯音乐",
    "铃声",
    "片段",
    "live",
    "加快",
    "降调",
    "升调",
    "版)",
    "版）",
)


def http_json(url: str, timeout: float) -> dict:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def probe_stream_url(stream_url: str, timeout: float) -> tuple[bool, str, int, str]:
    req = urllib.request.Request(
        stream_url, method="HEAD", headers={"User-Agent": HEADERS["User-Agent"]}
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            final_url = resp.geturl()
            content_type = resp.headers.get("Content-Type", "")
            status = resp.status
    except urllib.error.HTTPError as exc:
        return False, stream_url, exc.code, str(exc.headers.get("Content-Type", ""))
    except Exception as exc:
        return False, str(exc), 0, ""

    is_audio = "audio" in content_type.lower() or "octet-stream" in content_type.lower()
    is_not_404 = "/404" not in final_url
    return (status == 200 and is_audio and is_not_404), final_url, status, content_type


def fetch_album_cover(song_id: int, timeout: float) -> str:
    query = urllib.parse.urlencode({"ids": f"[{song_id}]"})
    try:
        data = http_json(f"{DETAIL_API}?{query}", timeout=timeout)
        songs = data.get("songs") or []
        if songs:
            return str(songs[0].get("album", {}).get("picUrl") or "")
    except Exception:
        pass
    return ""


def rank_candidate(keyword: str, item: dict, orig_index: int) -> tuple[int, int, int]:
    """当用户未显式指定 DJ/伴奏/3D 等变体时，优先把常规人声原版排在前面。"""
    q_low = keyword.lower()
    title_low = item["title"].lower()
    des_low = item["des"].lower()
    combined = f"{title_low} {des_low}"
    penalty = 0
    for kw in VARIANT_PENALTY_KEYWORDS:
        if kw in combined and kw not in q_low:
            penalty += 1
    exact_match_bonus = 0 if title_low == q_low else 1
    return (penalty, exact_match_bonus, orig_index)


def make_idempotency_key(to: str, song_id: int) -> str:
    minute_bucket = int(time.time() // 60)
    digest = hashlib.sha256(f"{to}:{song_id}:{minute_bucket}".encode("utf-8")).hexdigest()[:10]
    return f"music-{song_id}-{digest}"


def build_send_payload(candidate: dict, to: str, appid: str, idempotency_key: str) -> dict:
    payload = {
        "type": "music",
        "title": candidate["title"],
        "des": candidate["des"],
        "url": candidate["url"],
        "dataurl": candidate["dataurl"],
        "album_url": candidate["album_url"],
    }
    if to:
        payload = {"to": to, **payload}
    if appid:
        payload["appid"] = appid
    key = idempotency_key or make_idempotency_key(to or "unset", int(candidate["id"]))
    payload["idempotencyKey"] = key
    return payload


def extract_netease_id(url: str) -> str:
    match = re.search(r"[?&]id=(\d+)", url)
    return match.group(1) if match else ""


def verify_payload_file(payload_path: str, timeout: float) -> tuple[bool, dict]:
    errors = []
    try:
        with open(payload_path, "r", encoding="utf-8") as fh:
            payload = json.load(fh)
    except Exception as exc:
        return False, {"ok": False, "verified": False, "errors": [f"无法读取或解析 JSON：{exc}"]}

    if not isinstance(payload, dict):
        return False, {"ok": False, "verified": False, "errors": ["payload 必须是 JSON 对象"]}

    to = str(payload.get("to") or "").strip()
    msg_type = str(payload.get("type") or "").strip()
    title = str(payload.get("title") or "").strip()
    url = str(payload.get("url") or "").strip()
    dataurl = str(payload.get("dataurl") or payload.get("stream_url") or url).strip()
    album_url = str(
        payload.get("album_url")
        or payload.get("albumUrl")
        or payload.get("img")
        or payload.get("cover")
        or ""
    ).strip()
    idem = str(payload.get("idempotencyKey") or "").strip()

    if not to:
        errors.append("缺少必填字段 to")
    elif to != "filehelper" and not to.endswith("@chatroom") and not re.match(r"^[A-Za-z0-9_.-]+$", to):
        errors.append(f"to={to!r} 疑似昵称而非精确 wxid / @chatroom / filehelper")

    if msg_type != "music":
        errors.append(f"type 必须为 'music'，当前为 {msg_type!r}")
    if not title:
        errors.append("缺少必填字段 title")
    if not url.startswith(("http://", "https://")):
        errors.append(f"url 必须以 http:// 或 https:// 开头，当前为 {url!r}")
    if not dataurl.startswith(("http://", "https://")):
        errors.append(f"dataurl 必须以 http:// 或 https:// 开头，当前为 {dataurl!r}")
    if album_url and not album_url.startswith(("http://", "https://")):
        errors.append(f"album_url 必须以 http:// 或 https:// 开头，当前为 {album_url!r}")
    if not idem:
        errors.append("缺少 idempotencyKey（为防止重复发送，必须携带幂等键）")

    # 网易云链接强校验：防止手抄导致 url 与 dataurl 歌曲 ID 不一致。
    if "music.163.com" in url and "music.163.com" in dataurl:
        url_id = extract_netease_id(url)
        data_id = extract_netease_id(dataurl)
        if not url_id or not data_id or url_id != data_id:
            errors.append(f"url 歌曲 ID ({url_id}) 与 dataurl 歌曲 ID ({data_id}) 不一致")

    stream_check = {}
    if dataurl.startswith(("http://", "https://")):
        ok, final_url, status, content_type = probe_stream_url(dataurl, timeout=timeout)
        stream_check = {
            "playable": ok,
            "http_status": status,
            "content_type": content_type,
            "final_url": final_url,
        }
        if not ok:
            errors.append(
                f"dataurl 实测不可播放（status={status}, content_type={content_type!r}, final_url={final_url!r}）"
            )

    passed = len(errors) == 0
    return passed, {
        "ok": passed,
        "verified": passed,
        "payload_path": payload_path,
        "summary": {
            "to": to,
            "title": title,
            "des": str(payload.get("des") or ""),
            "appid": str(payload.get("appid") or ""),
            "idempotencyKey": idem,
        },
        "stream_check": stream_check,
        "errors": errors,
    }


def search_music(keyword: str, limit: int, timeout: float, include_unplayable: bool) -> dict:
    query = urllib.parse.urlencode({"s": keyword, "type": 1, "limit": limit})
    raw = http_json(f"{SEARCH_API}?{query}", timeout=timeout)
    songs = raw.get("result", {}).get("songs") or []

    playable_items = []
    skipped_items = []
    for idx, song in enumerate(songs):
        song_id = int(song["id"])
        title = str(song.get("name") or "").strip()
        artists = "/".join(
            str(a.get("name") or "").strip() for a in (song.get("artists") or []) if a.get("name")
        )
        mp3_url = OUTER_URL.format(song_id=song_id)
        ok, final_url, status, content_type = probe_stream_url(mp3_url, timeout=timeout)
        item = {
            "id": song_id,
            "title": title,
            "des": artists,
            "url": SHARE_URL.format(song_id=song_id),
            "dataurl": mp3_url,
            "album_url": "",
            "playable": ok,
            "content_type": content_type,
            "http_status": status,
            "_orig_idx": idx,
        }
        if ok:
            item["album_url"] = fetch_album_cover(song_id, timeout=timeout)
            playable_items.append(item)
        else:
            item["probe_final_url"] = final_url
            skipped_items.append(item)

    playable_items.sort(key=lambda it: rank_candidate(keyword, it, it["_orig_idx"]))
    for item in playable_items:
        item.pop("_orig_idx", None)
    for item in skipped_items:
        item.pop("_orig_idx", None)

    result = {
        "ok": len(playable_items) > 0,
        "query": keyword,
        "playable_count": len(playable_items),
        "skipped_unplayable_count": len(skipped_items),
        "best": playable_items[0] if playable_items else None,
        "candidates": playable_items,
    }
    if include_unplayable:
        result["unplayable_candidates"] = skipped_items
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="搜索可直链播放的歌曲、生成并校验微信音乐卡片 payload")
    parser.add_argument("keyword", nargs="?", default="", help="歌曲名或「歌曲名 歌手」")
    parser.add_argument("--limit", type=int, default=10, help="搜索候选上限（默认 10）")
    parser.add_argument("--timeout", type=float, default=8.0, help="单次请求超时秒数（默认 8）")
    parser.add_argument("--to", default="", help="接收者 wxid / xxx@chatroom / filehelper")
    parser.add_argument("--appid", default="", help="可选：开放平台 appid（默认不传）")
    parser.add_argument("--idempotency-key", default="", help="可选：自定义幂等键（未传则自动生成）")
    parser.add_argument("--pick", type=int, default=0, help="选用 candidates 中第 N 个候选（默认 0 即 best）")
    parser.add_argument("--out", default="", help="将最终 send_payload 直接写入指定 JSON 文件，避免手抄出错")
    parser.add_argument("--verify-payload", default="", help="发送前自检指定 JSON 文件（校验字段、ID 一致性与直链可播）")
    parser.add_argument("--all", action="store_true", help="一并输出不可播候选列表以便排查")
    args = parser.parse_args()

    if args.verify_payload:
        passed, report = verify_payload_file(args.verify_payload, timeout=args.timeout)
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if passed else 1

    keyword = args.keyword.strip()
    if not keyword:
        print(json.dumps({"ok": False, "error": "请提供搜索关键词或使用 --verify-payload"}, ensure_ascii=False))
        return 1

    try:
        res = search_music(keyword, max(1, min(args.limit, 20)), args.timeout, args.all)
    except Exception as exc:
        print(json.dumps({"ok": False, "query": keyword, "error": str(exc)}, ensure_ascii=False, indent=2))
        return 1

    if res["candidates"]:
        pick_idx = max(0, min(args.pick, len(res["candidates"]) - 1))
        chosen = res["candidates"][pick_idx]
        payload = build_send_payload(chosen, args.to.strip(), args.appid.strip(), args.idempotency_key.strip())
        res["send_payload"] = payload
        if args.out:
            with open(args.out, "w", encoding="utf-8") as fh:
                json.dump(payload, fh, ensure_ascii=False, indent=2)
                fh.write("\n")
            res["payload_file"] = args.out

    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res["ok"] else 2


if __name__ == "__main__":
    sys.exit(main())
