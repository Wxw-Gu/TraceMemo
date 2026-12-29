#!/usr/bin/env python3
"""TraceMemo Reader 极速查群/查人/按需下载原图与文件工具。

用法示例:
  python3 scripts/quick_fetch.py --talker "技术交流群" --time "17:44" --type image --download-dir /tmp/tm-media
  python3 scripts/quick_fetch.py --talker "张三" --time "昨天 15:30" --type file --download-dir ./downloads
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


def get_token() -> str:
    token = (
        os.environ.get("TRACEMEMO_API_TOKEN")
        or os.environ.get("WECHATEXPLORER_API_TOKEN")
        or ""
    ).strip()
    if not token:
        raise RuntimeError(
            "未检测到环境变量 TRACEMEMO_API_TOKEN（或 WECHATEXPLORER_API_TOKEN）。"
        )
    return token


def http_get_json(base_url: str, path: str, token: str | None = None, timeout: int = 20) -> Any:
    headers = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(f"{base_url}{path}", headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def download_media(
    root_origin: str,
    media_url: str,
    token: str,
    out_dir: pathlib.Path,
    filename_hint: str,
    quality_original: bool,
    timeout: int = 60,
) -> dict[str, Any]:
    sep = "&" if "?" in media_url else "?"
    full_url = f"{root_origin}{media_url}"
    if quality_original:
        full_url = f"{full_url}{sep}quality=original"
    req = urllib.request.Request(full_url, headers={"Authorization": f"Bearer {token}"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
        headers = {k.lower(): v for k, v in resp.headers.items()}
        ct = headers.get("content-type", "application/octet-stream")
        quality = headers.get("x-tracememo-media-quality")
        safe_name = re.sub(r'[<>:"/\\|?*]', "_", filename_hint).strip() or "media"
        if "." not in pathlib.Path(safe_name).name:
            ext = (
                ".png"
                if "png" in ct
                else ".webp"
                if "webp" in ct
                else ".gif"
                if "gif" in ct
                else ".jpg"
                if "jpeg" in ct or "jpg" in ct
                else ".bin"
            )
            safe_name += ext
        out_dir.mkdir(parents=True, exist_ok=True)
        target = out_dir / safe_name
        if target.exists():
            stem = target.stem
            suffix = target.suffix
            idx = 1
            while (out_dir / f"{stem}_{idx}{suffix}").exists():
                idx += 1
            target = out_dir / f"{stem}_{idx}{suffix}"
        target.write_bytes(data)
        return {
            "downloadedPath": str(target),
            "bytes": len(data),
            "contentType": ct,
            **({"quality": quality} if quality else {}),
        }


def resolve_talker(base_url: str, query: str, token: str) -> tuple[str | None, list[dict[str, str]]]:
    q = query.strip()
    if q == "filehelper" or q.endswith("@chatroom") or q.startswith("wxid_"):
        return q, []

    candidates: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    rooms = http_get_json(base_url, f"/chatroom?keyword={urllib.parse.quote(q)}", token)
    for item in rooms.get("chatrooms", []):
        uid = str(item.get("m_nsUsrName") or "").strip()
        if not uid or uid in seen_ids:
            continue
        seen_ids.add(uid)
        candidates.append(
            {
                "talker": uid,
                "name": str(item.get("m_nsNickName") or ""),
                "type": "group",
            }
        )

    # /resolve 返回单个联系人对象，未命中时返回 404，不能按 { matches: [...] } 解析。
    try:
        resolved = http_get_json(base_url, f"/resolve?q={urllib.parse.quote(q)}", token)
    except urllib.error.HTTPError as err:
        if err.code == 404:
            resolved = None
        else:
            raise

    if isinstance(resolved, dict):
        raw_items = resolved.get("matches") if isinstance(resolved.get("matches"), list) else [resolved]
        for item in raw_items:
            if not isinstance(item, dict):
                continue
            uid = str(item.get("m_nsUsrName") or item.get("username") or "").strip()
            if not uid or uid in seen_ids:
                continue
            seen_ids.add(uid)
            candidates.append(
                {
                    "talker": uid,
                    "name": str(item.get("m_nsNickName") or item.get("remark") or ""),
                    "type": "group" if item.get("type") == "group" else "contact",
                }
            )

    exact_all = [c for c in candidates if c["name"] == q]
    if exact_all:
        return (exact_all[0]["talker"] if len(exact_all) == 1 else None), (candidates if len(exact_all) == 1 else exact_all)
    if len(candidates) == 1:
        return candidates[0]["talker"], candidates
    return None, candidates


def parse_time_query(time_expr: str, local_date_str: str, window_minutes: int) -> tuple[int, int, str]:
    base_date = dt.date.fromisoformat(local_date_str)
    expr = (time_expr or "today").strip()
    lower = expr.lower()

    if lower in ("today", "今天"):
        start_dt = dt.datetime.combine(base_date, dt.time(0, 0, 0))
        end_dt = dt.datetime.combine(base_date, dt.time(23, 59, 59))
        return int(start_dt.timestamp()), int(end_dt.timestamp()), base_date.isoformat()

    if lower in ("yesterday", "昨天"):
        d = base_date - dt.timedelta(days=1)
        start_dt = dt.datetime.combine(d, dt.time(0, 0, 0))
        end_dt = dt.datetime.combine(d, dt.time(23, 59, 59))
        return int(start_dt.timestamp()), int(end_dt.timestamp()), d.isoformat()

    # 匹配: (今天|昨天|YYYY-MM-DD)? HH:MM(-HH:MM)?
    m = re.match(
        r"^(?:(今天|昨天|\d{4}-\d{2}-\d{2})\s+)?(\d{1,2}):(\d{2})(?:\s*[-~到]\s*(\d{1,2}):(\d{2}))?$",
        expr,
    )
    if m:
        date_part, h1, m1, h2, m2 = m.groups()
        target_date = base_date
        if date_part == "昨天":
            target_date = base_date - dt.timedelta(days=1)
        elif date_part and date_part not in ("今天",):
            target_date = dt.date.fromisoformat(date_part)
        t1 = dt.datetime.combine(target_date, dt.time(int(h1), int(m1), 0))
        if h2 is not None and m2 is not None:
            t2 = dt.datetime.combine(target_date, dt.time(int(h2), int(m2), 59))
            return int(t1.timestamp()), int(t2.timestamp()), f"{t1:%Y-%m-%d %H:%M}~{t2:%H:%M}"
        delta = dt.timedelta(minutes=max(1, window_minutes))
        return (
            int((t1 - delta).timestamp()),
            int((t1 + delta).timestamp()),
            f"{t1 - delta:%Y-%m-%d %H:%M}~{t1 + delta:%H:%M}",
        )

    # 纯日期 YYYY-MM-DD
    if re.match(r"^\d{4}-\d{2}-\d{2}$", expr):
        d = dt.date.fromisoformat(expr)
        start_dt = dt.datetime.combine(d, dt.time(0, 0, 0))
        end_dt = dt.datetime.combine(d, dt.time(23, 59, 59))
        return int(start_dt.timestamp()), int(end_dt.timestamp()), expr

    raise ValueError(f"无法识别的时间表达式: {expr}")


def matches_type(msg: dict[str, Any], target_type: str) -> bool:
    if target_type == "all":
        return True
    media = msg.get("media") or {}
    msg_type = str(msg.get("type") or "")
    if target_type == "image":
        return media.get("type") == "image" or msg_type == "图片"
    if target_type == "file":
        return media.get("type") == "file" or (msg.get("contentData") or {}).get("typeVal") == "6"
    if target_type == "voice":
        return msg_type == "语音" or msg.get("voiceDuration") is not None
    if target_type == "text":
        return msg_type in ("普通文本", "引用消息")
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description="TraceMemo Reader 极速检索与取图取文件脚本")
    parser.add_argument("--talker", required=True, help="群名、联系人名、wxid 或 xxx@chatroom")
    parser.add_argument("--time", default="today", help="时间表达式，如 today、yesterday、17:44、昨天 15:30")
    parser.add_argument("--window-minutes", type=int, default=5, help="精确到分钟时的前后扩窗分钟数（默认 5）")
    parser.add_argument("--sender", default="", help="按发送者昵称子串过滤")
    parser.add_argument("--type", default="all", choices=["all", "image", "file", "voice", "text"])
    parser.add_argument("--keyword", default="", help="按正文或文件名关键词过滤")
    parser.add_argument("--limit", type=int, default=20, help="最多返回条数（默认 20）")
    parser.add_argument("--download-dir", default="", help="可选：将命中的图片原图或文件下载到该目录")
    parser.add_argument("--base-url", default="http://127.0.0.1:6131/api/v1", help="TraceMemo API 基址")
    args = parser.parse_args()

    try:
        token = get_token()
        base_url = args.base_url.rstrip("/")
        parsed_root = urllib.parse.urlparse(base_url)
        root_origin = f"{parsed_root.scheme}://{parsed_root.netloc}"

        health = http_get_json(base_url, "/health")
        if not health.get("ready"):
            print(json.dumps({"status": "not_ready", "health": health}, ensure_ascii=False))
            return 2

        current = http_get_json(base_url, "/current_time", token)
        local_date = str(current.get("localDate") or dt.date.today().isoformat())

        talker_id, candidates = resolve_talker(base_url, args.talker, token)
        if not talker_id:
            print(
                json.dumps(
                    {
                        "status": "ambiguous" if candidates else "not_found",
                        "query": args.talker,
                        "candidates": candidates,
                    },
                    ensure_ascii=False,
                    indent=2,
                )
            )
            return 1

        start_ts, end_ts, label = parse_time_query(args.time, local_date, args.window_minutes)
        chatlog = http_get_json(
            base_url,
            f"/chatlog?talker={urllib.parse.quote(talker_id)}&startTime={start_ts}&endTime={end_ts}&limit=1000",
            token,
        )
        messages = chatlog.get("messages", [])

        sender_q = args.sender.strip().lower()
        kw_q = args.keyword.strip().lower()
        matched: list[dict[str, Any]] = []
        for msg in messages:
            if not matches_type(msg, args.type):
                continue
            sender_name = str(msg.get("name") or "")
            if sender_q and sender_q not in sender_name.lower():
                continue
            content_text = str(msg.get("content") or "")
            file_name = str((msg.get("media") or {}).get("fileName") or "")
            if kw_q and kw_q not in content_text.lower() and kw_q not in file_name.lower():
                continue
            matched.append(msg)

        selected = matched[-max(1, args.limit) :]
        out_dir = pathlib.Path(args.download_dir).expanduser().resolve() if args.download_dir else None

        items: list[dict[str, Any]] = []
        for msg in selected:
            media = msg.get("media")
            item: dict[str, Any] = {
                "id": msg.get("id"),
                "datetime": msg.get("datetime"),
                "name": msg.get("name"),
                "type": msg.get("type"),
                "content": (str(msg.get("content") or ""))[:200],
                **({"media": media} if media else {}),
                **({"voiceTranscript": msg.get("voiceTranscript")} if msg.get("voiceTranscript") else {}),
            }
            if out_dir and isinstance(media, dict) and media.get("url"):
                media_type = media.get("type")
                hint = str(media.get("fileName") or f"{msg.get('id') or 'media'}")
                try:
                    dl = download_media(
                        root_origin,
                        media["url"],
                        token,
                        out_dir,
                        hint,
                        quality_original=(media_type == "image"),
                    )
                    item.update(dl)
                except urllib.error.HTTPError as err:
                    item["downloadError"] = f"HTTP {err.code}"
                except Exception as err:
                    item["downloadError"] = str(err)
            items.append(item)

        print(
            json.dumps(
                {
                    "status": "ok",
                    "talker": talker_id,
                    "timeLabel": label,
                    "totalInWindow": len(messages),
                    "matchedCount": len(matched),
                    "items": items,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0
    except Exception as exc:
        print(json.dumps({"status": "error", "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
