"""Local HTTP bridge server for Pause and Check.

Serves static files from app/ and assets/, and proxies optional local AI
requests to Ollama (127.0.0.1:11434) and local Whisper speech recognition.
"""

from __future__ import annotations

import base64
import email.parser
import email.policy
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import sys
import shutil
import subprocess
import threading
import time
import tempfile
import urllib.parse

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server import assessment, local_rag, ollama_client as ollama

try:
    from server import stt_whisper
except ImportError:
    stt_whisper = None

try:
    from server import tts_local
except ImportError:
    tts_local = None

try:
    from server import file_reader
except ImportError:
    file_reader = None

HOST = "127.0.0.1"
PORT = int(os.environ.get("PORT", "8787"))

APP_DIR = ROOT / "app"
ASSETS_DIR = ROOT / "assets"

MAX_BODY_BYTES = 16 * 1024 * 1024

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".webm": "audio/webm",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
}

_ollama_start_lock = threading.Lock()
_ollama_process = None


def ensure_ollama() -> bool:
    """Reuse an existing service, or start the installed binary on loopback only."""
    global _ollama_process
    with _ollama_start_lock:
        if ollama.tags()[0]:
            return True
        if _ollama_process is None or _ollama_process.poll() is not None:
            executable = shutil.which("ollama")
            if not executable and os.name == "nt" and os.getenv("LOCALAPPDATA"):
                candidate = Path(os.environ["LOCALAPPDATA"]) / "Programs" / "Ollama" / "ollama.exe"
                if candidate.is_file():
                    executable = str(candidate)
            if not executable:
                return False
            try:
                _ollama_process = subprocess.Popen(
                    [executable, "serve"],
                    env={**os.environ, "OLLAMA_HOST": "127.0.0.1:11434", "OLLAMA_NO_CLOUD": "1"},
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except OSError:
                return False
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            if ollama.tags(timeout=0.5)[0]:
                return True
            if _ollama_process.poll() is not None:
                break
            time.sleep(0.25)
        return False


def _get_whisper_status() -> dict:
    if stt_whisper is not None and hasattr(stt_whisper, "get_status"):
        try:
            status = stt_whisper.get_status()
            if isinstance(status, dict):
                return status
        except Exception:
            pass
    return {"up": False, "engine": "unavailable"}


def _parse_multipart_audio(content_type: str, body: bytes) -> tuple[bytes, str | None, str]:
    header_bytes = f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode("latin-1")
    msg = email.parser.BytesParser(policy=email.policy.default).parsebytes(header_bytes + body)
    audio_bytes = b""
    part_lang: str | None = None
    ext = ".wav"

    if msg.is_multipart():
        for part in msg.iter_parts():
            name = part.get_param("name", header="content-disposition")
            filename = part.get_filename()
            payload = part.get_payload(decode=True) or b""
            if name in ("file", "audio") or filename:
                audio_bytes = payload
                if filename:
                    suffix = Path(filename).suffix.lower()
                    if suffix in (".wav", ".mp3", ".ogg", ".webm", ".m4a", ".flac"):
                        ext = suffix
            elif name == "lang":
                part_lang = payload.decode("utf-8", errors="replace").strip() or None
    return audio_bytes, part_lang, ext


class BridgeHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        pass

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _send_bytes(self, status: int, content_type: str, data: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self) -> bytes | None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return None
        if length < 0 or length > MAX_BODY_BYTES:
            return None
        if length == 0:
            return b""
        return self.rfile.read(length)

    def _read_json_body(self) -> dict | None:
        raw = self._read_body()
        if raw is None:
            return None
        if not raw:
            return {}
        try:
            parsed = json.loads(raw.decode("utf-8"))
            return parsed if isinstance(parsed, dict) else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        req_path = urllib.parse.unquote(parsed.path)

        if req_path == "/api/health":
            self._handle_health()
            return

        if req_path.startswith("/api/"):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            return

        self._serve_static(req_path)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        req_path = urllib.parse.unquote(parsed.path)

        port = self.server.server_port
        origin = self.headers.get("Origin")
        local = {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}
        if origin is not None and (origin not in local or origin != f"http://{self.headers.get('Host')}"):
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Local requests only"})
            return

        if req_path == "/api/ollama/start":
            if not origin or self.headers.get("X-Pause-Check") != "start":
                self._send_json(HTTPStatus.FORBIDDEN, {"up": False})
                return
            self._send_json(HTTPStatus.OK, {"up": ensure_ollama()})
            return
        if req_path == "/api/transcribe":
            self._handle_transcribe(parsed.query)
            return

        handler = {
            "/api/translate": self._handle_translate,
            "/api/explain": self._handle_explain,
            "/api/read-file": self._handle_read_file,
            "/api/tts": self._handle_tts,
        }.get(req_path)
        if handler is None:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
        elif self.headers.get_content_type() != "application/json":
            self._send_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"error": "Expected JSON"})
        else:
            handler()

    def _serve_static(self, req_path: str) -> None:
        if req_path == "/" or req_path == "":
            rel = "index.html"
            base_dir = APP_DIR
        elif req_path.startswith("/assets/"):
            rel = req_path[len("/assets/"):].lstrip("/")
            base_dir = ASSETS_DIR
        else:
            rel = req_path.lstrip("/")
            base_dir = APP_DIR

        if "\x00" in rel:
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden"})
            return

        try:
            base_resolved = base_dir.resolve()
            target = (base_resolved / rel).resolve()
        except OSError:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            return

        if not target.is_relative_to(base_resolved):
            self._send_json(HTTPStatus.FORBIDDEN, {"error": "Forbidden"})
            return

        if not target.is_file():
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            return

        ext = target.suffix.lower()
        mime = MIME_TYPES.get(ext)
        if not mime:
            guessed, _ = mimetypes.guess_type(str(target))
            mime = guessed or "application/octet-stream"

        try:
            data = target.read_bytes()
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Read failed"})
            return

        self._send_bytes(HTTPStatus.OK, mime, data)

    def _handle_health(self) -> None:
        ollama_up, models = ollama.tags(timeout=1.5)
        text_model, vision_model = assessment.pick_models(models)
        embed_model = local_rag.pick_embed_model(models)
        whisper_status = _get_whisper_status()
        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "rules": True,
                "ollama": {
                    "up": ollama_up,
                    "models": models,
                    "textModel": text_model,
                    "visionModel": vision_model,
                    "embedModel": embed_model,
                },
                "rag": {
                    "up": True,
                    "mode": "ollama-embed" if (ollama_up and embed_model) else "lexical-local",
                    "embedModel": embed_model,
                    "docCount": local_rag.doc_count(),
                },
                "whisper": whisper_status,
                "tts": {"engine": "kokoro", "languages": tts_local.languages() if tts_local else []},
            },
        )

    def _handle_tts(self) -> None:
        body = self._read_json_body()
        text = body.get("text") if body else None
        lang = body.get("lang") if body else None
        if not isinstance(text, str) or not isinstance(lang, str) or tts_local is None:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid request"})
            return
        wav = tts_local.synthesize(text, lang)
        if not wav:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Local voice unavailable"})
            return
        self._send_bytes(HTTPStatus.OK, "audio/wav", wav)

    def _handle_translate(self) -> None:
        body = self._read_json_body() or {}
        text = body.get("text")
        source = body.get("sourceLanguage")
        target = body.get("targetLanguage")
        languages = {"en": "English", "hi": "Hindi", "gu": "Gujarati",
                     "ur": "Urdu", "zh": "Simplified Chinese"}
        if (not isinstance(text, str) or not text.strip() or len(text) > 2000
                or not isinstance(source, str) or source not in languages
                or not isinstance(target, str) or target not in languages):
            self._send_json(HTTPStatus.BAD_REQUEST, {"translation": None})
            return

        try:
            value = assessment.translate(text, languages[source], languages[target])
        except LookupError:
            self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"translation": None})
            return
        self._send_json(HTTPStatus.OK, {"translation": value})

    def _handle_explain(self) -> None:
        body = self._read_json_body()
        if body is None:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body"})
            return

        self._send_json(HTTPStatus.OK, assessment.explain(body))

    def _handle_read_file(self) -> None:
        body = self._read_json_body()
        if body is None:
            self._send_json(HTTPStatus.BAD_REQUEST, {"text": "", "error": "Invalid JSON body"})
            return
        name = body.get("name") if isinstance(body.get("name"), str) else ""
        lang = body.get("lang") if isinstance(body.get("lang"), str) else "en"
        raw_b64 = body.get("dataBase64") if isinstance(body.get("dataBase64"), str) else ""
        if file_reader is None:
            self._send_json(HTTPStatus.OK, {"text": "", "error": "File reader is not available"})
            return
        kind = file_reader.file_kind(name)
        if kind is None:
            self._send_json(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, {"text": "", "error": "This file type is not supported"})
            return
        try:
            data = base64.b64decode(raw_b64, validate=True)
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"text": "", "error": "Invalid file data"})
            return
        if not data:
            self._send_json(HTTPStatus.BAD_REQUEST, {"text": "", "error": "No file provided"})
            return
        if len(data) > file_reader.MAX_FILE_BYTES:
            self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"text": "", "error": "The file is too big", "kind": kind})
            return
        if kind == "image" and not name.lower().endswith(".heic"):
            res = assessment.read_image_with_ollama(raw_b64)
            if res.get("text"):
                self._send_json(HTTPStatus.OK, {**res, "kind": kind, "ocr": True})
                return
        self._send_json(HTTPStatus.OK, file_reader.read_file(data, name, lang))

    def _handle_transcribe(self, query: str) -> None:
        params = urllib.parse.parse_qs(query)
        lang = (params.get("lang", [""])[0] or self.headers.get("X-Lang") or "en").strip() or "en"
        content_type = self.headers.get("Content-Type") or ""
        raw_body = self._read_body()
        if raw_body is None:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid request body"})
            return

        ext = ".wav"
        if "multipart/form-data" in content_type.lower():
            audio_bytes, part_lang, ext = _parse_multipart_audio(content_type, raw_body)
            if part_lang:
                lang = part_lang
        else:
            audio_bytes = raw_body
            if "webm" in content_type.lower():
                ext = ".webm"
            elif "ogg" in content_type.lower():
                ext = ".ogg"
            elif "mpeg" in content_type.lower() or "mp3" in content_type.lower():
                ext = ".mp3"

        if not audio_bytes:
            self._send_json(HTTPStatus.BAD_REQUEST, {"text": "", "lang": lang, "engine": "unavailable", "error": "No audio data"})
            return

        if stt_whisper is None or not hasattr(stt_whisper, "transcribe"):
            self._send_json(
                HTTPStatus.OK,
                {"text": "", "lang": lang, "engine": "unavailable"},
            )
            return

        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
                tmp.write(audio_bytes)
                tmp_path = tmp.name

            result = stt_whisper.transcribe(tmp_path, lang)
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

        if isinstance(result, dict):
            out = {
                "text": str(result.get("text", "")),
                "lang": str(result.get("lang", lang)),
                "engine": str(result.get("engine", "whisper")),
            }
            if "note" in result:
                out["note"] = result["note"]
        else:
            out = {"text": str(result or ""), "lang": lang, "engine": "whisper"}
        self._send_json(HTTPStatus.OK, out)


def run_server(host: str = HOST, port: int = PORT) -> None:
    if stt_whisper is not None:
        stt_whisper.configure_defaults(ROOT / "models")
    if file_reader is not None:
        threading.Thread(target=file_reader.prepare, daemon=True).start()
    server = ThreadingHTTPServer((host, port), BridgeHandler)
    print(f"Pause and Check bridge listening on http://{host}:{port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    run_server()
