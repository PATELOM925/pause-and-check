"""Local speech-to-text integration using whisper.cpp (whisper-server / whisper-cli)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import urllib.error
import urllib.request
import uuid

WHISPER_SERVER_URL = "http://127.0.0.1:8080"
UNAVAILABLE_NOTE = (
    "Local whisper-server/whisper-cli not running; use made-up transcript or type text."
)


def configure_defaults(models: Path) -> None:
    """Use the project-local installation unless the user configured another one."""
    cli = models / "whisper" / "Release" / "whisper-cli.exe"
    model = models / "ggml-base.bin"
    if cli.is_file():
        os.environ.setdefault("WHISPER_CLI", str(cli))
    if model.is_file():
        os.environ.setdefault("WHISPER_MODEL", str(model))


def _cli_ready() -> bool:
    return bool(_find_whisper_cli() and os.path.isfile(os.environ.get("WHISPER_MODEL", "").strip()))


def _find_whisper_cli() -> str | None:
    """Return path to whisper-cli binary if configured or on PATH."""
    env_cli = os.environ.get("WHISPER_CLI", "").strip()
    if env_cli:
        if os.path.isfile(env_cli) and os.access(env_cli, os.X_OK):
            return env_cli
        found = shutil.which(env_cli)
        if found:
            return found
    return shutil.which("whisper-cli")


def _is_server_up(timeout: float = 0.5) -> bool:
    """Check if local whisper-server is listening on 127.0.0.1:8080."""
    try:
        with urllib.request.urlopen(f"{WHISPER_SERVER_URL}/", timeout=timeout) as resp:
            return resp.status < 500
    except urllib.error.HTTPError as exc:
        with exc:
            return exc.code < 500
    except (urllib.error.URLError, OSError, ValueError):
        return False


def get_status() -> dict:
    """Return availability status for local Whisper speech recognition."""
    if _cli_ready() or _is_server_up():
        return {"up": True, "engine": "whisper"}
    return {"up": False, "engine": "unavailable"}


def _encode_multipart(audio_bytes: bytes, filename: str, lang: str) -> tuple[bytes, str]:
    """Build a multipart/form-data body for whisper-server /inference."""
    boundary = f"----PauseAndCheck{uuid.uuid4().hex}"
    crlf = b"\r\n"
    parts = [
        f"--{boundary}".encode("ascii"),
        f'Content-Disposition: form-data; name="file"; filename="{filename}"'.encode("utf-8"),
        b"Content-Type: application/octet-stream",
        b"",
        audio_bytes,
        f"--{boundary}".encode("ascii"),
        b'Content-Disposition: form-data; name="language"',
        b"",
        lang.encode("utf-8"),
        f"--{boundary}".encode("ascii"),
        b'Content-Disposition: form-data; name="response_format"',
        b"",
        b"json",
        f"--{boundary}--".encode("ascii"),
        b"",
    ]
    body = crlf.join(parts)
    content_type = f"multipart/form-data; boundary={boundary}"
    return body, content_type


def _transcribe_via_server(path: str, lang: str, timeout: float = 10.0) -> dict | None:
    """Try transcribing audio via local whisper-server on 127.0.0.1:8080/inference."""
    try:
        with open(path, "rb") as handle:
            audio_bytes = handle.read()
    except OSError:
        return None

    filename = os.path.basename(path) or "audio.wav"
    body, content_type = _encode_multipart(audio_bytes, filename, lang)
    req = urllib.request.Request(
        f"{WHISPER_SERVER_URL}/inference",
        data=body,
        headers={"Content-Type": content_type},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status >= 400:
                return None
            raw = resp.read().decode("utf-8", errors="replace").strip()
    except (urllib.error.URLError, OSError, ValueError):
        return None

    if not raw:
        return {"text": "", "lang": lang, "engine": "whisper"}

    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            text = str(parsed.get("text", "")).strip()
            return {"text": text, "lang": lang, "engine": "whisper"}
    except json.JSONDecodeError:
        pass

    return {"text": raw, "lang": lang, "engine": "whisper"}


def _transcribe_via_cli(path: str, lang: str, timeout: float = 30.0) -> dict | None:
    """Try transcribing audio via local whisper-cli subprocess."""
    cli = _find_whisper_cli()
    model = os.environ.get("WHISPER_MODEL", "").strip()
    if not cli or not model or not os.path.isfile(model) or not os.path.isfile(path):
        return None

    cmd = [cli, "-m", model, "-l", lang, "-f", path, "-nt"]
    try:
        proc = subprocess.run(
            cmd,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None

    if proc.returncode != 0:
        return None

    return {"text": proc.stdout.strip(), "lang": lang, "engine": "whisper"}


def transcribe(path: str, lang: str = "en") -> dict:
    """Transcribe a local audio file using whisper-server, whisper-cli, or graceful fallback."""
    if not path or not isinstance(path, str) or not os.path.isfile(path):
        return {
            "text": "",
            "lang": lang,
            "engine": "unavailable",
            "note": UNAVAILABLE_NOTE,
        }

    if _cli_ready():
        return _transcribe_via_cli(path, lang) or {"text": "", "lang": lang, "engine": "unavailable"}

    server_result = _transcribe_via_server(path, lang)
    if server_result is not None:
        return server_result

    return {
        "text": "",
        "lang": lang,
        "engine": "unavailable",
        "note": UNAVAILABLE_NOTE,
    }
