"""Unit tests for server/stt_whisper.py."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server import stt_whisper  # noqa: E402


class TestSttWhisper(unittest.TestCase):
    def test_get_status_unavailable(self) -> None:
        with (
            patch.dict(os.environ, {}, clear=True),
            patch("server.stt_whisper.shutil.which", return_value=None),
            patch(
                "server.stt_whisper.urllib.request.urlopen",
                side_effect=urllib.error.URLError("connection refused"),
            ),
        ):
            status = stt_whisper.get_status()
        self.assertIsInstance(status, dict)
        self.assertEqual(set(status.keys()), {"up", "engine"})
        self.assertIs(status["up"], False)
        self.assertEqual(status["engine"], "unavailable")

    def test_get_status_server_up(self) -> None:
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.__enter__.return_value = mock_resp
        mock_resp.__exit__.return_value = False
        with (
            patch.dict(os.environ, {}, clear=True),
            patch("server.stt_whisper.shutil.which", return_value=None),
            patch("server.stt_whisper.urllib.request.urlopen", return_value=mock_resp),
        ):
            status = stt_whisper.get_status()
        self.assertEqual(status, {"up": True, "engine": "whisper"})

    def test_project_whisper_is_ready_by_default_only_with_a_model(self) -> None:
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ, {}, clear=True), \
                patch.object(stt_whisper, "_is_server_up", return_value=False):
            models = Path(folder)
            cli = models / "whisper" / "Release" / "whisper-cli.exe"
            cli.parent.mkdir(parents=True)
            cli.touch(mode=0o755)
            stt_whisper.configure_defaults(models)
            self.assertFalse(stt_whisper.get_status()["up"])
            (models / "ggml-base.bin").touch()
            stt_whisper.configure_defaults(models)
            self.assertTrue(stt_whisper.get_status()["up"])

    def test_get_status_cli_available(self) -> None:
        with (
            tempfile.NamedTemporaryFile() as model,
            patch.dict(os.environ, {"WHISPER_MODEL": model.name}, clear=True),
            patch("server.stt_whisper.shutil.which", return_value="/usr/local/bin/whisper-cli"),
            patch(
                "server.stt_whisper.urllib.request.urlopen",
                side_effect=urllib.error.URLError("connection refused"),
            ),
        ):
            status = stt_whisper.get_status()
        self.assertEqual(status, {"up": True, "engine": "whisper"})

    def test_transcribe_missing_file_returns_unavailable(self) -> None:
        res = stt_whisper.transcribe("/nonexistent/path/audio.wav", lang="gu")
        self.assertEqual(res["text"], "")
        self.assertEqual(res["lang"], "gu")
        self.assertEqual(res["engine"], "unavailable")
        self.assertIn("note", res)

    def test_transcribe_graceful_fallback_when_unavailable(self) -> None:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp.write(b"RIFF0000WAVEfmt ")
            tmp_path = tmp.name
        try:
            with (
                patch.dict(os.environ, {}, clear=True),
                patch("server.stt_whisper.shutil.which", return_value=None),
                patch(
                    "server.stt_whisper.urllib.request.urlopen",
                    side_effect=urllib.error.URLError("connection refused"),
                ),
            ):
                res = stt_whisper.transcribe(tmp_path, lang="ur")
        finally:
            os.unlink(tmp_path)

        self.assertEqual(res["text"], "")
        self.assertEqual(res["lang"], "ur")
        self.assertEqual(res["engine"], "unavailable")
        self.assertTrue(res["note"])

    def test_transcribe_mocked_whisper_server_json(self) -> None:
        captured = {}

        def fake_urlopen(req, timeout=10.0):
            captured["url"] = req.full_url
            captured["method"] = req.get_method()
            captured["content_type"] = req.get_header("Content-type")
            captured["body"] = req.data
            mock_resp = MagicMock()
            mock_resp.status = 200
            mock_resp.read.return_value = json.dumps(
                {"text": " Grandma, it's me. I need bail money. "}
            ).encode("utf-8")
            mock_resp.__enter__.return_value = mock_resp
            mock_resp.__exit__.return_value = False
            return mock_resp

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
            tmp.write(b"RIFFFAKEWAVDATA")
            tmp_path = tmp.name
        try:
            with patch("server.stt_whisper.urllib.request.urlopen", side_effect=fake_urlopen):
                res = stt_whisper.transcribe(tmp_path, lang="en")
        finally:
            os.unlink(tmp_path)

        self.assertEqual(captured["url"], "http://127.0.0.1:8080/inference")
        self.assertEqual(captured["method"], "POST")
        self.assertIn("multipart/form-data", captured["content_type"])
        self.assertIn(b"RIFFFAKEWAVDATA", captured["body"])
        self.assertIn(b'name="language"', captured["body"])
        self.assertIn(b"en", captured["body"])
        self.assertEqual(
            res,
            {
                "text": "Grandma, it's me. I need bail money.",
                "lang": "en",
                "engine": "whisper",
            },
        )

    def test_transcribe_mocked_cli_fallback(self) -> None:
        with (
            tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as wav_tmp,
            tempfile.NamedTemporaryFile(suffix=".bin", delete=False) as model_tmp,
        ):
            wav_tmp.write(b"RIFFFAKEWAV")
            wav_path = wav_tmp.name
            model_path = model_tmp.name

        try:
            mock_proc = MagicMock(returncode=0, stdout="  IRCC call transcript  \n")
            with (
                patch.dict(os.environ, {"WHISPER_MODEL": model_path}, clear=True),
                patch("server.stt_whisper.shutil.which", return_value="/usr/bin/whisper-cli"),
                patch(
                    "server.stt_whisper.urllib.request.urlopen",
                    side_effect=urllib.error.URLError("down"),
                ),
                patch("server.stt_whisper.subprocess.run", return_value=mock_proc) as run_mock,
            ):
                res = stt_whisper.transcribe(wav_path, lang="hi")
        finally:
            os.unlink(wav_path)
            os.unlink(model_path)

        self.assertEqual(res, {"text": "IRCC call transcript", "lang": "hi", "engine": "whisper"})
        called_cmd = run_mock.call_args[0][0]
        self.assertIn("-l", called_cmd)
        self.assertIn("hi", called_cmd)
        self.assertIn("-f", called_cmd)
        self.assertIn(wav_path, called_cmd)
        self.assertIn("-nt", called_cmd)


if __name__ == "__main__":
    unittest.main()
