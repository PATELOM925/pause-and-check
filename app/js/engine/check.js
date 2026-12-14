import { SIGN_IDS, SIGNS_BY_ID, detectClaimsToBe, matchRules } from "./rules.js";
import { explainWithLocalAI } from "./ai.js";
import { classify } from "./classifier.js";

const VALID_LANGS = new Set(["en", "hi", "gu", "ur", "zh"]);
const SIGN_ID_SET = new Set(SIGN_IDS);
const LEVEL_RANK = { "no-signs-found": 0, careful: 1, stop: 2 };
const MAX_EVIDENCE_PER_SIGN = 5;

// Put immediate actions first and combine overlapping warnings.
function protectionTips(signs, sender) {
  const ids = new Set(signs.map(sign => sign.id));
  const tips = [];
  if (ids.has("asks-personal-info")) tips.push("share-code");
  if (ids.has("unusual-payment")) tips.push("pay");
  if (ids.has("link")) tips.push(sender === "delivery" ? "delivery" : "click");
  if (ids.has("family-emergency")) tips.push(sender === "family" ? "caller" : "family");
  if (ids.has("secrecy")) tips.push("secrecy");
  if (ids.has("too-good-to-be-true") && !ids.has("unusual-payment")) tips.push("offer");
  if (ids.has("threat")) tips.push("threat");
  else if (ids.has("urgency")) tips.push("rush");
  if (ids.has("impersonates-government")) tips.push("reply");
  return tips.length ? tips.slice(0, 4) : ["verify"];
}

const HELP_LIST = ["cafc", "bank", "211"];

const NEXT_STEPS = {
  ircc: {
    id: "verify-ircc",
    url: "https://www.canada.ca/en/immigration-refugees-citizenship.html",
  },
  cra: {
    id: "verify-cra",
    url: "https://www.canada.ca/en/revenue-agency/corporate/contact-information.html",
  },
  "service-canada": {
    id: "verify-service-canada",
    url: "https://www.canada.ca/en/employment-social-development/corporate/portfolio/service-canada.html",
  },
  bank: {
    id: "call-bank-card",
    url: "https://www.canada.ca/en/immigration-refugees-citizenship/services/settle-canada/money/banking.html",
  },
  family: {
    id: "hang-up-call-family",
    url: null,
  },
  delivery: {
    id: "check-official-site",
    url: "https://antifraudcentre-centreantifraude.ca/index-eng.htm",
  },
  employer: {
    id: "check-official-site",
    url: "https://antifraudcentre-centreantifraude.ca/index-eng.htm",
  },
  unknown: {
    id: "verify-independently",
    url: "https://antifraudcentre-centreantifraude.ca/index-eng.htm",
  },
};

function hasEvidence(text, evidence) {
  if (typeof evidence !== "string" || evidence.length === 0) return false;
  if (text.includes(evidence)) return true;
  const norm = (s) => s.normalize("NFKC").toLowerCase();
  return norm(text).includes(norm(evidence));
}

function resolveOfficial(signId, claimsToBe) {
  const def = SIGNS_BY_ID[signId];
  if (!def) return null;
  if (def.byOrg && claimsToBe && def.byOrg[claimsToBe]) {
    return { ...def.byOrg[claimsToBe] };
  }
  return def.official ? { ...def.official } : null;
}

function computeLevel(signs) {
  if (!signs || signs.length === 0) return "no-signs-found";
  const ids = new Set(signs.map((s) => s.id));
  if (signs.length >= 3 || (ids.has("threat") && ids.has("unusual-payment"))) {
    return "stop";
  }
  return "careful";
}

function cloneNextStep(claimsToBe) {
  const step = NEXT_STEPS[claimsToBe] ?? NEXT_STEPS.unknown;
  return { id: step.id, url: step.url };
}

function cleanVerifiedSources(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (item.accessible !== true) continue;
    if (typeof item.url !== "string" || !item.url.startsWith("https://")) continue;
    if (typeof item.org !== "string" || !item.org.trim()) continue;
    if (typeof item.title !== "string" || !item.title.trim()) continue;
    if (typeof item.summary !== "string" || !item.summary.trim()) continue;
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    out.push({
      org: item.org.trim(),
      title: item.title.trim(),
      summary: item.summary.trim(),
      url: item.url,
      accessible: true,
      ...(typeof item.statusCode === "number" ? { statusCode: item.statusCode } : {}),
    });
    if (out.length >= 3) break;
  }
  return out;
}

function cleanRagGuidance(list, verifiedSources) {
  if (!Array.isArray(list)) return [];
  const verifiedUrls = new Set(
    Array.isArray(verifiedSources) ? verifiedSources.map((s) => s.url) : [],
  );
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const org = typeof item.org === "string" ? item.org.trim() : "";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const summary = typeof item.summary === "string" ? item.summary.trim() : "";
    if (!org || !title || !summary) continue;
    if (/\b(?:is|are|looks?|seems?)\s+safe\b/i.test(summary)) continue;

    const rawUrl = typeof item.url === "string" ? item.url.trim() : "";
    const url = rawUrl.startsWith("https://") ? rawUrl : null;
    if (url && verifiedUrls.has(url)) continue;

    const dedupKey = `${org.toLowerCase()}|${title.toLowerCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    out.push({
      org,
      title,
      summary,
      url,
      origin: typeof item.origin === "string" && item.origin ? item.origin : "local-guide",
    });
    if (out.length >= 2) break;
  }
  return out;
}

function cleanPhase2Notes(sys2, basePhase2) {
  if (!sys2 || typeof sys2 !== "object" || Array.isArray(sys2)) {
    return basePhase2 ?? null;
  }
  const safeText = (val, limit) => {
    if (typeof val !== "string") return "";
    const cleaned = val.replace(/\s+/g, " ").trim();
    if (!cleaned || /\b(?:is|are|looks?|seems?|it'?s)\s+safe\b|this\s+(?:message|text)\s+is\s+safe/i.test(cleaned)) {
      return "";
    }
    return cleaned.slice(0, limit);
  };

  const reasoning = safeText(sys2.reasoning, 280) || null;
  const suggestions = [];
  const seen = new Set();
  if (Array.isArray(sys2.suggestions)) {
    for (const item of sys2.suggestions) {
      const clean = safeText(item, 140);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      suggestions.push(clean);
      if (suggestions.length >= 3) break;
    }
  }

  if (!reasoning && suggestions.length === 0) {
    return basePhase2 ?? null;
  }
  return {
    reasoning,
    suggestions,
    model: typeof sys2.model === "string" && sys2.model.trim() ? sys2.model.trim() : null,
  };
}

export function ruleCheck(text, lang = "en") {
  const safeLang = typeof lang === "string" && VALID_LANGS.has(lang) ? lang : "en";
  const rawText = typeof text === "string" ? text : String(text ?? "");
  const claimsToBe = detectClaimsToBe(rawText);
  const matches = matchRules(rawText, safeLang);

  const signs = matches.map((m) => ({
    id: m.id,
    evidence: [...m.evidence],
    foundBy: "rules",
    official: resolveOfficial(m.id, claimsToBe),
  }));

  return {
    level: computeLevel(signs),
    claimsToBe,
    signs,
    nextStep: cloneNextStep(claimsToBe),
    doNot: protectionTips(signs, claimsToBe),
    help: [...HELP_LIST],
    explanation: null,
    lang: safeLang,
    source: "text",
    originalText: text,
    engines: ["rules"],
    verifiedSources: [],
    ragGuidance: [],
    phase2: null,
  };
}

export function mergeSystem2(result, sys2) {
  const safeBase = result && typeof result === "object" && !Array.isArray(result)
    ? result
    : ruleCheck("", "en");

  const originalText = typeof safeBase.originalText === "string"
    ? safeBase.originalText
    : String(safeBase.originalText ?? "");
  const claimsToBe = typeof safeBase.claimsToBe === "string" && NEXT_STEPS[safeBase.claimsToBe]
    ? safeBase.claimsToBe
    : "unknown";
  const baseLang = typeof safeBase.lang === "string" && VALID_LANGS.has(safeBase.lang)
    ? safeBase.lang
    : "en";

  const signs = [];
  const seenIds = new Set();
  if (Array.isArray(safeBase.signs)) {
    for (const s of safeBase.signs) {
      if (!s || typeof s !== "object" || !SIGN_ID_SET.has(s.id) || seenIds.has(s.id)) continue;
      const validEv = Array.isArray(s.evidence)
        ? s.evidence.filter((e) => typeof e === "string" && e.length > 0 && hasEvidence(originalText, e))
        : [];
      if (validEv.length === 0) continue;
      seenIds.add(s.id);
      signs.push({
        id: s.id,
        evidence: [...validEv],
        foundBy: s.foundBy === "local-model" ? "local-model" : "rules",
        official: s.official ? { ...s.official } : resolveOfficial(s.id, claimsToBe),
      });
    }
  }

  const baseLevel = Object.hasOwn(LEVEL_RANK, safeBase.level)
    ? safeBase.level
    : computeLevel(signs);

  const engines = Array.isArray(safeBase.engines)
    ? safeBase.engines.filter((e) => e === "rules" || e === "local-model")
    : ["rules"];
  if (!engines.includes("rules")) engines.unshift("rules");

  let addedFromModel = false;
  if (sys2 && typeof sys2 === "object" && !Array.isArray(sys2) && Array.isArray(sys2.extraSigns)) {
    for (const item of sys2.extraSigns) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      if (typeof item.id !== "string" || !SIGN_ID_SET.has(item.id) || seenIds.has(item.id)) continue;
      if (!Array.isArray(item.evidence)) continue;

      const validEvidence = [];
      const seenEv = new Set();
      for (const e of item.evidence) {
        if (typeof e !== "string" || !e.trim() || !hasEvidence(originalText, e)) continue;
        const key = e.toLowerCase();
        if (seenEv.has(key)) continue;
        seenEv.add(key);
        validEvidence.push(e);
        if (validEvidence.length >= MAX_EVIDENCE_PER_SIGN) break;
      }

      if (validEvidence.length > 0) {
        seenIds.add(item.id);
        signs.push({
          id: item.id,
          evidence: validEvidence,
          foundBy: "local-model",
          official: resolveOfficial(item.id, claimsToBe),
        });
        addedFromModel = true;
      }
    }
  }

  if (addedFromModel && !engines.includes("local-model")) {
    engines.push("local-model");
  }

  const recomputed = computeLevel(signs);
  const finalLevel = LEVEL_RANK[recomputed] >= LEVEL_RANK[baseLevel] ? recomputed : baseLevel;
  const rawVerified = sys2 && typeof sys2 === "object" && !Array.isArray(sys2) && Array.isArray(sys2.verifiedSources)
    ? sys2.verifiedSources
    : safeBase.verifiedSources;
  const verifiedSources = cleanVerifiedSources(rawVerified);

  const rawRag = sys2 && typeof sys2 === "object" && !Array.isArray(sys2) && Array.isArray(sys2.ragHits)
    ? sys2.ragHits
    : safeBase.ragGuidance;
  const ragGuidance = cleanRagGuidance(rawRag, verifiedSources);
  const phase2 = cleanPhase2Notes(sys2, safeBase.phase2);

  return {
    level: finalLevel,
    claimsToBe,
    signs,
    nextStep: cloneNextStep(claimsToBe),
    doNot: protectionTips(signs, claimsToBe),
    help: [...HELP_LIST],
    explanation: null,
    lang: baseLang,
    source: typeof safeBase.source === "string" && safeBase.source ? safeBase.source : "text",
    originalText: safeBase.originalText ?? originalText,
    engines,
    verifiedSources,
    ragGuidance,
    phase2,
  };
}

// The local model makes the final call between "careful" and "stop", never "safe".
// It cannot go below "careful" once System 1 found a sign, and it cannot lower a "stop"
// that both the rules and the classifier agree on.
export function applyDecision(merged, system1, rulesLevel, sys2) {
  const modelLevel = sys2?.level === "careful" || sys2?.level === "stop" ? sys2.level : null;
  if (!modelLevel || merged.signs.length === 0) return merged;
  const bothSure = rulesLevel === "stop" && system1?.band === "high";
  const level = bothSure ? "stop" : modelLevel;
  const decidedBy = level === modelLevel ? "local-model" : "system1";
  const engines = decidedBy === "local-model" && !merged.engines.includes("local-model")
    ? [...merged.engines, "local-model"]
    : merged.engines;
  return { ...merged, level, decidedBy, engines };
}

export async function check(input) {
  const { text = "", lang = "en", source = "text", useLocalAI = false, lookupOnline = false } = input ?? {};
  const base = ruleCheck(text, lang);
  base.source = typeof source === "string" && source ? source : "text";
  base.system1 = classify(base.originalText);
  base.decidedBy = "system1";
  if (!useLocalAI) return base;
  // Nothing found by either System 1 part: no need to wake the model.
  if (base.signs.length === 0 && base.system1.band === "low") return base;
  try {
    const sys2 = await explainWithLocalAI(base, { lookupOnline });
    const merged = { ...mergeSystem2(base, sys2), system1: base.system1, decidedBy: "system1" };
    return applyDecision(merged, base.system1, base.level, sys2);
  } catch {
    return base;
  }
}
