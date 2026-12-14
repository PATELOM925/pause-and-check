"""100% local Retrieval-Augmented Generation (RAG) retriever for Pause and Check.

Indexes official Canadian bank, telecom, government, and friend/family scam
guidance locally in memory. When local Ollama has an embedding model such as
qwen3-embedding:0.6b running on 127.0.0.1:11434, uses dense vector cosine
similarity via /api/embed; otherwise falls back seamlessly to pure-Python
token/IDF lexical retrieval so RAG works completely offline.
"""

from __future__ import annotations

import hashlib
import math
import re
import threading

from server import ollama_client as ollama, web_verify

EMBED_MODEL_PREFERENCE = (
    "qwen3-embedding:0.6b",
    "nomic-embed-text",
    "mxbai-embed-large",
    "all-minilm",
)
MAX_DYNAMIC_DOCS = 128

_TOKEN_RE = re.compile(r"[a-z0-9\u0900-\u097f\u0a80-\u0aff\u0600-\u06ff\u4e00-\u9fff]+", re.IGNORECASE)
_STOPWORDS = frozenset({
    "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has",
    "in", "is", "it", "of", "on", "or", "that", "the", "this", "to", "will",
    "with", "you", "your", "me", "my", "please", "now", "can", "do", "not",
})

_LOCK = threading.Lock()
_DYNAMIC_DOCS: list[dict[str, str]] = []
_EMBED_CACHE: dict[tuple[str, str], list[float]] = {}


def _tokenize(text: str) -> list[str]:
    if not isinstance(text, str):
        return []
    return [
        tok.lower()
        for tok in _TOKEN_RE.findall(text)
        if len(tok) > 1 and tok.lower() not in _STOPWORDS
    ]


def _doc_key(doc: dict[str, str]) -> str:
    basis = f"{doc.get('org', '')}|{doc.get('url', '')}|{doc.get('summary', '')}"
    return hashlib.sha1(basis.encode("utf-8")).hexdigest()[:16]


LOCAL_GUIDANCE_DOCS: list[dict[str, str]] = [
    {
        "org": "Pause and Check Local Guide",
        "title": "Friend or relative asking for urgent money",
        "url": "",
        "keywords": "friend money request etransfer e-transfer loan stranded urgent cash family",
        "summary": (
            "If a friend or relative suddenly messages asking for an e-Transfer, cash, or gift card "
            "and tells you not to tell anyone, pause. Accounts get hacked and voices can be mimicked. "
            "Call them back on a phone number you already saved before sending anything."
        ),
    },
    {
        "org": "Pause and Check Local Guide",
        "title": "Grandparent or family emergency bail pressure",
        "url": "",
        "keywords": "family emergency scam grandma grandpa bail courier cash accident mom dad",
        "summary": (
            "Scammers pretend a grandchild or loved one is in trouble, arrested, or in an accident "
            "to rush you into handing cash to a courier or buying gift cards. Real police and courts "
            "do not collect bail this way. Hang up and call a trusted family member first."
        ),
    },
    {
        "org": "Pause and Check Local Guide",
        "title": "Secrecy and do-not-tell-anyone pressure",
        "url": "",
        "keywords": "secrecy do not tell anyone keep secret private urgent act now",
        "summary": (
            "Being told to keep a payment secret or not call the real office is a classic pressure "
            "tactic designed to stop someone you trust from helping you spot a scam."
        ),
    },
    {
        "org": "Pause and Check Local Guide",
        "title": "Utility disconnect or bank safe-account demands",
        "url": "",
        "keywords": "hydro disconnect electricity bank safe account pin password verification code",
        "summary": (
            "No real bank, government agency, or utility company asks you to move money to a safe "
            "account, pay by gift card or crypto, or read back a one-time security code."
        ),
    },
]


def _build_seed_docs() -> list[dict[str, str]]:
    docs: list[dict[str, str]] = []
    seen: set[tuple[str, str, str]] = set()
    seeds = getattr(web_verify, "OFFICIAL_SEED_SOURCES", {})
    for topic_key, entries in seeds.items():
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            url = str(entry.get("url", "")).strip()
            org = str(entry.get("org", "")).strip()
            title = str(entry.get("title", "")).strip()
            summary = str(entry.get("summary", "")).strip()
            if not (url and org and summary):
                continue
            dedup = (org.lower(), url, title.lower())
            if dedup in seen:
                continue
            seen.add(dedup)
            docs.append({
                "id": _doc_key({"org": org, "url": url, "summary": summary}),
                "org": org,
                "title": title or org,
                "url": url,
                "summary": summary,
                "keywords": str(topic_key),
                "origin": "seed",
            })
    for entry in LOCAL_GUIDANCE_DOCS:
        org = entry["org"].strip()
        title = entry["title"].strip()
        summary = entry["summary"].strip()
        url = entry.get("url", "").strip()
        dedup = (org.lower(), url, title.lower())
        if dedup in seen:
            continue
        seen.add(dedup)
        docs.append({
            "id": _doc_key({"org": org, "url": url, "summary": summary}),
            "org": org,
            "title": title,
            "url": url,
            "summary": summary,
            "keywords": entry.get("keywords", ""),
            "origin": "local-guide",
        })
    return docs


_SEED_DOCS = _build_seed_docs()


try:
    from server import store as _store
except ImportError:  # pragma: no cover
    _store = None


def _restore_saved_docs() -> None:
    """Reload verified pages saved by an earlier run so retrieval works offline after a restart."""
    if _store is None:
        return
    try:
        saved = _store.load_docs(MAX_DYNAMIC_DOCS)
    except Exception:
        return
    seed_urls = {d["url"] for d in _SEED_DOCS}
    with _LOCK:
        have = {d["url"] for d in _DYNAMIC_DOCS}
        for doc in saved:
            if doc["url"] not in seed_urls and doc["url"] not in have:
                _DYNAMIC_DOCS.append(doc)


_restore_saved_docs()


def get_corpus() -> list[dict[str, str]]:
    """Return the combined seed + dynamically verified local RAG corpus."""
    with _LOCK:
        return [*_SEED_DOCS, *_DYNAMIC_DOCS]


def doc_count() -> int:
    with _LOCK:
        return len(_SEED_DOCS) + len(_DYNAMIC_DOCS)


def index_verified_sources(sources: list[dict] | None) -> int:
    """Add newly verified HTTPS sources into the in-memory local RAG index."""
    if not isinstance(sources, list):
        return 0
    added = 0
    with _LOCK:
        existing_urls = {d["url"] for d in _SEED_DOCS} | {d["url"] for d in _DYNAMIC_DOCS}
        for item in sources:
            if not isinstance(item, dict) or item.get("accessible") is not True:
                continue
            url = str(item.get("url", "")).strip()
            org = str(item.get("org", "")).strip()
            title = str(item.get("title", "")).strip()
            summary = str(item.get("summary", "")).strip()
            if not (url.startswith("https://") and org and summary):
                continue
            if url in existing_urls:
                continue
            existing_urls.add(url)
            if len(_DYNAMIC_DOCS) >= MAX_DYNAMIC_DOCS:
                _DYNAMIC_DOCS.pop(0)
            _DYNAMIC_DOCS.append({
                "id": _doc_key({"org": org, "url": url, "summary": summary}),
                "org": org,
                "title": title or org,
                "url": url,
                "summary": summary,
                "keywords": org.lower(),
                "origin": "web-verified",
            })
            added += 1
            if _store is not None:
                try:
                    _store.put_doc(_DYNAMIC_DOCS[-1])
                except Exception:
                    pass
    return added


def clear_dynamic_index() -> None:
    """Reset dynamically indexed documents and embedding cache (for tests)."""
    with _LOCK:
        _DYNAMIC_DOCS.clear()
        _EMBED_CACHE.clear()
    if _store is not None:
        try:
            _store.clear()
        except Exception:
            pass


def pick_embed_model(tags_list: list | None) -> str | None:
    """Choose the best installed local embedding model from Ollama tags."""
    if not isinstance(tags_list, list):
        return None
    names: list[str] = []
    for item in tags_list:
        if isinstance(item, str) and item.strip():
            names.append(item.strip())
        elif isinstance(item, dict):
            name = item.get("name") or item.get("model")
            if isinstance(name, str) and name.strip():
                names.append(name.strip())
    if not names:
        return None

    lower_to_orig = {n.lower(): n for n in names}
    for cand in EMBED_MODEL_PREFERENCE:
        if cand in lower_to_orig:
            return lower_to_orig[cand]
        for low, orig in lower_to_orig.items():
            if low.startswith(f"{cand}:"):
                return orig
    for n in names:
        if "embed" in n.lower():
            return n
    return None


def cosine_similarity(vec_a: list[float], vec_b: list[float]) -> float:
    """Compute cosine similarity between two equal-length float vectors."""
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    dot = 0.0
    norm_a = 0.0
    norm_b = 0.0
    for a, b in zip(vec_a, vec_b):
        fa = float(a)
        fb = float(b)
        dot += fa * fb
        norm_a += fa * fa
        norm_b += fb * fb
    if norm_a <= 0.0 or norm_b <= 0.0:
        return 0.0
    return dot / (math.sqrt(norm_a) * math.sqrt(norm_b))


def _doc_text(doc: dict[str, str]) -> str:
    return f"{doc['org']}. {doc['title']}. {doc['summary']} ({doc.get('keywords', '')})"


def _lexical_scores(query: str, corpus: list[dict[str, str]], entity: str = "") -> list[float]:
    q_tokens = set(_tokenize(query))
    ent_tokens = set(_tokenize(entity))
    if not q_tokens and not ent_tokens:
        return [0.0 for _ in corpus]

    doc_tokens = [set(_tokenize(_doc_text(d))) for d in corpus]
    n_docs = max(len(corpus), 1)
    df: dict[str, int] = {}
    for toks in doc_tokens:
        for tok in toks:
            df[tok] = df.get(tok, 0) + 1

    scores: list[float] = []
    entity_low = entity.strip().lower()
    for doc, toks in zip(corpus, doc_tokens):
        overlap = q_tokens & toks
        score = sum(math.log((n_docs + 1.0) / (df.get(tok, 0) + 0.5)) for tok in overlap)
        org_low = doc["org"].lower()
        kw_low = doc.get("keywords", "").lower()
        if entity_low and (entity_low in org_low or org_low in entity_low or entity_low in kw_low):
            score += 6.0
        elif ent_tokens and (ent_tokens & set(_tokenize(f"{doc['org']} {kw_low}"))):
            score += 3.0
        scores.append(score)
    return scores


def _format_hit(doc: dict[str, str], score: float) -> dict:
    return {
        "org": doc["org"],
        "title": doc["title"],
        "summary": doc["summary"],
        "url": doc["url"] or None,
        "score": round(float(score), 4),
        "origin": doc.get("origin", "seed"),
    }


def retrieve(
    query_text: str,
    *,
    top_k: int = 2,
    entity: str = "",
    topic: str = "",
    embed_model: str | None = None,
    ollama_url: str = ollama.OLLAMA_URL,
) -> dict:
    """Retrieve the top-k matching official policy passages locally."""
    corpus = get_corpus()
    if not corpus or top_k <= 0:
        return {"mode": "lexical-local", "embedModel": None, "hits": []}

    query = " ".join(part for part in (entity, topic, query_text[:600]) if part).strip()
    if not query:
        return {"mode": "lexical-local", "embedModel": None, "hits": []}

    lex_scores = _lexical_scores(query, corpus, entity=entity)

    if embed_model:
        missing_docs: list[tuple[int, dict[str, str]]] = []
        with _LOCK:
            for idx, doc in enumerate(corpus):
                if (embed_model, doc["id"]) not in _EMBED_CACHE:
                    missing_docs.append((idx, doc))

        if missing_docs:
            batch_texts = [_doc_text(doc) for _, doc in missing_docs]
            doc_vecs = ollama.embed_texts(batch_texts, embed_model, ollama_url=ollama_url, timeout=8.0)
            if doc_vecs is not None:
                with _LOCK:
                    for (_, doc), vec in zip(missing_docs, doc_vecs):
                        _EMBED_CACHE[(embed_model, doc["id"])] = vec

        q_vecs = ollama.embed_texts([query], embed_model, ollama_url=ollama_url, timeout=5.0)
        if q_vecs is not None:
            q_vec = q_vecs[0]
            with _LOCK:
                cached = [_EMBED_CACHE.get((embed_model, doc["id"])) for doc in corpus]
            if all(v is not None for v in cached):
                max_lex = max(lex_scores) if lex_scores else 1.0
                norm_div = max(max_lex, 1.0)
                ranked: list[tuple[float, dict[str, str]]] = []
                for doc, vec, lex in zip(corpus, cached, lex_scores):
                    cos = cosine_similarity(q_vec, vec)  # type: ignore[arg-type]
                    # Blend dense cosine with light lexical entity boost so exact bank names stay top-ranked.
                    blended = cos + (0.15 * (lex / norm_div))
                    ranked.append((blended, doc))
                ranked.sort(key=lambda pair: pair[0], reverse=True)
                hits = [_format_hit(doc, score) for score, doc in ranked[:top_k] if score > 0.0]
                return {"mode": "ollama-embed", "embedModel": embed_model, "hits": hits}

    paired = sorted(zip(lex_scores, corpus), key=lambda pair: pair[0], reverse=True)
    hits = [_format_hit(doc, score) for score, doc in paired[:top_k] if score > 0.0]
    return {"mode": "lexical-local", "embedModel": None, "hits": hits}
