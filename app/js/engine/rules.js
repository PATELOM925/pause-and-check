import signsData from "../../data/signs.json" with { type: "json" };
import enKeywords from "../../data/keywords/en.json" with { type: "json" };

export const SIGN_IDS = [
  "urgency",
  "threat",
  "unusual-payment",
  "link",
  "secrecy",
  "asks-personal-info",
  "impersonates-government",
  "family-emergency",
  "too-good-to-be-true",
];

const MAX_EVIDENCE_PER_SIGN = 5;
const WORD_BOUNDARY_TOKENS = new Set([
  "sin",
  "pin",
  "cra",
  "otp",
  "irs",
  "tax",
  "ircc",
  "rcmp",
  "cbsc",
  "cbsa",
]);

async function loadOptionalKeywords(relPath) {
  try {
    const mod = await import(relPath, { with: { type: "json" } });
    return mod?.default ?? {};
  } catch {
    return {};
  }
}

const [hiKeywords, guKeywords, urKeywords, zhKeywords] = await Promise.all([
  loadOptionalKeywords("../../data/keywords/hi.json"),
  loadOptionalKeywords("../../data/keywords/gu.json"),
  loadOptionalKeywords("../../data/keywords/ur.json"),
  loadOptionalKeywords("../../data/keywords/zh.json"),
]);

const ALL_KEYWORD_SETS = [enKeywords, hiKeywords, guKeywords, urKeywords, zhKeywords];

function buildSignsById(data) {
  const map = {};
  if (Array.isArray(data)) {
    for (const item of data) {
      if (item && item.id) map[item.id] = item;
    }
  } else if (data && typeof data === "object") {
    for (const [id, item] of Object.entries(data)) {
      if (item && typeof item === "object") {
        map[id] = { id, ...item };
      }
    }
  }
  return map;
}

export const SIGNS_BY_ID = buildSignsById(signsData);

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordToPattern(rawKw) {
  const kw = String(rawKw ?? "").trim();
  if (!kw) return null;
  const escaped = escapeRegex(kw);
  const lower = kw.toLowerCase();
  if (WORD_BOUNDARY_TOKENS.has(lower)) {
    return `(?<![a-z0-9])${escaped}(?![a-z0-9])`;
  }
  if (/^[a-z0-9]+$/i.test(kw)) {
    return `(?<![a-z0-9])${escaped}`;
  }
  return escaped;
}

function extractKeywordList(entry) {
  if (Array.isArray(entry)) return entry;
  if (entry && Array.isArray(entry.keywords)) return entry.keywords;
  return [];
}

function compileSignRegexes() {
  const compiled = {};
  for (const signId of SIGN_IDS) {
    const seen = new Set();
    const rawList = [];
    for (const kwSet of ALL_KEYWORD_SETS) {
      if (!kwSet || typeof kwSet !== "object") continue;
      for (const kw of extractKeywordList(kwSet[signId])) {
        const cleaned = String(kw ?? "").trim();
        if (!cleaned) continue;
        const norm = cleaned.toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);
        rawList.push(cleaned);
      }
    }
    rawList.sort((a, b) => b.length - a.length);
    const parts = [];
    if (signId === "link") {
      parts.push("(?:https?:\\/\\/[^\\s\"'<>)]+|example\\.invalid(?:\\/[^\\s\"'<>)]*)?)");
    }
    for (const kw of rawList) {
      const pat = keywordToPattern(kw);
      if (pat) parts.push(pat);
    }
    compiled[signId] = parts.length ? new RegExp(parts.join("|"), "gi") : null;
  }
  return compiled;
}

const SIGN_REGEXES = compileSignRegexes();

function collectEvidence(str, regex, evidence, seenLower) {
  for (const match of str.matchAll(regex)) {
    const snippet = match[0];
    if (!snippet || !snippet.trim()) continue;
    const key = snippet.toLowerCase();
    if (seenLower.has(key)) continue;
    seenLower.add(key);
    evidence.push(snippet);
    if (evidence.length >= MAX_EVIDENCE_PER_SIGN) break;
  }
}

export function matchRules(text, _lang = "en") {
  const str = typeof text === "string" ? text : String(text ?? "");
  if (!str) return [];

  const nfkc = str.normalize("NFKC");
  const checkNfkc = nfkc !== str;
  const results = [];

  for (const signId of SIGN_IDS) {
    const regex = SIGN_REGEXES[signId];
    if (!regex) continue;
    const evidence = [];
    const seenLower = new Set();
    collectEvidence(str, regex, evidence, seenLower);
    if (checkNfkc && evidence.length < MAX_EVIDENCE_PER_SIGN) {
      collectEvidence(nfkc, regex, evidence, seenLower);
    }
    if (evidence.length > 0) {
      results.push({ id: signId, evidence });
    }
  }
  return results;
}

const CLAIMS_PATTERNS = [
  [
    "ircc",
    /(?<![a-z0-9])ircc(?![a-z0-9])|immigration,\s*refugees|immigration canada|permit review|deport(?:ation|ed)?|study permit|work permit|immigration officer|(?<![a-z0-9])cbsa(?![a-z0-9])|(?<![a-z0-9])cbsc(?![a-z0-9])|آئی آر سی سی|आईआरसीसी|આઈઆરસીસી/i,
  ],
  [
    "cra",
    /(?<![a-z0-9])cra(?![a-z0-9])|canada revenue|revenue agency|tax refund|unpaid tax|gst\/hst|tax department|टैक्स विभाग|ٹیکس/i,
  ],
  [
    "service-canada",
    /service canada|(?<![a-z0-9])sin(?![a-z0-9])|social insurance|सर्विस कनाडा|સર્વિસ કેનેડા|سروس کینیڈا/i,
  ],
  [
    "bank",
    /(?<![a-z0-9])(?:bank|interac|td|rbc|bmo|cibc|scotiabank)(?![a-z0-9])|bank account|credit card|debit card|fraud investigator/i,
  ],
  [
    "family",
    /(?<![a-z0-9])(?:grandma|grandpa|grandson|granddaughter)(?![a-z0-9])|ba,\s*it['’]s me|don['’]t tell mom|don['’]t tell dad|bail money|need bail|બા,|જામીન|દાદી|નાની|दादी|नानी|जमानत|دادی|نانی|ضمانت|奶奶|爷爷|保释/i,
  ],
  [
    "delivery",
    /(?<![a-z0-9])(?:parcel|package|delivery|courier|purolator|fedex|ups|dhl)(?![a-z0-9])|canada post|customs fee/i,
  ],
  [
    "employer",
    /job offer|work from home|(?<![a-z0-9])(?:hiring|employer|payroll|salary|recruiter)(?![a-z0-9])/i,
  ],
];

export function detectClaimsToBe(text) {
  const str = typeof text === "string" ? text : String(text ?? "");
  if (!str) return "unknown";
  const norm = str.normalize("NFKC");
  for (const [org, pattern] of CLAIMS_PATTERNS) {
    if (pattern.test(norm)) return org;
  }
  return "unknown";
}
