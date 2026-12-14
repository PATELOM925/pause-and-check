"""Kokoro text-to-speech worker. Runs inside models/kokoro-env, never imported by the bridge.

Protocol on stdin/stdout, one request at a time:
  in : one JSON line {"text": str, "voice": str, "lang": str, "speed": float}
  out: one JSON line {"bytes": N} (or {"error": str}), then N bytes of 16-bit WAV.
Everything the libraries print goes to stderr so stdout stays clean.
"""

from __future__ import annotations

import io
import json
import sys
from pathlib import Path

PROTOCOL_OUT = sys.stdout.buffer
sys.stdout = sys.stderr

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

MODELS = Path(__file__).resolve().parent.parent / "models"


def reply(header: dict, payload: bytes = b"") -> None:
    PROTOCOL_OUT.write(json.dumps(header).encode("utf-8") + b"\n")
    PROTOCOL_OUT.write(payload)
    PROTOCOL_OUT.flush()


def main() -> None:
    speaker = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    reply({"ready": True})
    for line in sys.stdin:
        try:
            req = json.loads(line)
            audio, rate = speaker.create(
                req["text"],
                voice=req["voice"],
                speed=float(req.get("speed", 1.0)),
                lang=req["lang"],
                sentence_pause=0.28,
                clause_pause=0.14,
            )
            buf = io.BytesIO()
            sf.write(buf, np.asarray(audio, dtype=np.float32), rate, format="WAV", subtype="PCM_16")
            data = buf.getvalue()
            reply({"bytes": len(data)}, data)
        except Exception as err:  # keep the worker alive for the next request
            reply({"error": str(err)[:200]})


if __name__ == "__main__":
    main()
