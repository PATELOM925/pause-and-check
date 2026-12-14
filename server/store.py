"""Small local SQLite store (no Docker, no server) for verified official pages.

Two tables: `verified` caches whether an official URL was reachable (so repeat checks are fast and
work offline), and `docs` keeps verified summaries for local retrieval across restarts.
The file lives in data/ (git-ignored). Override with PAUSE_CHECK_DB. Nothing here ever holds the
user's message: only public page facts.
"""

from __future__ import annotations

import os
import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_lock = threading.Lock()

POSITIVE_TTL = 24 * 3600
NEGATIVE_TTL = 6 * 3600
OFFLINE_TTL = 14 * 24 * 3600  # when the network is off, accept older positive results


def db_path() -> Path:
    return Path(os.environ.get("PAUSE_CHECK_DB") or ROOT / "data" / "rag-cache.db")


@contextmanager
def _connect() -> Iterator[sqlite3.Connection]:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with _lock, closing(sqlite3.connect(path, timeout=5)) as con, con:
        con.execute(
            "CREATE TABLE IF NOT EXISTS verified (url TEXT PRIMARY KEY, accessible INTEGER, status INTEGER,"
            " title TEXT, snippet TEXT, claim TEXT, checked_at REAL)"
        )
        con.execute(
            "CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, org TEXT, title TEXT, url TEXT,"
            " summary TEXT, added_at REAL)"
        )
        yield con


def get_verified(url: str, offline: bool = False) -> dict | None:
    """Return a cached check result, or None when missing or too old."""
    with _connect() as con:
        row = con.execute(
            "SELECT accessible, status, title, snippet, claim, checked_at FROM verified WHERE url=?", (url,)
        ).fetchone()
    if not row:
        return None
    accessible, status, title, snippet, claim, checked_at = row
    age = time.time() - checked_at
    ttl = (OFFLINE_TTL if offline else POSITIVE_TTL) if accessible else NEGATIVE_TTL
    if age > ttl:
        return None
    return {"url": url, "accessible": bool(accessible), "statusCode": status, "title": title, "snippet": snippet,
            "claim": claim or ""}


def put_verified(result: dict) -> None:
    url = result.get("url")
    if not isinstance(url, str) or not url.startswith("https://"):
        return
    with _connect() as con:
        con.execute(
            "INSERT OR REPLACE INTO verified VALUES (?,?,?,?,?,?,?)",
            (
                url,
                1 if result.get("accessible") else 0,
                int(result.get("statusCode") or 0),
                result.get("title", ""),
                result.get("snippet", ""),
                result.get("claim", ""),
                time.time(),
            ),
        )


def load_docs(limit: int = 128) -> list[dict]:
    with _connect() as con:
        rows = con.execute(
            "SELECT id, org, title, url, summary FROM docs ORDER BY added_at DESC LIMIT ?", (limit,)
        ).fetchall()
    return [
        {"id": r[0], "org": r[1], "title": r[2], "url": r[3], "summary": r[4], "keywords": (r[1] or "").lower(),
         "origin": "web-verified"}
        for r in reversed(rows)
    ]


def put_doc(doc: dict) -> None:
    with _connect() as con:
        con.execute(
            "INSERT OR REPLACE INTO docs VALUES (?,?,?,?,?,?)",
            (doc["id"], doc["org"], doc["title"], doc["url"], doc["summary"], time.time()),
        )


def clear() -> None:
    with _connect() as con:
        con.execute("DELETE FROM docs")
        con.execute("DELETE FROM verified")
