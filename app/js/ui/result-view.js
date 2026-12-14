import { t, translateLocally } from "../i18n.js";
import { speak, stopSpeaking, canSpeak } from "../voice/tts.js";

const VALID_LEVELS = new Set(["stop", "careful", "no-signs-found"]);
const DEFAULT_DONOT = ["verify"];
const SVG_NS = "http://www.w3.org/2000/svg";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function isSafeHttpUrl(url) {
  if (typeof url !== "string" || !url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function createLevelIcon(level) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "level-icon");
  svg.setAttribute("width", "32");
  svg.setAttribute("height", "32");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2.4");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");

  const addShape = (tag, attrs) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  };

  if (level === "stop") {
    addShape("polygon", { points: "7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2" });
    addShape("line", { x1: "12", y1: "8", x2: "12", y2: "13" });
    addShape("line", { x1: "12", y1: "16.5", x2: "12.01", y2: "16.5" });
  } else if (level === "careful") {
    addShape("path", { d: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" });
    addShape("line", { x1: "12", y1: "9", x2: "12", y2: "13" });
    addShape("line", { x1: "12", y1: "17", x2: "12.01", y2: "17" });
  } else {
    addShape("circle", { cx: "12", cy: "12", r: "10" });
    addShape("line", { x1: "12", y1: "16", x2: "12", y2: "12" });
    addShape("line", { x1: "12", y1: "8", x2: "12.01", y2: "8" });
  }

  return svg;
}

function findEvidenceRanges(text, signs) {
  if (!text || !Array.isArray(signs) || signs.length === 0) return [];
  const terms = new Set();
  for (const sign of signs) {
    if (!Array.isArray(sign?.evidence)) continue;
    for (const item of sign.evidence) {
      if (typeof item === "string" && item.trim().length > 0) terms.add(item);
    }
  }
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  const lowerText = text.toLowerCase();
  const sameLengthLower = lowerText.length === text.length;
  const intervals = [];

  for (const term of sorted) {
    let foundExact = false;
    let idx = text.indexOf(term);
    while (idx !== -1) {
      foundExact = true;
      intervals.push({ start: idx, end: idx + term.length });
      idx = text.indexOf(term, idx + term.length);
    }
    if (!foundExact && sameLengthLower) {
      const lowerTerm = term.toLowerCase();
      if (lowerTerm.length === term.length) {
        let lIdx = lowerText.indexOf(lowerTerm);
        while (lIdx !== -1) {
          intervals.push({ start: lIdx, end: lIdx + lowerTerm.length });
          lIdx = lowerText.indexOf(lowerTerm, lIdx + lowerTerm.length);
        }
      }
    }
  }

  if (intervals.length === 0) return [];
  intervals.sort((a, b) => a.start - b.start || b.end - a.end);

  const merged = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const cur = intervals[i];
    const prev = merged[merged.length - 1];
    if (cur.start <= prev.end) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

function appendHighlightedText(parent, text, signs) {
  const ranges = findEvidenceRanges(text, signs);
  if (ranges.length === 0) {
    parent.appendChild(document.createTextNode(text));
    return;
  }
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      parent.appendChild(document.createTextNode(text.slice(cursor, range.start)));
    }
    const mark = el("mark", "evidence-mark", text.slice(range.start, range.end));
    parent.appendChild(mark);
    cursor = range.end;
  }
  if (cursor < text.length) {
    parent.appendChild(document.createTextNode(text.slice(cursor)));
  }
}

async function copyText(value) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fallback below for restricted contexts
    }
  }
  const helper = document.createElement("textarea");
  helper.value = value;
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  document.body.appendChild(helper);
  helper.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  }
  helper.remove();
  return copied;
}

function senderLine(claimsId, lang) {
  if (claimsId === "unknown") return t("result.unknown", lang);
  return t("result.claims-prefix", lang) + " " + t(`claims.${claimsId}`, lang);
}

function buildSpeechSummary(result, lang, level, claimsId, signs, tips) {
  const parts = [
    t(`warning.${level}`, lang),
    t(`level.${level}`, lang),
    senderLine(claimsId, lang),
  ];
  if (signs.length > 0) {
    parts.push(`${t("result.signs-heading", lang)}:`);
    for (const sign of signs) {
      parts.push(t(`sign.${sign.id}`, lang));
    }
  } else {
    parts.push(t("result.no-signs-body", lang));
  }
  if (result?.nextStep?.id) {
    parts.push(`${t("result.next-step-heading", lang)}: ${t(`next.${result.nextStep.id}`, lang)}.`);
  }
  parts.push(t("result.donot-heading", lang), ...tips, t("notice.not-proof", lang));
  return parts.map((part) => part.replace(/([.!?。।۔])\.+$/u, "$1")).join("\n");
}

function createHelpRow(label, links) {
  const li = el("li", "help-item");
  li.appendChild(el("span", "help-label", label));
  if (links.length > 0) {
    const linkWrap = el("div", "help-links");
    for (const item of links) {
      const a = el("a", "help-link", item.text);
      a.href = item.href;
      if (item.external) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      linkWrap.appendChild(a);
    }
    li.appendChild(linkWrap);
  }
  return li;
}

function disclosure(section, open = false, count) {
  const details = el("details", "fold");
  const summary = el("summary");
  summary.appendChild(section.querySelector("h3"));
  if (count !== undefined) summary.appendChild(el("span", "fold-count", count));
  details.open = open;
  details.append(summary, section);
  return details;
}

function textLanguage(text, fallback) {
  if (/\p{Script=Devanagari}/u.test(text)) return "hi";
  if (/\p{Script=Gujarati}/u.test(text)) return "gu";
  if (/\p{Script=Arabic}/u.test(text)) return "ur";
  if (/\p{Script=Han}/u.test(text)) return "zh";
  return /[a-z]/i.test(text) ? "en" : fallback;
}

// Never replace the original evidence or use a translation to make a decision.
async function showTranslation(node, text, source, target) {
  node.textContent = t("settings.status-checking", target);
  const translated = await translateLocally(text, source, target);
  node.textContent = translated || t("translation.unavailable", target);
}

function buildVerifiedSection(verifiedSources, ragGuidance, lang) {
  const combined = [
    ...verifiedSources.map((s) => ({ ...s, _isVerifiedWeb: true })),
    ...ragGuidance.map((s) => ({ ...s, _isVerifiedWeb: false })),
  ];
  if (combined.length === 0) return null;

  const hasWeb = verifiedSources.length > 0;
  const section = el("section", "result-section verified-section");
  section.appendChild(
    el("h3", "result-section-heading", t(hasWeb ? "result.verified-heading" : "result.rag-heading", lang)),
  );
  section.appendChild(
    el("p", "field-hint verified-privacy", t(hasWeb ? "result.verified-privacy" : "notice.privacy-local", lang)),
  );

  const list = el("ul", "verified-list");
  for (const source of combined) {
    const card = el("li", "verified-card");
    const head = el("div", "verified-head");

    let host = "";
    const hasLink = isSafeHttpUrl(source.url);
    if (hasLink) {
      try {
        host = new URL(source.url).hostname.replace(/^www\./, "");
      } catch {
        host = "";
      }
    }

    const orgText = typeof source.org === "string" && source.org.trim() ? source.org.trim() : host;
    head.appendChild(el("span", "verified-org", orgText));
    const badgeKey = source._isVerifiedWeb ? "result.verified-badge" : "result.rag-local-badge";
    head.appendChild(el("span", "verified-badge", t(badgeKey, lang)));
    card.appendChild(head);

    if (typeof source.title === "string" && source.title.trim()) {
      card.appendChild(el("h4", "verified-title", source.title.trim()));
    }
    if (typeof source.summary === "string" && source.summary.trim()) {
      card.appendChild(el("p", "verified-summary", source.summary.trim()));
    }

    if (hasLink) {
      const link = el("a", "verified-link");
      link.href = source.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.appendChild(el("span", "verified-link-label", t("result.verified-open", lang)));
      if (host) {
        const domain = el("span", "verified-link-domain", host);
        domain.setAttribute("dir", "ltr");
        link.appendChild(domain);
      }
      card.appendChild(link);
    }
    list.appendChild(card);
  }

  section.appendChild(list);
  return section;
}

function buildPhase2Section(phase2, lang) {
  if (!phase2 || typeof phase2 !== "object") return null;
  const reasoning = typeof phase2.reasoning === "string" ? phase2.reasoning.trim() : "";
  const suggestions = Array.isArray(phase2.suggestions)
    ? phase2.suggestions.filter((s) => typeof s === "string" && s.trim())
    : [];
  if (!reasoning && suggestions.length === 0) return null;

  const section = el("section", "result-section phase2-section");
  section.appendChild(el("h3", "result-section-heading", t("result.phase2-heading", lang)));

  if (reasoning) {
    const reasonBox = el("div", "phase2-block");
    reasonBox.appendChild(el("p", "phase2-label", t("result.phase2-reasoning", lang)));
    reasonBox.appendChild(el("p", "phase2-reasoning", reasoning));
    section.appendChild(reasonBox);
  }

  if (suggestions.length > 0) {
    const suggBox = el("div", "phase2-block");
    suggBox.appendChild(el("p", "phase2-label", t("result.phase2-suggestions", lang)));
    const list = el("ul", "phase2-suggestions");
    for (const item of suggestions) {
      list.appendChild(el("li", "phase2-suggestion-item", item.trim()));
    }
    suggBox.appendChild(list);
    section.appendChild(suggBox);
  }

  return section;
}

let previousVoiceListener;

export function renderResult(container, result, lang) {
  if (!container) return;
  stopSpeaking();
  container.replaceChildren();

  const rawLevel = result?.level;
  const level = VALID_LEVELS.has(rawLevel) ? rawLevel : "no-signs-found";
  const claimsId = result?.claimsToBe || "unknown";
  const signs = Array.isArray(result?.signs) ? result.signs : [];
  const doNotIds = Array.isArray(result?.doNot) && result.doNot.length > 0 ? result.doNot : DEFAULT_DONOT;
  const originalText = typeof result?.originalText === "string" ? result.originalText : "";
  const tips = doNotIds.map(id => t(`donot.${id}`, lang));
  const verifiedSources = Array.isArray(result?.verifiedSources)
    ? result.verifiedSources.filter((s) => s && s.accessible === true && isSafeHttpUrl(s.url))
    : [];
  const ragGuidance = Array.isArray(result?.ragGuidance)
    ? result.ragGuidance.filter((s) => s && typeof s.summary === "string" && s.summary.trim())
    : [];

  const shell = el("div", "result-shell");

  // 1 & 2. Level banner + Who it claims to be
  const banner = el("section", `level-banner level-${level}`);
  const bannerHead = el("div", "level-banner-head");
  const titleWrap = el("div", "level-title-wrap");
  titleWrap.appendChild(createLevelIcon(level));
  const heading = el("h2", "level-heading");
  heading.append(el("span", "warning-label", t(`warning.${level}`, lang)),
    el("span", "warning-message", t(`level.${level}`, lang)));
  heading.tabIndex = -1;
  titleWrap.appendChild(heading);
  bannerHead.appendChild(titleWrap);

  banner.append(bannerHead, el("p", "level-claims", senderLine(claimsId, lang)));
  shell.appendChild(banner);

  // 3. Warning signs found
  const signsSection = el("section", "result-section");
  signsSection.appendChild(el("h3", "result-section-heading", t("result.signs-heading", lang)));

  if (signs.length === 0) {
    signsSection.appendChild(el("p", "body-copy", t("result.no-signs-body", lang)));
  } else {
    const list = el("ul", "signs-list");
    for (const sign of signs) {
      const item = el("li", "sign-card");
      const signHead = el("div", "sign-head");
      signHead.appendChild(el("h4", "sign-title", t(`sign.${sign.id}`, lang)));

      if (sign.foundBy === "local-model") {
        signHead.appendChild(el("span", "sign-source-badge is-ai", t("result.found-by-ai", lang)));
      }
      item.appendChild(signHead);

      if (Array.isArray(sign.evidence) && sign.evidence.length > 0) {
        const evRow = el("div", "evidence-row");
        evRow.appendChild(el("span", "evidence-label", t("result.evidence-label", lang)));
        for (const ev of sign.evidence) {
          evRow.appendChild(el("span", "evidence-chip", ev));
        }
        item.appendChild(evRow);
      }

      if (sign.official) {
        const officialBox = el("details", "official-box");
        const orgName = sign.official.org || "";
        officialBox.appendChild(
          el("summary", "official-org-label", t("result.what-org-says", lang, { org: orgName })),
        );
        if (sign.official.quoteKey) {
          officialBox.appendChild(el("p", "official-quote", t(sign.official.quoteKey, lang)));
        }
        if (isSafeHttpUrl(sign.official.url)) {
          const link = el("a", "official-link", t("result.source-link", lang));
          link.href = sign.official.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          officialBox.appendChild(link);
        }
        item.appendChild(officialBox);
      }

      list.appendChild(item);
    }
    signsSection.appendChild(list);
  }

  // 4. One next step
  const nextSection = el("section", "result-section");
  nextSection.appendChild(el("h3", "result-section-heading", t("result.next-step-heading", lang)));
  const nextId = result?.nextStep?.id || "verify-independently";
  const nextLabel = t(`next.${nextId}`, lang);
  const nextUrl = result?.nextStep?.url;

  if (["verify-ircc", "verify-cra", "verify-service-canada"].includes(nextId) && isSafeHttpUrl(nextUrl)) {
    const nextLink = el("a", "btn btn-primary next-step-btn", nextLabel);
    nextLink.href = nextUrl;
    nextLink.target = "_blank";
    nextLink.rel = "noopener noreferrer";
    nextSection.appendChild(nextLink);
  } else {
    nextSection.appendChild(el("p", "next-step-text", nextLabel));
  }

  // 5. Do not list
  const doNotSection = el("section", "result-section");
  doNotSection.appendChild(el("h3", "result-section-heading", t("result.donot-heading", lang)));
  const doNotList = el("ul", "donot-list");
  for (const tip of tips) doNotList.appendChild(el("li", "", tip));
  doNotSection.appendChild(doNotList);

  // 6. Read aloud + Original message with highlighted evidence
  const origSection = el("section", "result-section");
  const readWrap = el("section", "read-aloud-row");
  const origHeadRow = el("div", "action-row");
  const readBtn = el("button", "btn btn-secondary", t("result.read-aloud", lang));
  readBtn.type = "button";
  const ttsNotice = el("p", "field-hint", t("result.tts-unavailable", lang));
  const refreshVoice = () => {
    readBtn.disabled = !canSpeak(lang);
    ttsNotice.hidden = !readBtn.disabled;
  };
  globalThis.speechSynthesis?.removeEventListener?.("voiceschanged", previousVoiceListener);
  previousVoiceListener = refreshVoice;
  refreshVoice();
  globalThis.speechSynthesis?.addEventListener?.("voiceschanged", refreshVoice);
  globalThis.addEventListener?.("pc-tts-ready", refreshVoice, { once: true });
  let readingId = 0;

  let speaking = false;
  const resetReadButton = () => {
    speaking = false;
    readBtn.textContent = t("result.read-aloud", lang);
    readBtn.setAttribute("aria-pressed", "false");
  };
  readBtn.setAttribute("aria-pressed", "false");

  readBtn.addEventListener("click", async () => {
    const id = ++readingId;
    if (speaking) {
      stopSpeaking();
      resetReadButton();
      return;
    }
    if (!canSpeak(lang)) {
      ttsNotice.hidden = false;
      return;
    }
    speaking = true;
    readBtn.textContent = t("result.stop-reading", lang);
    readBtn.setAttribute("aria-pressed", "true");
    try {
      const speechText = buildSpeechSummary(result, lang, level, claimsId, signs, tips);
      const ok = await speak(speechText, lang);
      if (id === readingId) ttsNotice.hidden = ok;
    } catch {
      ttsNotice.hidden = false;
    } finally {
      if (id === readingId) resetReadButton();
    }
  });

  origHeadRow.appendChild(readBtn);
  readWrap.appendChild(origHeadRow);
  readWrap.appendChild(ttsNotice);

  origSection.appendChild(el("h3", "result-section-heading", t("result.original-heading", lang)));
  const blockquote = el("blockquote", "original-message");
  blockquote.setAttribute("dir", "auto");
  appendHighlightedText(blockquote, originalText, signs);
  origSection.appendChild(blockquote);
  if (result.lang && result.lang !== lang && originalText) {
    const translated = el("p", "body-copy");
    translated.setAttribute("role", "status");
    origSection.append(el("h4", "phase2-label", t("translation.label", lang)), translated);
    showTranslation(translated, originalText, result.lang, lang);
  }

  // 7. Ask someone I trust
  const shareSection = el("section", "result-section");
  shareSection.appendChild(el("h3", "result-section-heading", t("result.share-heading", lang)));
  const summaryText = t("result.share-template", lang, {
    claims: t(`claims.${claimsId}`, lang),
    count: String(signs.length),
  });
  shareSection.appendChild(el("p", "share-preview", summaryText));

  const shareRow = el("div", "action-row");
  const copyBtn = el("button", "btn btn-secondary", t("result.share-btn", lang));
  copyBtn.type = "button";
  const copyStatus = el("span", "field-hint", "");
  copyStatus.setAttribute("role", "status");
  copyStatus.setAttribute("aria-live", "polite");

  copyBtn.addEventListener("click", async () => {
    const ok = await copyText(summaryText);
    if (ok) {
      copyBtn.textContent = t("action.copied", lang);
      copyStatus.textContent = t("action.copied", lang);
    }
  });

  shareRow.appendChild(copyBtn);
  shareRow.appendChild(copyStatus);
  shareSection.appendChild(shareRow);

  // 8. Report it
  const reportSection = el("section", "result-section");
  reportSection.id = "result-report-section";
  reportSection.appendChild(el("h3", "result-section-heading", t("result.report-heading", lang)));

  const helpList = el("ul", "help-list");
  helpList.appendChild(
    createHelpRow(t("help.cafc", lang), [
      { text: "1-888-495-8501", href: "tel:18884958501", external: false },
      { text: "antifraudcentre-centreantifraude.ca", href: "https://antifraudcentre-centreantifraude.ca", external: true },
    ]),
  );
  helpList.appendChild(createHelpRow(t("help.bank", lang), []));
  helpList.appendChild(
    createHelpRow(t("help.police", lang), [
      { text: "416-808-2222", href: "tel:4168082222", external: false },
    ]),
  );
  helpList.appendChild(
    createHelpRow(t("help.211", lang), [
      { text: "211", href: "tel:211", external: false },
      { text: "211ontario.ca", href: "https://211ontario.ca", external: true },
    ]),
  );
  reportSection.appendChild(helpList);

  const phase2Section = buildPhase2Section(result?.phase2, lang);
  const verifiedSection = buildVerifiedSection(verifiedSources, ragGuidance, lang);

  nextSection.appendChild(readWrap);
  shell.append(nextSection, disclosure(doNotSection, true), origSection,
    disclosure(signsSection, true, signs.length));
  if (phase2Section) {
    for (const node of phase2Section.querySelectorAll(".phase2-reasoning, .phase2-suggestion-item")) {
      const source = textLanguage(node.textContent, result.lang);
      if (source !== lang) showTranslation(node, node.textContent, source, lang);
    }
    shell.appendChild(disclosure(phase2Section));
  }
  if (verifiedSection) {
    for (const node of verifiedSection.querySelectorAll(".verified-summary, .verified-title")) {
      const source = textLanguage(node.textContent, "en");
      if (source !== lang) showTranslation(node, node.textContent, source, lang);
    }
    shell.appendChild(disclosure(verifiedSection));
  }
  shell.append(disclosure(shareSection), disclosure(reportSection));

  // 9. Honesty line
  const honestyBox = el("section", "honesty-box");
  honestyBox.appendChild(el("p", "", t("notice.not-proof", lang)));
  honestyBox.appendChild(el("p", "", t("notice.made-up", lang)));
  shell.appendChild(honestyBox);

  container.appendChild(shell);
  heading.focus();
}
