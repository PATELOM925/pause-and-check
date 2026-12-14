"""Local model discovery, chat and embeddings."""

from __future__ import annotations

import json
import urllib.error
import urllib.request

OLLAMA_URL = "http://127.0.0.1:11434"


def _request(endpoint: str, timeout: float, payload: dict | None = None, base: str = OLLAMA_URL) -> dict | None:
    request = urllib.request.Request(f"{base.rstrip('/')}/api/{endpoint}")
    if payload is not None:
        request.data = json.dumps(payload).encode("utf-8")
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            if response.status >= 400:
                return None
            data = json.loads(response.read().decode("utf-8", errors="replace"))
            return data if isinstance(data, dict) else None
    except urllib.error.HTTPError as error:
        error.close()
        return None
    except (urllib.error.URLError, OSError, ValueError):
        return None


def model_names(tags_list: list | None) -> list[str]:
    names: list[str] = []
    if not isinstance(tags_list, list):
        return names
    for item in tags_list:
        if isinstance(item, str) and item.strip():
            names.append(item.strip())
        elif isinstance(item, dict):
            name = item.get("name") or item.get("model")
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
    return names


def tags(timeout: float = 1.5) -> tuple[bool, list[str]]:
    data = _request("tags", timeout)
    if data is None:
        return False, []
    return True, model_names(data.get("models"))


def chat(payload: dict, timeout: float = 12.0) -> dict | None:
    return _request("chat", timeout, payload)


def embed_texts(
    texts: list[str],
    model: str,
    ollama_url: str = OLLAMA_URL,
    timeout: float = 5.0,
) -> list[list[float]] | None:
    """Call local Ollama /api/embed to embed a batch of strings."""
    if not model or not texts:
        return None
    data = _request("embed", timeout, {"model": model, "input": texts}, ollama_url)
    embeddings = data.get("embeddings") if isinstance(data, dict) else None
    if not isinstance(embeddings, list) or len(embeddings) != len(texts):
        return None
    if not all(isinstance(v, list) and len(v) > 0 for v in embeddings):
        return None
    return embeddings
