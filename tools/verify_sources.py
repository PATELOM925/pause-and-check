"""Check every curated official page. Run: python tools/verify_sources.py

The runtime already hides pages that fail to load; this tool tells the team which curated pages are
dead (404), slow, or no longer contain a statement like "never" / "will not", so a person can fix the
seed list in server/official_sources.json. It only contacts the public pages listed there, never user text.
"""

from __future__ import annotations

import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from server import web_verify  # noqa: E402

PHRASES = ("never", "will not", "do not ask", "won't", "hang up", "report")


def main() -> int:
    urls: dict[str, str] = {}
    for key, items in web_verify.OFFICIAL_SEED_SOURCES.items():
        for item in items:
            urls.setdefault(item["url"], f"{key}: {item['title']}")
    bad = 0
    for url, label in urls.items():
        req = urllib.request.Request(url, headers={"User-Agent": web_verify.DEFAULT_USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                body = resp.read(300_000).decode("utf-8", "replace")
            text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", body)).lower()
            found = [p for p in PHRASES if p in text]
            status = "ok     " if found else "NO-CLAIM"
            bad += 0 if found else 1
            print(f"{status} {label}  {found[:3]}")
        except urllib.error.HTTPError as err:
            bad += 1
            print(f"HTTP {err.code}  {label}  {url}")
        except OSError as err:
            bad += 1
            print(f"SLOW/ERR {label}  {url}  ({str(err)[:40]})")
    print(f"\n{len(urls) - bad} of {len(urls)} pages ok; {bad} need a human to fix or replace")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
