// Scripted Call Companion screen: consent notice, live line-by-line check, calm hang-up.

import { t } from "../i18n.js";
import { check } from "../engine/check.js";
import { speak, stopSpeaking } from "./tts.js";
import scenariosData from "../../data/scenarios.json" with { type: "json" };
import clipsData from "../../audio/clips.json" with { type: "json" };

const LINE_DELAY_MS = 1800;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function splitTextToLines(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  const parts = text
    .split(/(?<=[.!?।۔])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [text.trim()];
}

function normalizeLines(rawLines, fallbackText) {
  if (Array.isArray(rawLines) && rawLines.length > 0) {
    const cleaned = rawLines
      .map((item) => (typeof item === "string" ? item : item?.text || ""))
      .map((line) => line.trim())
      .filter(Boolean);
    if (cleaned.length > 0) return cleaned;
  }
  return splitTextToLines(fallbackText);
}

function resolveScenarios(requestedId) {
  const rawScenarios = Array.isArray(scenariosData)
    ? scenariosData
    : scenariosData?.scenarios || [];
  const rawClips = clipsData?.clips || [];

  const scenarioById = new Map();
  for (const item of rawScenarios) {
    if (item?.id) scenarioById.set(item.id, item);
  }

  const resolved = [];
  const seen = new Set();

  for (const clip of rawClips) {
    const id = clip.scenarioId || clip.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const matched = scenarioById.get(id);
    const lines = normalizeLines(
      matched?.lines || clip.lines,
      matched?.text || clip.transcript || "",
    );
    resolved.push({
      id,
      lang: matched?.lang || clip.lang || "en",
      title: matched?.title || clip.title || id,
      lines,
    });
  }

  if (requestedId && !seen.has(requestedId) && scenarioById.has(requestedId)) {
    const extra = scenarioById.get(requestedId);
    resolved.unshift({
      id: extra.id,
      lang: extra.lang || "en",
      title: extra.title || extra.id,
      lines: normalizeLines(extra.lines, extra.text || ""),
    });
  }

  return resolved;
}

export function startCallCompanion(
  container,
  { scenarioId = "grandparent-en", lang = "en", useLocalAI = false, demo, extraScenario, onResult } = {},
) {
  container.replaceChildren();

  const scenarios = demo ? [demo] : resolveScenarios(scenarioId).filter(item => item.lang === lang);
  if (extraScenario) scenarios.unshift(extraScenario);
  let selectedId = scenarios.some((s) => s.id === scenarioId)
    ? scenarioId
    : scenarios[0]?.id || "grandparent-en";

  let stopped = false;
  let hungUp = false;
  let waitTimer = null;
  let resolveWait = null;
  let accumulatedText = "";

  function clearWait() {
    if (waitTimer !== null) {
      clearTimeout(waitTimer);
      waitTimer = null;
    }
    if (resolveWait) {
      const fn = resolveWait;
      resolveWait = null;
      fn();
    }
  }

  function waitForNextStep(ms) {
    clearWait();
    return new Promise((resolve) => {
      resolveWait = resolve;
      waitTimer = setTimeout(() => {
        waitTimer = null;
        resolveWait = null;
        resolve();
      }, ms);
    });
  }

  let endClip;
  function playClip(index) {
    return new Promise((resolve) => {
      const audio = new Audio(`./audio/family-demo-${index}.wav`);
      const finish = () => {
        if (endClip !== finish) return;
        endClip = null;
        audio.pause();
        resolve();
      };
      endClip = finish;
      audio.onended = finish;
      audio.onerror = finish;
      audio.play().catch(finish);
    });
  }

  function stop() {
    stopped = true;
    clearWait();
    endClip?.();
    stopSpeaking();
  }

  const root = el("section", "call-companion");
  root.setAttribute("dir", lang === "ur" ? "rtl" : "ltr");
  root.appendChild(el("h2", "call-heading", t("call.heading", lang)));
  root.appendChild(el("p", "call-honest-note", t("call.honest-note", lang)));

  const stage = el("div", "call-stage");
  root.appendChild(stage);
  container.appendChild(root);

  function renderConsentGate() {
    stage.replaceChildren();
    const gate = el("div", "call-consent-gate");
    gate.appendChild(el("h3", "call-consent-title", t("call.consent-title", lang)));
    gate.appendChild(el("p", "call-consent-body", t("call.consent-body", lang)));

    const selectorRow = el("div", "call-scenario-row");
    const selectId = "call-scenario-select";
    const label = el("label", "call-scenario-label", t("call.scenario-label", lang));
    label.setAttribute("for", selectId);

    const select = el("select", "call-scenario-select");
    select.id = selectId;
    for (const item of scenarios) {
      if (item !== extraScenario && item.lang !== "en") item.title = t(`example.${item.id}`, lang);
      const option = el("option", null, item.title);
      option.value = item.id;
      if (item.id === selectedId) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener("change", () => {
      selectedId = select.value;
    });

    selectorRow.appendChild(label);
    selectorRow.appendChild(select);
    if (!demo && scenarios.length > 1) gate.appendChild(selectorRow);

    const acceptBtn = el("button", "btn-primary call-consent-btn", t("call.consent-accept", lang));
    acceptBtn.type = "button";
    acceptBtn.addEventListener("click", () => {
      acceptBtn.disabled = true;
      select.disabled = true;
      endClip?.();
      stopSpeaking();
      if (stopped) return;
      const chosen = scenarios.find((s) => s.id === selectedId) || scenarios[0];
      if (chosen) {
        startLiveCall(chosen);
      }
    });

    gate.appendChild(acceptBtn);
    stage.appendChild(gate);

    // Speak consent notice on start when browser speech allows it.
    if (!demo) speak(t("call.consent-body", lang), lang);
  }

  function renderSigns(signsListEl, levelBannerEl, result) {
    const level = result?.level || "no-signs-found";
    levelBannerEl.dataset.level = level;
    levelBannerEl.textContent = t(`level.${level}`, lang);

    const nodes = [];
    for (const sign of result?.signs || []) {
      const badge = el("li", "call-sign-badge", t(`sign.${sign.id}`, lang));
      nodes.push(badge);
    }
    signsListEl.replaceChildren(...nodes);
  }

  async function startLiveCall(scenario) {
    stage.replaceChildren();
    hungUp = false;
    accumulatedText = "";

    const liveBox = el("div", "call-live");
    const statusEl = el("div", "call-live-status", t("call.live-status", lang));
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");

    const callerEl = el(
      "div",
      "call-caller-label",
      `${t("call.caller-label", lang)}: ${scenario.title}`,
    );

    const levelBannerEl = el(
      "div",
      "call-level-banner",
      t("level.no-signs-found", lang),
    );
    levelBannerEl.dataset.level = "no-signs-found";
    levelBannerEl.setAttribute("aria-live", "polite");

    const transcriptEl = el("div", "call-transcript");
    transcriptEl.setAttribute("aria-live", "polite");

    const signsHeadingEl = el("h3", "call-signs-heading", t("call.signs-live", lang));
    const signsListEl = el("ul", "call-signs-list");

    const actionsEl = el("div", "call-actions");
    const hangupBtn = el("button", "btn-danger call-hangup-btn", t("call.hangup-btn", lang));
    hangupBtn.type = "button";

    const nextBtn = el("button", "btn-secondary call-next-btn", t("demo.next", lang));
    nextBtn.type = "button";
    nextBtn.addEventListener("click", () => {
      endClip?.();
      stopSpeaking();
      clearWait();
    });

    hangupBtn.addEventListener("click", async () => {
      if (hungUp) return;
      hungUp = true;
      hangupBtn.disabled = true;
      nextBtn.disabled = true;
      clearWait();
      endClip?.();
      stopSpeaking();

      const finalResult = await check({
        text: accumulatedText,
        lang: scenario.lang,
        source: "call",
        useLocalAI,
      });
      if (stopped) return;

      renderSigns(signsListEl, levelBannerEl, finalResult);

      const viewResultBtn = el(
        "button",
        "btn-primary call-view-result",
        t("call.view-result", lang),
      );
      viewResultBtn.type = "button";
      viewResultBtn.addEventListener("click", () => {
        onResult?.(finalResult);
      });
      actionsEl.appendChild(viewResultBtn);

      onResult?.(finalResult);
    });

    actionsEl.appendChild(hangupBtn);
    actionsEl.appendChild(nextBtn);

    liveBox.appendChild(statusEl);
    liveBox.appendChild(callerEl);
    liveBox.appendChild(levelBannerEl);
    liveBox.appendChild(transcriptEl);
    liveBox.appendChild(signsHeadingEl);
    liveBox.appendChild(signsListEl);
    liveBox.appendChild(actionsEl);
    stage.appendChild(liveBox);

    const lines = scenario.lines || [];
    for (let i = 0; i < lines.length; i++) {
      if (stopped || hungUp) return;

      const lineText = lines[i];
      transcriptEl.appendChild(el("p", "call-line", lineText));
      accumulatedText = accumulatedText ? `${accumulatedText} ${lineText}` : lineText;

      const liveResult = await check({
        text: accumulatedText,
        lang: scenario.lang,
        source: "call",
        useLocalAI: false,
      });
      if (stopped || hungUp) return;

      renderSigns(signsListEl, levelBannerEl, liveResult);

      await Promise.all([
        scenario.audioUrl ? playClip(i) : speak(lineText, scenario.lang),
        waitForNextStep(LINE_DELAY_MS),
      ]);
    }

    if (!stopped && !hungUp) {
      nextBtn.disabled = true;
    }
  }

  renderConsentGate();
  return { stop };
}
