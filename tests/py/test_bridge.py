"""Unit and integration tests for server/bridge.py."""

from __future__ import annotations

import json
from pathlib import Path
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

from server import assessment, bridge
from tests.py.helpers import BridgeTestCase, FakeHTTPResponse


class BridgeSecurityAndHelpersTest(unittest.TestCase):
    def test_start_reuses_running_ollama(self) -> None:
        with patch.object(bridge.ollama, "tags", return_value=(True, ["qwen3:0.6b"])), \
                patch.object(bridge.subprocess, "Popen") as launch:
            self.assertTrue(bridge.ensure_ollama())
            launch.assert_not_called()

    def test_start_when_ollama_is_down(self) -> None:
        with patch.object(bridge, "_ollama_process", None), \
                patch.object(bridge.ollama, "tags", side_effect=[(False, []), (True, ["qwen3:0.6b"])]), \
                patch.object(bridge.shutil, "which", return_value="ollama"), \
                patch.object(bridge.subprocess, "Popen") as launch:
            self.assertTrue(bridge.ensure_ollama())
            self.assertEqual(launch.call_args.args[0], ["ollama", "serve"])
            self.assertEqual(launch.call_args.kwargs["env"]["OLLAMA_HOST"], "127.0.0.1:11434")
            self.assertEqual(launch.call_args.kwargs["env"]["OLLAMA_NO_CLOUD"], "1")

    def test_binds_strictly_to_localhost(self) -> None:
        self.assertEqual(bridge.HOST, "127.0.0.1")
        src = Path(bridge.__file__).read_text(encoding="utf-8")
        self.assertNotIn("0." + "0.0.0", src)

    def test_pick_models_prefers_small_text_and_vision(self) -> None:
        text_m, vision_m = assessment.pick_models(["gemma4:e4b", "qwen3:1.7b", "qwen3:0.6b", "qwen3-vl:2b-instruct"])
        self.assertEqual(text_m, "qwen3:0.6b")
        self.assertEqual(vision_m, "qwen3-vl:2b-instruct")

        text_m2, vision_m2 = assessment.pick_models([{"name": "nomic-embed-text"}, {"name": "qwen2.5:3b"}])
        self.assertEqual(text_m2, "qwen2.5:3b")
        self.assertIsNone(vision_m2)

        self.assertEqual(assessment.pick_models([]), (None, None))

    def test_validate_extra_signs_filters_invalid_and_non_verbatim(self) -> None:
        msg = "Urgent: pay $240 via example.invalid/pay or face arrest."
        raw = {
            "level": "safe",
            "extraSigns": [
                {"id": "safe", "evidence": ["Urgent"]},
                {"id": "unknown-sign", "evidence": ["pay $240"]},
                {"id": "link", "evidence": ["not in message"]},
                {"id": "urgency", "evidence": ["Urgent"]},
                {"id": "threat", "evidence": ["arrest", "fabricated phrase"]},
                {"id": "unusual-payment", "evidence": ["pay $240"]},
            ],
        }
        valid = assessment.validate_extra_signs(raw, msg, existing_signs=["urgency"])
        self.assertEqual(
            valid,
            [
                {"id": "threat", "evidence": ["arrest"]},
                {"id": "unusual-payment", "evidence": ["pay $240"]},
            ],
        )

    def test_validate_extra_signs_handles_broken_and_hostile_inputs(self) -> None:
        msg = "Hello, call 555-0100."
        for bad in (None, 42, [], "not json {", '{"level": "safe"}', {"extraSigns": "all"}, {"extraSigns": [None, 5]}):
            self.assertEqual(assessment.validate_extra_signs(bad, msg), [])

    def test_build_ollama_payload_caps_text_and_sets_schema(self) -> None:
        long_text = "a" * 5000
        payload = assessment.build_ollama_payload("qwen3:0.6b", long_text, "en", ["urgency"])
        self.assertEqual(payload["model"], "qwen3:0.6b")
        self.assertFalse(payload["stream"])
        self.assertEqual(payload["options"]["temperature"], 0)
        self.assertEqual(payload["format"], assessment.EXPLAIN_JSON_SCHEMA)
        user_data = json.loads(payload["messages"][1]["content"])
        self.assertEqual(len(user_data["untrustedMessage"]), assessment.MAX_EXPLAIN_CHARS)
        self.assertEqual(user_data["existingSigns"], ["urgency"])

    def test_validate_phase2_notes_and_retrieved_context(self) -> None:
        ctx = [{"org": "Scotiabank", "title": "Security", "summary": "Never asks for PIN by phone."}]
        payload = assessment.build_ollama_payload("qwen3:0.6b", "Scotiabank PIN", "en", ["urgency"], None, ctx)
        user_data = json.loads(payload["messages"][1]["content"])
        self.assertEqual(user_data["retrievedContext"], ctx)

        reasoning, suggestions = assessment.validate_phase2_notes({
            "reasoning": "Asks for your PIN urgently, which Scotiabank guidance warns against.",
            "suggestions": ["Call the number on your bank card.", "This message is safe to answer.", "Do not share your PIN."],
        })
        self.assertIn("Scotiabank", reasoning)
        self.assertEqual(suggestions, ["Call the number on your bank card.", "Do not share your PIN."])

        bad_r, bad_s = assessment.validate_phase2_notes({"reasoning": "This message is safe.", "suggestions": []})
        self.assertIsNone(bad_r)
        self.assertEqual(bad_s, [])


class BridgeLiveServerTest(BridgeTestCase):
    def _get(self, path: str) -> tuple[int, str, bytes]:
        req = urllib.request.Request(f"{self.base_url}{path}", method="GET")
        try:
            with urllib.request.urlopen(req, timeout=3) as resp:
                return resp.status, resp.headers.get("Content-Type", ""), resp.read()
        except urllib.error.HTTPError as exc:
            with exc:
                return exc.code, exc.headers.get("Content-Type", ""), exc.read()

    def test_offline_fallback_keeps_guidance_without_unverified_links(self) -> None:
        hit = {"url": "https://example.invalid/", "summary": "Check independently."}
        with patch.object(bridge.ollama, "tags", return_value=(False, [])), \
                patch.object(bridge.local_rag, "retrieve", return_value={"hits": [hit]}):
            status, data = self._post_json("/api/explain", {"text": "Made-up notice"})
        self.assertEqual(status, 200)
        self.assertEqual(data["rag"]["hits"], [{**hit, "url": None}])

    def test_post_origin_and_json_requirements(self) -> None:
        for route in ("explain", "read-file", "translate", "tts", "transcribe", "ollama/start"):
            with self.subTest(route=route):
                req = urllib.request.Request(self.base_url + "/api/" + route, data=b"{}",
                                             headers={"Origin": "https://example.invalid"})
                with self.assertRaises(urllib.error.HTTPError) as failure:
                    urllib.request.urlopen(req, timeout=3)
                with failure.exception as error:
                    self.assertEqual(error.code, 403)
        req = urllib.request.Request(self.base_url + "/api/explain", data=b"{}",
                                     headers={"Origin": self.base_url, "Content-Type": "text/plain"})
        with self.assertRaises(urllib.error.HTTPError) as failure:
            urllib.request.urlopen(req, timeout=3)
        with failure.exception as error:
            self.assertEqual(error.code, 415)
        req.add_header("Content-Type", "application/json; charset=utf-8")
        with urllib.request.urlopen(req, timeout=3) as response:
            self.assertEqual(response.status, 200)

    def test_serves_static_files_and_blocks_traversal(self) -> None:
        status, ctype, body = self._get("/data/signs.json")
        self.assertEqual(status, 200)
        self.assertIn("application/json", ctype)
        signs = json.loads(body.decode("utf-8"))
        self.assertIn("urgency", signs)

        js_status, js_ctype, _ = self._get("/js/engine/check.js")
        self.assertEqual(js_status, 200)
        self.assertIn("text/javascript", js_ctype)

        if (bridge.APP_DIR / "index.html").is_file():
            idx_status, idx_ctype, _ = self._get("/")
            self.assertEqual(idx_status, 200)
            self.assertIn("text/html", idx_ctype)

        trav_status, _, _ = self._get("/../server/bridge.py")
        self.assertIn(trav_status, (403, 404))

    def test_translate_uses_installed_model_only(self) -> None:
        data = {"sourceLanguage": "hi", "targetLanguage": "en", "text": "test"}
        with patch.object(bridge.ollama, "tags") as tags, patch.object(bridge.ollama, "chat") as chat:
            tags.return_value = (True, ["remote:cloud"])
            with self.assertRaises(urllib.error.HTTPError) as error:
                self._post_json("/api/translate", data)
            with error.exception:
                self.assertEqual(error.exception.code, 503)
            chat.assert_not_called()

            tags.return_value = (True, ["qwen2.5:3b"])
            chat.return_value = {"message": {"content": "Translated example"}}
            self.assertEqual(self._post_json("/api/translate", data), (200, {"translation": "Translated example"}))
            self.assertEqual(chat.call_args.args[0]["model"], "qwen2.5:3b")
            chat.return_value = None
            self.assertEqual(self._post_json("/api/translate", data)[1], {"translation": None})

    def test_health_with_mocked_ollama_up_and_down(self) -> None:
        tags_resp = FakeHTTPResponse({"models": [{"name": "qwen2.5:3b"}, {"name": "qwen3-vl:2b-instruct"}]})
        real_urlopen = urllib.request.urlopen

        def fake_up(req, timeout=1.5):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(f"{self.base_url}/"):
                return real_urlopen(req, timeout=timeout)
            if url.endswith("/api/tags"):
                return tags_resp
            raise urllib.error.URLError("unexpected URL")

        with patch("urllib.request.urlopen", side_effect=fake_up):
            status, _, raw = self._get("/api/health")
        self.assertEqual(status, 200)
        data = json.loads(raw.decode("utf-8"))
        self.assertTrue(data["ok"])
        self.assertTrue(data["rules"])
        self.assertTrue(data["ollama"]["up"])
        self.assertEqual(data["ollama"]["textModel"], "qwen2.5:3b")
        self.assertEqual(data["ollama"]["visionModel"], "qwen3-vl:2b-instruct")

        def fake_down(req, timeout=1.5):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(f"{self.base_url}/"):
                return real_urlopen(req, timeout=timeout)
            raise urllib.error.URLError("offline")

        with patch("urllib.request.urlopen", side_effect=fake_down):
            status2, _, raw2 = self._get("/api/health")
        self.assertEqual(status2, 200)
        data2 = json.loads(raw2.decode("utf-8"))
        self.assertTrue(data2["ok"])
        self.assertFalse(data2["ollama"]["up"])

    def test_transcribe_deletes_temp_file_after_use(self) -> None:
        seen_paths: list[str] = []

        def fake_transcribe(path: str, lang: str = "en") -> dict:
            seen_paths.append(path)
            self.assertTrue(Path(path).is_file())
            return {"text": "test transcript", "lang": lang, "engine": "whisper"}

        req = urllib.request.Request(
            f"{self.base_url}/api/transcribe?lang=en",
            data=b"RIFF0000WAVEfmt ",
            headers={"Content-Type": "audio/wav"},
            method="POST",
        )
        with patch.object(bridge.stt_whisper, "transcribe", side_effect=fake_transcribe):
            with urllib.request.urlopen(req, timeout=3) as resp:
                self.assertEqual(resp.status, 200)
                out = json.loads(resp.read().decode("utf-8"))

        self.assertEqual(out["text"], "test transcript")
        self.assertEqual(len(seen_paths), 1)
        self.assertFalse(Path(seen_paths[0]).exists())

    def test_explain_with_mocked_ollama(self) -> None:
        tags_resp = FakeHTTPResponse({"models": [{"name": "qwen3:0.6b"}]})
        chat_resp = FakeHTTPResponse(
            {
                "message": {
                    "content": json.dumps(
                        {
                            "extraSigns": [
                                {"id": "link", "evidence": ["example.invalid/pay", "fake hallucination"]},
                                {"id": "safe", "evidence": ["IRCC"]},
                            ]
                        }
                    )
                }
            }
        )

        real_urlopen = urllib.request.urlopen

        def fake_urlopen(req, timeout=1.5):
            url = req.full_url if hasattr(req, "full_url") else str(req)
            if url.startswith(f"{self.base_url}/"):
                return real_urlopen(req, timeout=timeout)
            if url.endswith("/api/tags"):
                return tags_resp
            if url.endswith("/api/chat"):
                return chat_resp
            raise urllib.error.URLError("unexpected URL")

        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            status, data = self._post_json(
                "/api/explain",
                {"text": "IRCC notice: visit example.invalid/pay", "lang": "en", "signs": ["impersonates-government"]},
            )
        self.assertEqual(status, 200)
        self.assertEqual(data["model"], "qwen3:0.6b")
        self.assertEqual(data["extraSigns"], [{"id": "link", "evidence": ["example.invalid/pay"]}])


if __name__ == "__main__":
    unittest.main()
