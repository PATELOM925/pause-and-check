"""Unit tests for server/local_rag.py and local RAG integration in bridge.py."""

from __future__ import annotations

import json
import urllib.error
import urllib.request
import unittest
from unittest.mock import patch

from server import bridge, local_rag
from tests.py.helpers import FakeHTTPResponse


class LocalRagTests(unittest.TestCase):
    def setUp(self) -> None:
        local_rag.clear_dynamic_index()

    def tearDown(self) -> None:
        local_rag.clear_dynamic_index()

    def test_pick_embed_model_prefers_qwen3_embedding(self) -> None:
        tags = [
            {"name": "qwen2.5:3b"},
            {"name": "nomic-embed-text:latest"},
            {"name": "qwen3-embedding:0.6b"},
        ]
        self.assertEqual(local_rag.pick_embed_model(tags), "qwen3-embedding:0.6b")
        self.assertIsNone(local_rag.pick_embed_model(["qwen2.5:3b", "gemma4:e4b"]))

    def test_lexical_offline_fallback_retrieves_scotiabank_and_friend_money(self) -> None:
        scotia = local_rag.retrieve(
            "Scotiabank security alert: share your PIN or move money now.",
            top_k=2,
            entity="Scotiabank",
            topic="fraud security",
            embed_model=None,
        )
        self.assertEqual(scotia["mode"], "lexical-local")
        self.assertGreaterEqual(len(scotia["hits"]), 1)
        self.assertEqual(scotia["hits"][0]["org"], "Scotiabank")
        self.assertIn("scotiabank.com", scotia["hits"][0]["url"])

        friend = local_rag.retrieve(
            "Hey it is your friend Sam, I lost my wallet and need $300 by e-transfer.",
            top_k=2,
            entity="Friend money request",
            topic="friend emergency money scam",
            embed_model=None,
        )
        self.assertEqual(friend["mode"], "lexical-local")
        self.assertGreaterEqual(len(friend["hits"]), 1)
        self.assertIn("antifraudcentre", friend["hits"][0]["url"])

    def test_ollama_embed_cosine_ranking_with_mocked_embed_api(self) -> None:
        corpus = local_rag.get_corpus()
        scotia_idx = next(i for i, d in enumerate(corpus) if d["org"] == "Scotiabank")

        def fake_urlopen(req, timeout=5.0):
            payload = json.loads(req.data.decode("utf-8"))
            inputs = payload["input"]
            if len(inputs) == len(corpus):
                vecs = [[0.0, 1.0] for _ in corpus]
                vecs[scotia_idx] = [1.0, 0.0]
                return FakeHTTPResponse({"embeddings": vecs})
            return FakeHTTPResponse({"embeddings": [[1.0, 0.0]]})

        with patch("urllib.request.urlopen", side_effect=fake_urlopen):
            res = local_rag.retrieve(
                "Bank text asking for PIN",
                top_k=2,
                entity="",
                embed_model="qwen3-embedding:0.6b",
            )

        self.assertEqual(res["mode"], "ollama-embed")
        self.assertEqual(res["embedModel"], "qwen3-embedding:0.6b")
        self.assertEqual(res["hits"][0]["org"], "Scotiabank")

    def test_embed_fallback_to_lexical_when_ollama_fails(self) -> None:
        with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("down")):
            res = local_rag.retrieve(
                "Scotiabank security alert",
                top_k=2,
                entity="Scotiabank",
                embed_model="qwen3-embedding:0.6b",
            )
        self.assertEqual(res["mode"], "lexical-local")
        self.assertIsNone(res["embedModel"])
        self.assertEqual(res["hits"][0]["org"], "Scotiabank")

    def test_index_verified_sources_only_accepts_accessible_https(self) -> None:
        base_count = local_rag.doc_count()
        added = local_rag.index_verified_sources(
            [
                {
                    "org": "Example Credit Union",
                    "title": "Official Security Policy",
                    "url": "https://example.invalid/security",
                    "summary": "Never share one-time verification codes by phone or text.",
                    "accessible": True,
                },
                {
                    "org": "Bad HTTP",
                    "title": "Insecure",
                    "url": "http://example.invalid/insecure",
                    "summary": "Should not index.",
                    "accessible": True,
                },
                {
                    "org": "Down Site",
                    "title": "Unavailable",
                    "url": "https://example.invalid/down",
                    "summary": "Should not index.",
                    "accessible": False,
                },
            ]
        )
        self.assertEqual(added, 1)
        self.assertEqual(local_rag.doc_count(), base_count + 1)

        res = local_rag.retrieve(
            "Example Credit Union verification code",
            top_k=2,
            entity="Example Credit Union",
        )
        self.assertEqual(res["hits"][0]["org"], "Example Credit Union")
        self.assertEqual(res["hits"][0]["origin"], "web-verified")

    def test_retrieves_linkless_local_guide_without_url(self) -> None:
        res = local_rag.retrieve(
            "Do not tell anyone, keep secret, act now urgent",
            top_k=4,
            entity="",
            embed_model=None,
        )
        local_hits = [h for h in res["hits"] if h["origin"] == "local-guide"]
        self.assertGreaterEqual(len(local_hits), 1)
        self.assertIsNone(local_hits[0]["url"])
        self.assertTrue(local_hits[0]["summary"])


class BridgeRagHealthTest(unittest.TestCase):
    def test_bridge_imports_local_rag(self) -> None:
        self.assertIsNotNone(bridge.local_rag)
        self.assertEqual(
            bridge.local_rag.pick_embed_model(["qwen2.5:3b", "qwen3-embedding:0.6b"]),
            "qwen3-embedding:0.6b",
        )
