"""Privacy-preserving official web search and URL accessibility verification.

Never sends the user's message text to any external search engine or site.
Only sanitized organization names or public scam categories are queried, and
every returned URL is checked for HTTPS and HTTP 200..399 accessibility.
"""

from __future__ import annotations

import html
import json
from pathlib import Path
from html.parser import HTMLParser
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
_URL_RE = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
_DOMAIN_PATH_RE = re.compile(
    r"\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|ca|org|net|invalid|gov|edu|io|co|uk|info|biz)(?:/\S*)?",
    re.IGNORECASE,
)
_PHONE_RE = re.compile(
    r"(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)"
)
_CURRENCY_RE = re.compile(
    r"(?:[$€£¥]\s*\d+(?:[.,]\d+)?(?:\s*(?:cad|usd|dollars?))?|"
    r"\b\d+(?:[.,]\d+)?\s*(?:cad|usd|dollars?)\b)",
    re.IGNORECASE,
)
_LONG_DIGITS_RE = re.compile(r"\d{4,}")
_WS_RE = re.compile(r"\s+")

try:
    from server import store
except ImportError:  # pragma: no cover
    store = None

OFFICIAL_SEED_SOURCES = json.loads(Path(__file__).with_name("official_sources.json").read_text(encoding="utf-8"))

_ENTITY_ALIASES: dict[str, str] = {
    "td": "td bank",
    "td canada trust": "td bank",
    "royal bank": "rbc",
    "bank of montreal": "bmo",
    "simplii financial": "simplii",
    "canada revenue agency": "cra",
    "immigration, refugees and citizenship canada": "ircc",
}

_ORG_RULES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"\bscotiabank\b"), "Scotiabank", "fraud security phone email"),
    (re.compile(r"\b(?:td\s+canada\s+trust|td\s+bank|td)\b"), "TD Bank", "fraud protection security"),
    (re.compile(r"\b(?:royal\s+bank|rbc)\b"), "RBC", "cyber security fraud"),
    (re.compile(r"\b(?:bank\s+of\s+montreal|bmo)\b"), "BMO", "security fraud"),
    (re.compile(r"\bcibc\b"), "CIBC", "fraud prevention security"),
    (re.compile(r"\bnational\s+bank\b"), "National Bank", "fraud prevention"),
    (re.compile(r"\btangerine\b"), "Tangerine", "security fraud"),
    (re.compile(r"\bsimplii\b"), "Simplii", "security fraud"),
    (re.compile(r"\brogers\b"), "Rogers", "fraud security"),
    (re.compile(r"\bbell\b"), "Bell", "fraud security"),
    (re.compile(r"\btelus\b"), "Telus", "fraud security"),
    (re.compile(r"\bcanada\s+post\b"), "Canada Post", "delivery text scam"),
    (re.compile(r"\binterac\b"), "Interac", "e-transfer fraud"),
    (re.compile(r"\b(?:ircc|immigration,?\s+refugees(?:\s+and\s+citizenship)?)\b"), "IRCC", "immigration fraud newcomers"),
    (re.compile(r"\b(?:cra|canada\s+revenue(?:\s+agency)?)\b"), "CRA", "tax scam recognize"),
    (re.compile(r"\bservice\s+canada\b"), "Service Canada", "sin scam"),
    (re.compile(r"\bpaypal\b"), "PayPal", "phishing scam"),
    (re.compile(r"\bamazon\b"), "Amazon", "account scam"),
]

# Non-seed organizations: zero pre-stored URLs or summaries; discovered live on the web.
_NON_SEED_ORG_RULES: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"\btoronto\s+hydro\b"), "Toronto Hydro", "scam fraud disconnect warning"),
    (re.compile(r"\bhydro\s+one\b"), "Hydro One", "scam fraud disconnect warning"),
    (re.compile(r"\benbridge\b"), "Enbridge", "scam fraud utility warning"),
    (re.compile(r"\b407\s*etr\b"), "407 ETR", "text phishing scam warning"),
    (re.compile(r"\bpresto\b"), "PRESTO", "card phishing scam warning"),
    (re.compile(r"\bdhl\b"), "DHL", "delivery text phishing scam"),
    (re.compile(r"\bups\b"), "UPS", "delivery text phishing scam"),
    (re.compile(r"\bfedex\b"), "FedEx", "delivery text phishing scam"),
    (re.compile(r"\bnetflix\b"), "Netflix", "account phishing scam"),
    (re.compile(r"\bcostco\b"), "Costco", "reward phishing scam"),
]

_FRIEND_WHO_RE = re.compile(r"\b(?:friend|buddy|mate|coworker|colleague|classmate)s?\b")
_FRIEND_ACTION_RE = re.compile(
    r"\b(?:money|help|etransfer|e-transfer|transfer|gift\s*card|urgent|stranded|cash|loan|borrow|wire)\b"
)
_PERSON_MONEY_RE = re.compile(
    r"\b(?:e-?transfer|send me|wire me|lend me|loan me|gift\s*cards?|western union|bitcoin|crypto)\b"
)
_PERSON_STORY_RE = re.compile(
    r"\b(?:stuck|stranded|new number|new phone|lost my (?:phone|wallet|passport)|it'?s me|abroad|hospital|"
    r"don'?t tell|pay you back)\b"
)
_FAMILY_RE = re.compile(
    r"\b(?:grandma|grandpa|ba|mom|dad|son|daughter|family|relative|bail)\b"
)

_BLOCKED_SEARCH_HOSTS = (
    "duckduckgo.com",
    "facebook.com",
    "fb.com",
    "twitter.com",
    "x.com",
    "instagram.com",
    "tiktok.com",
    "youtube.com",
    "youtu.be",
    "linkedin.com",
    "reddit.com",
    "pinterest.com",
    "doubleclick.net",
    "googleadservices.com",
)


# Only these entities may ever be sent to a search engine. Anything else stays on this computer.
_GENERIC_ENTITIES = {"friend money request": "Friend money request", "family emergency scam": "Family emergency scam"}
_KNOWN_ENTITIES: dict[str, str] = {
    **{e.lower(): e for _p, e, _t in _ORG_RULES},
    **{e.lower(): e for _p, e, _t in _NON_SEED_ORG_RULES},
    **_GENERIC_ENTITIES,
}
# Topic words come from this list only, so a model tricked by a scam message cannot smuggle text out.
_TOPIC_VOCAB = frozenset(
    "fraud security phone email text scam scams phishing protection prevention cyber recognize "
    "tax sin immigration newcomers delivery grandparent family emergency friend money e-transfer "
    "account policy warning disconnect reward official".split()
)


def safe_search_terms(entity: str, topic: str = "") -> tuple[str, str]:
    """Return (entity, topic) fit to leave this computer, or ("", "") when not a known public name."""
    clean_entity, clean_topic = sanitize_query(entity, topic)
    canonical = _KNOWN_ENTITIES.get(clean_entity.lower())
    if canonical is None:
        for name, label in _KNOWN_ENTITIES.items():
            if clean_entity.lower().startswith(name + " "):
                canonical = label
                break
    if canonical is None:
        return "", ""
    words = [w for w in re.findall(r"[a-z\-]+", clean_topic.lower()) if w in _TOPIC_VOCAB]
    return canonical, " ".join(dict.fromkeys(words)) or "fraud security"


_PUBLIC_BODY_SUFFIXES = ("canada.ca", "gc.ca", "antifraudcentre-centreantifraude.ca", "rcmp.ca")


_NON_SEED_DOMAINS = {
    "toronto hydro": "torontohydro.com", "ups": "ups.com", "fedex": "fedex.com",
    "netflix": "netflix.com", "costco": "costco.ca",
}


def host_allowed(url: str, entity: str) -> bool:
    """A live result counts as official for `entity` only on that organization's own domain or a
    government / Anti-Fraud Centre domain. A bank's page about someone else's scams does not qualify."""
    host = (urlparse(url).hostname or "").lower()
    if any(host == s or host.endswith("." + s) for s in _PUBLIC_BODY_SUFFIXES):
        return True
    owned = [(urlparse(i["url"]).hostname or "").lower().removeprefix("www.")
             for i in OFFICIAL_SEED_SOURCES.get(_resolve_seed_key(entity), ())]
    owned.append(_NON_SEED_DOMAINS.get(entity.lower(), ""))
    return any(
        own and own not in _PUBLIC_BODY_SUFFIXES and (host == own or host.endswith("." + own)) for own in owned
    )


_HOST_LABELS = (
    ("competition-bureau.canada.ca", "Competition Bureau Canada"),
    ("antifraudcentre-centreantifraude.ca", "Canadian Anti-Fraud Centre"),
    ("rcmp.ca", "RCMP"),
    ("canada.ca", "Government of Canada"),
    ("gc.ca", "Government of Canada"),
)


def org_label(url: str, entity: str) -> str:
    """Name the organization that actually owns the page, not the topic we searched for."""
    host = (urlparse(url).hostname or "").lower()
    for suffix, label in _HOST_LABELS:
        if host == suffix or host.endswith("." + suffix):
            return label
    if entity and entity.lower() not in _GENERIC_ENTITIES:
        return entity
    return host.removeprefix("www.")


def sanitize_query(entity: str, topic: str = "") -> tuple[str, str]:
    """Strip personal details (emails, phones, URLs, currency, long digits) and cap lengths."""

    def _clean(value: object, limit: int) -> str:
        if not isinstance(value, str):
            return ""
        s = unicodedata.normalize("NFKC", value)
        s = s.replace("\r", " ").replace("\n", " ")
        s = _URL_RE.sub(" ", s)
        s = _EMAIL_RE.sub(" ", s)
        s = _DOMAIN_PATH_RE.sub(" ", s)
        s = _PHONE_RE.sub(" ", s)
        s = _CURRENCY_RE.sub(" ", s)
        s = _LONG_DIGITS_RE.sub(" ", s)
        s = _WS_RE.sub(" ", s).strip(" ,.;:-_")
        if len(s) > limit:
            s = s[:limit].rstrip()
        return s

    return _clean(entity, 40), _clean(topic, 60)


def detect_entity_and_topic(text: str) -> tuple[str, str]:
    """Deterministically detect a known organization or public interpersonal scam topic."""
    if not isinstance(text, str) or not text.strip():
        return ("", "")

    norm = unicodedata.normalize("NFKC", text).lower()

    for pattern, entity, topic in _ORG_RULES:
        if pattern.search(norm):
            return (entity, topic)

    for pattern, entity, topic in _NON_SEED_ORG_RULES:
        if pattern.search(norm):
            return (entity, topic)

    if _FRIEND_WHO_RE.search(norm) and _FRIEND_ACTION_RE.search(norm):
        return ("Friend money request", "friend emergency money scam")
    if _PERSON_MONEY_RE.search(norm) and _PERSON_STORY_RE.search(norm):
        return ("Friend money request", "friend emergency money scam")

    if _FAMILY_RE.search(norm):
        return ("Family emergency scam", "grandparent family emergency scam")

    return ("", "")


class _DuckDuckGoLiteParser(HTMLParser):
    """Extract result links, titles, and snippets from DuckDuckGo Lite HTML."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.results: list[dict[str, str]] = []
        self._in_link = False
        self._in_snippet = False
        self._current_href = ""
        self._current_title: list[str] = []
        self._current_snippet: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        cls = (attr_map.get("class") or "").lower()
        if tag == "a" and ("result-link" in cls or attr_map.get("rel") == "nofollow"):
            href = (attr_map.get("href") or "").strip()
            if href:
                self._in_link = True
                self._current_href = href
                self._current_title = []
        elif tag == "td" and "result-snippet" in cls:
            self._in_snippet = True
            self._current_snippet = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "a" and self._in_link:
            self._in_link = False
            title = _WS_RE.sub(" ", "".join(self._current_title)).strip()
            url = _unwrap_ddg_url(self._current_href)
            if url:
                self.results.append({"url": url, "title": title, "snippet": ""})
            self._current_href = ""
            self._current_title = []
        elif tag == "td" and self._in_snippet:
            self._in_snippet = False
            snippet = _WS_RE.sub(" ", "".join(self._current_snippet)).strip()
            if self.results and not self.results[-1]["snippet"]:
                self.results[-1]["snippet"] = snippet
            self._current_snippet = []

    def handle_data(self, data: str) -> None:
        if self._in_link:
            self._current_title.append(data)
        elif self._in_snippet:
            self._current_snippet.append(data)


class _PageMetaParser(HTMLParser):
    """Extract <title>, <meta name='description'>, and leading readable text."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._in_title = False
        self._skip_depth = 0
        self.title_parts: list[str] = []
        self.meta_description = ""
        self.text_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if low in ("script", "style", "noscript"):
            self._skip_depth += 1
            return
        if low == "title":
            self._in_title = True
        elif low == "meta":
            attr_map = {k.lower(): (v or "") for k, v in attrs}
            name = attr_map.get("name", "").lower()
            prop = attr_map.get("property", "").lower()
            if (name == "description" or prop == "og:description") and not self.meta_description:
                content = _WS_RE.sub(" ", attr_map.get("content", "")).strip()
                if content:
                    self.meta_description = content

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if low in ("script", "style", "noscript") and self._skip_depth > 0:
            self._skip_depth -= 1
        elif low == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_title:
            self.title_parts.append(data)
        elif len(" ".join(self.text_parts)) < 400:
            cleaned = _WS_RE.sub(" ", data).strip()
            if cleaned:
                self.text_parts.append(cleaned)


def _unwrap_ddg_url(href: str) -> str:
    if href.startswith("//"):
        href = "https:" + href
    parsed = urllib.parse.urlparse(href)
    if parsed.netloc.endswith("duckduckgo.com") and parsed.path.startswith("/l/"):
        qs = urllib.parse.parse_qs(parsed.query)
        uddg = qs.get("uddg", [""])[0]
        if uddg:
            href = urllib.parse.unquote(uddg)
    if not href.startswith("https://"):
        return ""
    host = urllib.parse.urlparse(href).netloc.lower()
    if not host or any(host == b or host.endswith("." + b) for b in _BLOCKED_SEARCH_HOSTS):
        return ""
    return href


def _domain_priority(url: str, entity: str = "") -> tuple[int, int]:
    host = urllib.parse.urlparse(url).netloc.lower()
    ent_compact = re.sub(r"[^a-z0-9]", "", entity.lower())
    ent_tokens = [tok for tok in re.findall(r"[a-z0-9]{4,}", entity.lower())]
    brand_match = 0 if (
        (len(ent_compact) >= 4 and ent_compact in host)
        or (ent_tokens and all(tok in host for tok in ent_tokens))
    ) else 1

    if host.endswith(".gc.ca") or host == "canada.ca" or host.endswith(".canada.ca"):
        return (brand_match, 0)
    if "antifraudcentre-centreantifraude.ca" in host:
        return (brand_match, 0)
    if host.endswith(".ca"):
        return (brand_match, 1)
    if host.endswith(".org"):
        return (brand_match, 2)
    if host.endswith(".com"):
        return (brand_match, 3)
    return (brand_match, 4)


def _resolve_seed_key(entity: str) -> str:
    low = entity.strip().lower()
    return _ENTITY_ALIASES.get(low, low)


def search_web_candidates(entity: str, topic: str = "", network: bool = True) -> list[dict[str, str]]:
    """Collect curated seed URLs and, only when allowed, live DuckDuckGo Lite candidates."""
    clean_entity, clean_topic = sanitize_query(entity, topic)
    if not clean_entity and not clean_topic:
        return []

    candidates: list[dict[str, str]] = []
    seen_urls: set[str] = set()

    seed_key = _resolve_seed_key(clean_entity)
    for item in OFFICIAL_SEED_SOURCES.get(seed_key, ()):
        url = item["url"]
        if url not in seen_urls:
            seen_urls.add(url)
            entry = dict(item)
            entry["sourceType"] = "seed"
            candidates.append(entry)

    if not network:
        return candidates
    safe_entity, safe_topic = safe_search_terms(clean_entity, clean_topic)
    if not safe_entity:
        return candidates  # unknown name: never send it to a search engine
    query_str = " ".join(p for p in (safe_entity, safe_topic, "official fraud security") if p)
    ddg_url = "https://lite.duckduckgo.com/lite/?" + urllib.parse.urlencode({"q": query_str})
    req = urllib.request.Request(
        ddg_url,
        headers={
            "User-Agent": DEFAULT_USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
        },
        method="GET",
    )

    ddg_candidates: list[dict[str, str]] = []
    try:
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            status = getattr(resp, "status", None) or (resp.getcode() if hasattr(resp, "getcode") else 200)
            if 200 <= status < 400:
                raw_html = resp.read(65536).decode("utf-8", errors="replace")
                parser = _DuckDuckGoLiteParser()
                parser.feed(raw_html)
                parser.close()
                for res in parser.results:
                    url = res["url"]
                    if url in seen_urls or not host_allowed(url, safe_entity):
                        continue
                    ddg_candidates.append(
                        {
                            "org": clean_entity or "Official Guidance",
                            "title": res["title"] or f"{clean_entity} Official Guidance".strip(),
                            "url": url,
                            "summary": res["snippet"],
                            "sourceType": "live-web",
                        }
                    )
    except (urllib.error.URLError, OSError, ValueError):
        pass

    ddg_candidates.sort(key=lambda c: _domain_priority(c["url"], clean_entity))
    for item in ddg_candidates:
        if item["url"] not in seen_urls:
            seen_urls.add(item["url"])
            candidates.append(item)

    return candidates


_CLAIM_RE = re.compile(
    r"\b(?:will never|never (?:ask|call|text|email|send|request)|will not (?:call|ask|email|text|send|contact)|"
    r"won'?t (?:ask|call|text|email)|does not (?:ask|call|request)|do not ask|hang up)\b",
    re.IGNORECASE,
)


def extract_claim(page_html: str) -> str:
    """Return the page's own sentence about what it will not ask, or "" when it has none."""
    body = re.sub(r"(?is)<(script|style|noscript|nav|footer|header)[^>]*>.*?</\1>", " ", page_html)
    text = _WS_RE.sub(" ", html.unescape(re.sub(r"<[^>]+>", " ", body)))
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        sentence = sentence.strip()
        if 40 <= len(sentence) <= 340 and _CLAIM_RE.search(sentence) and "cookie" not in sentence.lower():
            return sentence
    return ""


def verify_url_accessible(url: str, timeout: float = 4.5) -> dict:
    """Verify an HTTPS URL is reachable (HTTP 200..399) and extract title & snippet."""
    if not isinstance(url, str) or not url.startswith("https://"):
        return {"url": url if isinstance(url, str) else "", "accessible": False, "statusCode": 0}

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": DEFAULT_USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = getattr(resp, "status", None)
            if status is None and hasattr(resp, "getcode"):
                status = resp.getcode()
            if status is None:
                status = 200
            final_url = resp.geturl() if hasattr(resp, "geturl") else url
            if not isinstance(final_url, str) or not final_url.startswith("https://"):
                return {"url": url, "accessible": False, "statusCode": int(status)}
            if not (200 <= int(status) <= 399):
                return {"url": final_url, "accessible": False, "statusCode": int(status)}

            raw = resp.read(400_000)
            text = raw.decode("utf-8", errors="replace")
            parser = _PageMetaParser()
            parser.feed(text)
            parser.close()

            title = _WS_RE.sub(" ", html.unescape("".join(parser.title_parts))).strip()[:140]
            snippet = parser.meta_description or " ".join(parser.text_parts)
            snippet = _WS_RE.sub(" ", html.unescape(snippet)).strip()[:240]

            return {
                "url": final_url,
                "title": title,
                "snippet": snippet,
                "claim": extract_claim(text),
                "statusCode": int(status),
                "accessible": True,
            }
    except urllib.error.HTTPError as exc:
        with exc:
            return {"url": url, "accessible": False, "statusCode": int(getattr(exc, "code", 0) or 0)}
    except (urllib.error.URLError, OSError, ValueError):
        return {"url": url, "accessible": False, "statusCode": 0}


def verify_cached(url: str, network: bool = True) -> dict:
    """Check a URL, using the local store first. With network=False only cached results count."""
    cached = store.get_verified(url, offline=not network) if store else None
    if cached is not None and (cached["accessible"] or network):
        return cached
    if not network:
        return {"url": url, "accessible": False, "statusCode": 0}
    result = verify_url_accessible(url)
    if store and result.get("statusCode") != 0:  # do not remember plain timeouts as dead pages
        store.put_verified(result)
    return result


def _plain_summary(candidate_summary: str, verified_snippet: str, org: str) -> str:
    text = (candidate_summary or verified_snippet or "").strip()
    if text:
        # Never claim a message is safe.
        text = re.sub(r"\b(?:is|are|looks?|seems?)\s+safe\b", "needs checking", text, flags=re.IGNORECASE)
        return text[:340]
    label = org or "This organization"
    return (
        f"{label} official guidance advises verifying unexpected requests through an independent "
        "contact number or official website before sharing codes or sending money."
    )


def search_and_verify(entity: str, topic: str = "", max_results: int = 2, network: bool = True) -> list[dict]:
    """Search sanitized entity/topic, verify URL accessibility, and return plain summaries."""
    clean_entity, clean_topic = sanitize_query(entity, topic)
    if not clean_entity and not clean_topic:
        return []

    limit = max(1, min(int(max_results or 2), 5))
    candidates = search_web_candidates(clean_entity, clean_topic, network=network)[:8]
    verified: list[dict] = []

    with ThreadPoolExecutor(max_workers=6) as pool:
        checks = list(pool.map(lambda c: verify_cached(c["url"], network), candidates))

    for candidate, check in zip(candidates, checks):
        if not check.get("accessible"):
            continue
        org = (
            org_label(check["url"], clean_entity)
            if candidate.get("sourceType") == "live-web"
            else candidate.get("org") or clean_entity or "Official Guidance"
        )
        is_live = candidate.get("sourceType") == "live-web"
        title = (check.get("title") or candidate.get("title") if is_live else candidate.get("title") or check.get("title")) or f"{org} Fraud Guidance"
        # Show the page's own words. Hand-written seed text is only a last resort because it is not
        # checked against the page (tools/verify_sources.py found it can overstate what a bank says).
        summary = check.get("claim") or _plain_summary(check.get("snippet", ""), candidate.get("summary", "") if is_live else "", org)
        verified.append(
            {
                "org": org,
                "title": title[:140],
                "summary": summary,
                "url": check["url"],
                "accessible": True,
                "statusCode": check["statusCode"],
                "sourceType": candidate.get("sourceType", "live-web"),
            }
        )
        if len(verified) >= limit:
            break

    return verified
