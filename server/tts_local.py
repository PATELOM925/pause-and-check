"""Local neural read-aloud for the bridge, using Kokoro-82M in a helper process.

The helper runs with models/kokoro-env (it has kokoro-onnx). If that folder or
the model files are missing, available() is False and the app keeps using the
browser voice. Nothing is downloaded or sent anywhere.
"""

from __future__ import annotations

import json
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "models"
WORKER = ROOT / "server" / "tts_worker.py"

# Kokoro has no Gujarati or Urdu voice, so those stay on the browser voice.
VOICES = {
    "en": {"voice": "af_heart", "lang": "en-us", "speed": 0.97},
    "hi": {"voice": "hf_alpha", "lang": "hi", "speed": 0.95},
    "zh": {"voice": "zf_xiaoxiao", "lang": "cmn", "speed": 0.97},
}
MAX_CHARS = 1200

_lock = threading.Lock()
_proc: subprocess.Popen | None = None


def _python() -> Path:
    name = "Scripts/python.exe" if sys.platform == "win32" else "bin/python"
    return MODELS / "kokoro-env" / name


def available() -> bool:
    return all(p.exists() for p in (_python(), MODELS / "kokoro-v1.0.onnx", MODELS / "voices-v1.0.bin"))


def languages() -> list[str]:
    return list(VOICES) if available() else []


def _start() -> subprocess.Popen:
    proc = subprocess.Popen(
        [str(_python()), str(WORKER)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    ready = json.loads(proc.stdout.readline() or b"{}")
    if not ready.get("ready"):
        proc.kill()
        raise RuntimeError("TTS worker did not start")
    return proc


def synthesize(text: str, lang: str) -> bytes | None:
    """Return WAV bytes, or None when this language or setup is unsupported."""
    global _proc
    cfg = VOICES.get(lang)
    text = text.strip()[:MAX_CHARS]
    if cfg is None or not text or not available():
        return None
    request = json.dumps({"text": text, **cfg}).encode("utf-8") + b"\n"
    with _lock:
        for attempt in range(2):
            try:
                if _proc is None or _proc.poll() is not None:
                    _proc = _start()
                _proc.stdin.write(request)
                _proc.stdin.flush()
                header = json.loads(_proc.stdout.readline())
                if "bytes" not in header:
                    return None
                return _proc.stdout.read(int(header["bytes"]))
            except (OSError, ValueError, RuntimeError):
                if _proc is not None:
                    _proc.kill()
                _proc = None
    return None
