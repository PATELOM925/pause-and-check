"""Tests for server/file_reader.py and the /api/read-file bridge route. Made-up data only."""

from __future__ import annotations

import base64
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

from tests.py.helpers import BridgeTestCase
from server import assessment, file_reader

PLAIN_EML = (
    b"From: Service Canada Team <alerts@example.com>\r\n"
    b"To: you@example.com\r\n"
    b"Subject: Your SIN is blocked\r\n"
    b"Content-Type: text/plain; charset=utf-8\r\n\r\n"
    b"Pay $100 with a gift card today.\r\n"
)

HTML_EML = (
    b"From: \"CRA Desk\" <desk@example.com>\r\n"
    b"Subject: =?utf-8?q?Tax_refund?=\r\n"
    b"MIME-Version: 1.0\r\n"
    b"Content-Type: multipart/mixed; boundary=XX\r\n\r\n"
    b"--XX\r\nContent-Type: text/html; charset=utf-8\r\n\r\n"
    b"<html><head><style>p{}</style></head><body><p>Click <a href='https://example.invalid'>here</a>"
    b" &amp; pay now.</p><img src='https://example.invalid/track.png'><script>alert(1)</script></body></html>\r\n"
    b"--XX\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename=secret.txt\r\n\r\n"
    b"ATTACHMENT TEXT\r\n"
    b"--XX--\r\n"
)


class FileReaderTest(unittest.TestCase):
    def test_file_kind_by_extension(self) -> None:
        self.assertEqual(file_reader.file_kind("note.TXT"), "text")
        self.assertEqual(file_reader.file_kind("a.eml"), "email")
        self.assertEqual(file_reader.file_kind("scan.pdf"), "pdf")
        for name in ("a.png", "a.jpg", "a.JPEG", "a.heic"):
            self.assertEqual(file_reader.file_kind(name), "image")
        for name in ("a.exe", "a.docx", "noext", "", None):
            self.assertIsNone(file_reader.file_kind(name))

    def test_text_is_utf8(self) -> None:
        out = file_reader.read_file("\ufeffनमस्ते 你好".encode("utf-8"), "a.txt")
        self.assertEqual(out["text"], "नमस्ते 你好")
        self.assertFalse(out["ocr"])

    def test_plain_email_shows_sender_name_subject_and_body(self) -> None:
        out = file_reader.read_file(PLAIN_EML, "a.eml")
        self.assertEqual(
            out["text"],
            "From: Service Canada Team\nSubject: Your SIN is blocked\nPay $100 with a gift card today.",
        )
        self.assertNotIn("alerts@example.com", out["text"])

    def test_html_email_strips_tags_and_skips_attachments(self) -> None:
        text = file_reader.read_file(HTML_EML, "a.eml")["text"]
        self.assertIn("From: CRA Desk", text)
        self.assertIn("Subject: Tax refund", text)
        self.assertIn("Click here & pay now.", text)
        for bad in ("<", "alert(1)", "example.invalid", "ATTACHMENT TEXT", "p{}"):
            self.assertNotIn(bad, text)

    def test_broken_email_does_not_raise(self) -> None:
        out = file_reader.read_file(b"\x00\xff garbage", "a.eml")
        self.assertIsInstance(out["text"], str)

    def test_size_cap(self) -> None:
        out = file_reader.read_file(b"x" * (file_reader.MAX_FILE_BYTES + 1), "a.txt")
        self.assertEqual(out["text"], "")
        self.assertIn("too big", out["error"])

    def test_unknown_type_rejected(self) -> None:
        out = file_reader.read_file(b"MZ", "a.exe")
        self.assertEqual(out["text"], "")
        self.assertIn("not supported", out["error"])

    def test_non_mac_returns_error(self) -> None:
        with patch.object(file_reader.sys, "platform", "linux"), \
                patch.object(file_reader, "_run") as run:
            out = file_reader.read_file(b"\x89PNG", "a.png")
            run.assert_not_called()
        self.assertEqual(out["text"], "")
        self.assertIn("Mac", out["error"])

    def test_mac_helper_gets_list_argv_and_temp_file_is_deleted(self) -> None:
        seen = {}

        def fake_run(args, timeout):
            seen["args"], seen["timeout"] = args, timeout
            seen["exists"] = Path(args[1]).exists()
            out = json.dumps({"text": " Pay $100 ", "ocr": True}).encode("utf-8")
            return subprocess.CompletedProcess(args, 0, out, b"")

        with patch.object(file_reader.sys, "platform", "darwin"), \
                patch.object(file_reader, "_helper_command", return_value=["/bin/mac_read"]), \
                patch.object(file_reader, "_run", side_effect=fake_run):
            out = file_reader.read_file(b"%PDF-1.4", "scan.pdf", "zh")

        self.assertEqual(out, {"text": "Pay $100", "ocr": True, "engine": "apple-vision", "kind": "pdf"})
        self.assertIsInstance(seen["args"], list)
        self.assertEqual(seen["args"][0], "/bin/mac_read")
        self.assertEqual(seen["args"][2:], ["pdf", "zh"])
        self.assertTrue(seen["exists"])
        self.assertFalse(Path(seen["args"][1]).exists())
        self.assertEqual(seen["timeout"], file_reader.READ_TIMEOUT_S)

    def test_mac_helper_timeout_and_failure(self) -> None:
        def slow(args, timeout):
            raise subprocess.TimeoutExpired(args, timeout)

        def broken(args, timeout):
            return subprocess.CompletedProcess(args, 1, b"", b"cannot open picture")

        for fake, words in ((slow, "too long"), (broken, "Could not")):
            with patch.object(file_reader.sys, "platform", "darwin"), \
                    patch.object(file_reader, "_helper_command", return_value=["/bin/mac_read"]), \
                    patch.object(file_reader, "_run", side_effect=fake):
                out = file_reader.read_file(b"\x89PNG", "a.png")
            self.assertEqual(out["text"], "")
            self.assertIn(words, out["error"])


class ReadFileRouteTest(BridgeTestCase):
    def _post(self, body: dict) -> tuple[int, dict]:
        req = urllib.request.Request(
            f"{self.base_url}/api/read-file",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            with exc:
                return exc.code, json.loads(exc.read().decode("utf-8"))

    @staticmethod
    def _b64(data: bytes) -> str:
        return base64.b64encode(data).decode("ascii")

    def test_reads_email(self) -> None:
        status, out = self._post({"name": "a.eml", "dataBase64": self._b64(PLAIN_EML)})
        self.assertEqual(status, 200)
        self.assertIn("Subject: Your SIN is blocked", out["text"])
        self.assertEqual(out["kind"], "email")

    def test_unknown_type_rejected(self) -> None:
        status, out = self._post({"name": "a.exe", "dataBase64": self._b64(b"MZ")})
        self.assertEqual(status, 415)
        self.assertEqual(out["text"], "")

    def test_size_cap(self) -> None:
        big = self._b64(b"x" * (file_reader.MAX_FILE_BYTES + 1))
        status, out = self._post({"name": "a.png", "dataBase64": big})
        self.assertEqual(status, 413)
        self.assertIn("too big", out["error"])

    def test_bad_or_empty_data(self) -> None:
        self.assertEqual(self._post({"name": "a.png", "dataBase64": "%%%"})[0], 400)
        self.assertEqual(self._post({"name": "a.png", "dataBase64": ""})[0], 400)

    def test_picture_uses_vision_model_first_then_mac_reader(self) -> None:
        mac = {"text": "Pay $100", "ocr": True, "engine": "apple-vision", "kind": "image"}
        with patch.object(assessment, "read_image_with_ollama", return_value={"text": "", "error": "none"}) as vision, \
                patch.object(file_reader, "read_with_mac", return_value=mac) as reader:
            status, out = self._post({"name": "a.png", "dataBase64": self._b64(b"\x89PNG"), "lang": "en"})
        self.assertEqual(status, 200)
        self.assertEqual(out["text"], "Pay $100")
        vision.assert_called_once()
        reader.assert_called_once()

        with patch.object(assessment, "read_image_with_ollama", return_value={"text": "Gift card", "model": "m"}), \
                patch.object(file_reader, "read_with_mac") as reader:
            _, out = self._post({"name": "a.jpg", "dataBase64": self._b64(b"\xff\xd8")})
        self.assertEqual(out["text"], "Gift card")
        self.assertTrue(out["ocr"])
        reader.assert_not_called()

    def test_non_mac_fallback(self) -> None:
        with patch.object(assessment, "read_image_with_ollama", return_value={"text": ""}), \
                patch.object(file_reader.sys, "platform", "win32"):
            status, out = self._post({"name": "a.heic", "dataBase64": self._b64(b"heic")})
        self.assertEqual(status, 200)
        self.assertEqual(out["text"], "")
        self.assertIn("error", out)


if __name__ == "__main__":
    unittest.main()
