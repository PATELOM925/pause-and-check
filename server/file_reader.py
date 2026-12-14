"""Read the words in a made-up file on this laptop.

Text and email files are read with the Python standard library. Pictures and PDFs
use Apple's on-device Vision and PDFKit through server/mac_read.swift (macOS only).
Nothing leaves the laptop. Email attachments and remote content are never opened.
"""

from __future__ import annotations

import email
import email.policy
import html
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parent.parent
SWIFT_SOURCE = ROOT / "server" / "mac_read.swift"
HELPER_BINARY = ROOT / "models" / "mac_read"

MAX_FILE_BYTES = 10 * 1024 * 1024
READ_TIMEOUT_S = 20
COMPILE_TIMEOUT_S = 180

KINDS = {
    ".txt": "text",
    ".eml": "email",
    ".pdf": "pdf",
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".heic": "image",
}

_compile_lock = threading.Lock()


def file_kind(name: str) -> str | None:
    return KINDS.get(Path(name or "").suffix.lower())


def decode_text(data: bytes) -> str:
    return data.decode("utf-8-sig", errors="replace").strip()


def _strip_tags(markup: str) -> str:
    markup = re.sub(r"(?is)<(script|style|head)\b.*?</\1\s*>", " ", markup)
    markup = re.sub(r"(?i)<br\s*/?>|</p\s*>|</div\s*>", "\n", markup)
    text = html.unescape(re.sub(r"(?s)<[^>]*>", " ", markup))
    lines = (re.sub(r"[ \t\r\f\v]+", " ", line).strip() for line in text.split("\n"))
    return "\n".join(line for line in lines if line)


def read_email(data: bytes) -> str:
    msg = email.message_from_bytes(data, policy=email.policy.default)
    subject = str(msg.get("Subject", "") or "").strip()
    sender = msg.get("From")
    name = ""
    if sender is not None:
        addresses = getattr(sender, "addresses", ())
        name = addresses[0].display_name.strip() if addresses else str(sender).strip()

    body = ""
    part = msg.get_body(preferencelist=("plain",))
    if part is not None:
        body = part.get_content().strip()
    if not body:
        part = msg.get_body(preferencelist=("html",))
        if part is not None:
            body = _strip_tags(part.get_content())

    head = [f"From: {name}" if name else "", f"Subject: {subject}" if subject else ""]
    return "\n".join(line for line in [*head, body] if line).strip()


def _run(args: list[str], timeout: float) -> subprocess.CompletedProcess:
    return subprocess.run(args, capture_output=True, timeout=timeout, check=False)


def _helper_command() -> list[str] | None:
    with _compile_lock:
        if HELPER_BINARY.exists() and HELPER_BINARY.stat().st_mtime >= SWIFT_SOURCE.stat().st_mtime:
            return [str(HELPER_BINARY)]
        swiftc = shutil.which("swiftc")
        if swiftc:
            HELPER_BINARY.parent.mkdir(parents=True, exist_ok=True)
            tmp = HELPER_BINARY.with_suffix(".tmp")
            try:
                done = _run([swiftc, "-O", str(SWIFT_SOURCE), "-o", str(tmp)], COMPILE_TIMEOUT_S)
                if done.returncode == 0:
                    os.replace(tmp, HELPER_BINARY)
                    return [str(HELPER_BINARY)]
            except (OSError, subprocess.TimeoutExpired):
                pass
            finally:
                tmp.unlink(missing_ok=True)
        swift = shutil.which("swift")
        return [swift, str(SWIFT_SOURCE)] if swift else None


def prepare() -> None:
    if sys.platform == "darwin":
        _helper_command()


def read_with_mac(data: bytes, suffix: str, kind: str, lang: str) -> dict:
    if sys.platform != "darwin":
        return {"text": "", "error": "This reader works only on a Mac"}
    command = _helper_command()
    if not command:
        return {"text": "", "error": "Swift is not available"}

    fd, path = tempfile.mkstemp(suffix=suffix)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        done = _run([*command, path, kind, "zh" if lang == "zh" else "en"], READ_TIMEOUT_S)
        if done.returncode != 0:
            return {"text": "", "error": "Could not read the file"}
        out = json.loads(done.stdout.decode("utf-8"))
        return {"text": str(out.get("text", "")).strip(), "ocr": bool(out.get("ocr")), "engine": "apple-vision"}
    except subprocess.TimeoutExpired:
        return {"text": "", "error": "Reading the file took too long"}
    except (OSError, ValueError, AttributeError):
        return {"text": "", "error": "Could not read the file"}
    finally:
        Path(path).unlink(missing_ok=True)


def read_file(data: bytes, name: str, lang: str = "en") -> dict:
    kind = file_kind(name)
    if kind is None:
        return {"text": "", "error": "This file type is not supported"}
    if len(data) > MAX_FILE_BYTES:
        return {"text": "", "error": "The file is too big", "kind": kind}
    if kind == "text":
        result = {"text": decode_text(data), "ocr": False, "engine": "text"}
    elif kind == "email":
        try:
            result = {"text": read_email(data), "ocr": False, "engine": "email"}
        except Exception:
            result = {"text": "", "error": "Could not read the email"}
    else:
        result = read_with_mac(data, Path(name).suffix.lower(), kind, lang)
    return {**result, "kind": kind}
