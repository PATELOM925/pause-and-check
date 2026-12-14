import { createDemo, familyDemo, drawMessage } from "./demo.js";
import { LANGS, t, getLangDir } from "./i18n.js";
import { check } from "./engine/check.js";
import { FILE_ACCEPT, readFileLocally, readerMissesLanguage } from "./file-read.js";
import { transcribe, record } from "./voice/stt.js";
import { speak, stopSpeaking, setNeuralLanguages } from "./voice/tts.js";
import { startCallCompanion } from "./voice/call-companion.js";
import { renderResult } from "./ui/result-view.js";
import scenariosData from "../data/scenarios.json" with { type: "json" };
import clipsData from "../audio/clips.json" with { type: "json" };

const SAFEWORD_KEY = "pac_safeword";

const state = {
  lang: "en",
  screen: "home",
  returnScreen: "home",
  useLocalAI: false,
  lookupOnline: false,
  health: { rules: true, ollama: false, whisper: false },
  healthChecking: false,
  aiStarting: false,
  activeCall: null,
  activeRecorder: null,
  recording: false,
  lastResult: null,
  previewUrl: null,
  fileRead: null,
};

const { showDemo, closeDemo, updateDemoNext, wireDemo } = createDemo({
  state, byId, showMsg, showScreen, showResult, stopActiveCall, runCheck,
});

const scenarios = Array.isArray(scenariosData)
  ? scenariosData
  : Array.isArray(scenariosData?.scenarios)
    ? scenariosData.scenarios
    : [];

const clips = Array.isArray(clipsData)
  ? clipsData
  : Array.isArray(clipsData?.clips)
    ? clipsData.clips
    : [];

function byId(id) {
  return document.getElementById(id);
}

function isServiceUp(val) {
  if (typeof val === "boolean") return val;
  if (val && typeof val === "object") {
    return Boolean(val.ok ?? val.up ?? val.available ?? val.running ?? val.ready);
  }
  return false;
}

function exampleTitle(item) {
  return item.lang === "en" ? item.title : t(`example.${item.id}`, item.lang);
}

function resolveClipUrl(clip) {
  const raw = clip?.audioUrl || clip?.file || clip?.url || clip?.src || clip?.path || "";
  if (!raw) return "";
  if (raw.startsWith("./") || raw.startsWith("/") || raw.startsWith("audio/")) {
    return raw.startsWith("audio/") ? `./${raw}` : raw;
  }
  return `./audio/${raw}`;
}

function showStatus(el, key) {
  el.dataset.key = key;
  showMsg(el, t(key, state.lang));
}

function showMsg(el, text) {
  if (!el) return;
  if (el.classList.contains("error-msg")) {
    const input = document.querySelector('textarea[aria-describedby="' + el.id + '"]');
    if (input) input.setAttribute("aria-invalid", String(Boolean(text)));
  }
  if (!text) {
    el.textContent = "";
    el.hidden = true;
    return;
  }
  el.textContent = text;
  el.hidden = false;
}

function updatePrivacy() {
  byId("privacy-detail").textContent = t(state.lookupOnline ? "privacy.lookup" : "privacy.offline", state.lang);
}

function applyTranslations() {
  const { lang } = state;
  document.documentElement.lang = lang;
  document.documentElement.dir = getLangDir(lang);
  document.title = t("app.title", lang);

  for (const el of document.querySelectorAll("[data-i18n]")) {
    el.textContent = t(el.dataset.i18n, lang);
  }
  for (const el of document.querySelectorAll("[data-i18n-placeholder]")) {
    el.placeholder = t(el.dataset.i18nPlaceholder, lang);
  }

  const picker = byId("language");
  picker.value = lang;
  picker.setAttribute("aria-label", t("home.lang-prompt", lang));
  document.querySelector(".nav-link").href = "card.html?lang=" + lang;
  document.querySelector(".top-nav").setAttribute("aria-label", t("app.title", lang));
  byId("demo-choices").setAttribute("aria-label", t("demo.title", lang));
  byId("demo-image").setAttribute("aria-label", t("channel.picture", lang));
  byId("lang-review-banner").hidden = lang === "en";
  byId("file-lang-note").hidden = !readerMissesLanguage(state.fileRead, lang);
  updatePrivacy();
  for (const error of document.querySelectorAll(".error-msg:not([hidden])")) {
    showMsg(error, t("text.empty-error", lang));
  }
  for (const status of document.querySelectorAll(".status-msg")) {
    if (!status.hidden && status.dataset.key) showMsg(status, t(status.dataset.key, lang));
  }

  const recordBtn = byId("btn-record-toggle");
  if (recordBtn) {
    recordBtn.textContent = t(state.recording ? "voice.record-stop" : "voice.record-start", lang);
  }
}

function renderExampleButtons(container, fromScreen) {
  if (!container) return;
  container.replaceChildren();
  for (const scenario of scenarios) {
    if (!scenario?.text || scenario.lang !== state.lang) continue;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "example-btn";
    btn.textContent = exampleTitle(scenario);
    btn.addEventListener("click", async () => {
      const textInput = byId("text-input");
      if (textInput) textInput.value = scenario.text;
      showMsg(byId("text-error"), "");
      state.returnScreen = fromScreen === "home" ? "text" : fromScreen;
      await runCheck({
        text: scenario.text,
        lang: scenario.lang || state.lang,
        source: "text",
      });
    });
    container.appendChild(btn);
  }
}

function renderExamples() {
  renderExampleButtons(byId("home-examples-list"), "home");
  renderExampleButtons(byId("text-examples-list"), "text");
}

function renderClips() {
  const container = byId("voice-clips-list");
  if (!container) return;
  container.replaceChildren();

  const available = [familyDemo(state.lang), ...clips.filter(clip => clip.lang === state.lang)];
  for (const clip of available) {
    const card = document.createElement("div");
    card.className = "clip-card";

    const title = document.createElement("p");
    title.className = "clip-title";
    title.textContent = clip.title && clip.id === "family-demo" ? clip.title : exampleTitle(clip);
    card.appendChild(title);

    const clipUrl = resolveClipUrl(clip);
    if (clipUrl) {
      const audio = document.createElement("audio");
      audio.className = "clip-audio";
      audio.controls = true;
      audio.preload = "none";
      audio.src = clipUrl;
      card.appendChild(audio);
    }

    if (!clipUrl) {
      const listen = document.createElement("button");
      listen.type = "button";
      listen.className = "btn btn-secondary";
      listen.textContent = t("demo.listen", state.lang);
      listen.addEventListener("click", async () => {
        if (!await speak(clip.transcript, clip.lang) && clip.lang === state.lang) {
          showStatus(byId("voice-status"), "result.tts-unavailable");
        }
      });
      card.appendChild(listen);
    }

    const row = document.createElement("div");
    row.className = "action-row";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-secondary";
    btn.textContent = t("action.try-example", state.lang);
    btn.addEventListener("click", () => handleClipTranscribe(clip, clipUrl));
    row.appendChild(btn);
    card.appendChild(row);

    container.appendChild(card);
  }
}

async function handleClipTranscribe(clip, clipUrl) {
  const statusEl = byId("voice-status");
  const transcriptEl = byId("voice-transcript");
  showMsg(byId("voice-error"), "");
  if (clip.id === "family-demo") {
    transcriptEl.value = clip.transcript;
    showStatus(statusEl, "demo.script");
    return;
  }
  showStatus(statusEl, "voice.transcribing");

  let blob = new Blob([], { type: "audio/wav" });
  if (clipUrl) {
    try {
      const resp = await fetch(clipUrl);
      if (resp.ok) blob = await resp.blob();
    } catch {
      // Fallback to empty blob so script transcript still works offline
    }
  }

  const fallback = clip?.transcript || clip?.fallbackTranscript || clip?.text || "";
  try {
    const res = await transcribe(blob, {
      langHint: clip?.lang || state.lang,
      fallbackTranscript: fallback,
    });
    if (clip.lang !== state.lang) return;
    if (transcriptEl) transcriptEl.value = res?.text || fallback;
    const engineKey = res?.engine === "whisper" ? "voice.engine-whisper" : res?.text ? "voice.engine-script" : "voice.failed";
    showStatus(statusEl, engineKey);
  } catch {
    if (clip.lang !== state.lang) return;
    if (transcriptEl && fallback) transcriptEl.value = fallback;
    if (fallback) showStatus(statusEl, "voice.engine-script");
    else showMsg(statusEl, "");
  }
}

function renderHealthStatus() {
  const rulesBadge = byId("status-rules-badge");
  const ollamaBadge = byId("status-ollama-badge");
  const whisperBadge = byId("status-whisper-badge");
  const dot = byId("header-health-dot");

  if (rulesBadge) {
    rulesBadge.textContent = t("settings.status-on", state.lang);
    rulesBadge.className = "health-badge is-on";
  }

  const setBadge = (badge, isOn) => {
    if (!badge) return;
    if (state.healthChecking) {
      badge.textContent = t("settings.status-checking", state.lang);
      badge.className = "health-badge is-checking";
      return;
    }
    badge.textContent = t(isOn ? "settings.status-on" : "settings.status-off", state.lang);
    badge.className = `health-badge ${isOn ? "is-on" : "is-off"}`;
  };

  const aiKey = state.aiStarting ? "settings.starting"
    : !state.useLocalAI ? "settings.disabled"
    : state.healthChecking ? "settings.status-checking"
    : state.health.ollama ? "settings.enabled" : "settings.unavailable";
  byId("ai-state").textContent = t(aiKey, state.lang);
  if (state.aiStarting || !state.useLocalAI) {
    ollamaBadge.textContent = t(aiKey, state.lang);
    ollamaBadge.className = "health-badge " + (state.aiStarting ? "is-checking" : "is-off");
  } else {
    setBadge(ollamaBadge, state.health.ollama);
  }
  setBadge(whisperBadge, state.health.whisper);

  if (dot) {
    dot.classList.remove("is-online", "is-partial", "is-offline");
    if ((!state.useLocalAI || state.health.ollama) && state.health.whisper) {
      dot.classList.add("is-online");
    } else if ((state.useLocalAI && state.health.ollama) || state.health.whisper) {
      dot.classList.add("is-partial");
    } else {
      dot.classList.add("is-offline");
    }
  }
}

let healthVersion = 0;

async function refreshHealth() {
  const version = ++healthVersion;
  state.healthChecking = true;
  renderHealthStatus();
  try {
    const resp = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (version !== healthVersion) return;
    const data = resp.ok ? await resp.json() : null;
    if (version !== healthVersion) return;
    state.health = {
      rules: true,
      ollama: isServiceUp(data?.ollama) && Boolean(data?.ollama?.textModel),
      whisper: isServiceUp(data?.whisper),
    };
    setNeuralLanguages(data?.tts?.languages);
  } catch {
    if (version !== healthVersion) return;
    state.health = { rules: true, ollama: false, whisper: false };
    setNeuralLanguages([]);
  } finally {
    if (version === healthVersion) {
      state.healthChecking = false;
      renderHealthStatus();
    }
  }
}

function stopActiveCall() {
  if (state.activeCall && typeof state.activeCall.stop === "function") {
    try {
      state.activeCall.stop();
    } catch {
      // Ignore cleanup error
    }
  }
  state.activeCall = null;
}

function stopActiveRecorder() {
  if (state.activeRecorder && typeof state.activeRecorder.stop === "function") {
    try {
      state.activeRecorder.stop();
    } catch {
      // Ignore cleanup error
    }
  }
  state.activeRecorder = null;
  state.recording = false;
}

function launchCallCompanion() {
  stopActiveCall();
  const root = byId("call-companion-root");
  if (!root) return;
  const callScenario = familyDemo(state.lang);
  state.activeCall = startCallCompanion(root, {
    scenarioId: callScenario.id,
    extraScenario: callScenario,
    lang: state.lang,
    useLocalAI: state.useLocalAI,
    onResult: (result) => showResult(result, "call"),
  });
}

function showScreen(name) {
  checkVersion++;
  if (state.screen === "demo") closeDemo();
  if (name !== "voice") pauseClips();
  stopSpeaking();
  if (name !== "call") stopActiveCall();
  if (name !== "voice" && state.recording) stopActiveRecorder();

  state.screen = name;
  updateDemoNext();
  const screenIds = ["home", "demo", "text", "voice", "picture", "call", "safeword", "settings", "result"];
  for (const id of screenIds) {
    const section = byId(`screen-${id}`);
    if (section) section.hidden = id !== name;
  }

  for (const btn of document.querySelectorAll(".nav-btn[data-nav]")) {
    btn.classList.toggle("is-active", btn.dataset.nav === name);
    if (btn.dataset.nav === name) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }

  if (name === "demo") {
    showDemo();
  } else if (name === "call") {
    launchCallCompanion();
  } else if (name === "safeword") {
    const input = byId("safeword-input");
    if (input) {
      try {
        input.value = localStorage.getItem(SAFEWORD_KEY) || "";
      } catch {
        input.value = "";
      }
    }
    showMsg(byId("safeword-status"), "");
  } else if (name === "settings") {
    const toggle = byId("toggle-local-ai");
    if (toggle) toggle.checked = state.useLocalAI;
    const onlineToggle = byId("toggle-lookup-online");
    if (onlineToggle) onlineToggle.checked = state.lookupOnline;
    refreshHealth();
  }

  const activeSection = byId(`screen-${name}`);
  if (name === "result") return; // renderResult focuses the new verdict.
  const focusTarget = activeSection?.querySelector("h2") || activeSection?.querySelector("button");
  if (focusTarget?.matches("h2")) focusTarget.tabIndex = -1;
  if (focusTarget && typeof focusTarget.focus === "function") {
    focusTarget.focus();
  }
}

let checkVersion = 0;
async function runCheck({ text, lang, source }) {
  const version = ++checkVersion;
  const screen = state.screen;
  const result = await check({
    text,
    lang: lang || state.lang,
    source: source || "text",
    useLocalAI: state.useLocalAI,
    lookupOnline: state.lookupOnline,
  });
  if (version !== checkVersion || screen !== state.screen) return;
  if (result.lang !== state.lang && screen === "demo") {
    return runCheck({ text: familyDemo(state.lang).transcript, source });
  }
  showResult(result, state.returnScreen);
}

function showResult(result, returnScreen) {
  state.lastResult = result;
  state.returnScreen = returnScreen;
  showScreen("result");
  renderResult(byId("result-root"), result, state.lang);
}

function setLanguage(lang) {
  const valid = LANGS.some((item) => item.code === lang);
  const previous = state.lang;
  if (state.screen === "result") checkVersion++;
  stopSpeaking();
  pauseClips();
  state.lang = valid ? lang : "en";
  const url = new URL(location.href);
  url.searchParams.set("lang", state.lang);
  history.replaceState(null, "", url);
  const oldDemo = familyDemo(previous);
  const current = familyDemo(state.lang);
  for (const id of ["text-input", "voice-transcript", "picture-text"]) {
    const field = byId(id);
    if (field.value === oldDemo.transcript) field.value = current.transcript;
  }
  if (byId("picture-preview-img").dataset.sample) {
    const field = byId("picture-text");
    const edited = field.value !== t("demo.sample", previous);
    const saved = field.value;
    showSamplePicture();
    if (edited) field.value = saved;
  }
  updateDemoNext();
  applyTranslations();
  renderExamples();
  renderClips();
  renderHealthStatus();

  if (state.screen === "result" && state.lastResult) {
    const result = state.lastResult;
    const original = familyDemo(result.lang);
    const lines = original.lines.findIndex((_, i) => original.lines.slice(0, i + 1).join(" ") === result.originalText);
    if (lines >= 0 || result.originalText === t("demo.sample", result.lang)) {
      const text = lines >= 0 ? current.lines.slice(0, lines + 1).join(" ") : t("demo.sample", state.lang);
      runCheck({ text, source: result.source });
    } else {
      renderResult(byId("result-root"), result, state.lang);
    }
  } else if (state.screen === "demo") {
    showDemo();
  } else if (state.screen === "call") {
    launchCallCompanion();
  }
}

async function handleFile(file) {
  const previewWrap = byId("picture-preview-wrap");
  const previewImg = byId("picture-preview-img");
  const statusEl = byId("picture-status");
  const textEl = byId("picture-text");
  showMsg(byId("picture-error"), "");
  delete previewImg.dataset.sample;
  state.fileRead = null;
  byId("file-lang-note").hidden = true;

  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
  const showPicture = /\.(png|jpe?g)$/i.test(file.name);
  previewWrap.hidden = !showPicture;
  if (showPicture) {
    state.previewUrl = URL.createObjectURL(file);
    previewImg.src = state.previewUrl;
  }

  showStatus(statusEl, "file.reading");
  const read = await readFileLocally(file, state.lang);
  state.fileRead = read;
  textEl.value = read.text;
  if (read.error) showStatus(statusEl, `file.${read.error}`);
  else showMsg(statusEl, "");
  byId("file-lang-note").hidden = !readerMissesLanguage(read, state.lang);
}

function pauseClips() {
  for (const audio of document.querySelectorAll(".clip-audio")) audio.pause();
}

function showSamplePicture() {
  const text = t("demo.sample", state.lang);
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  drawMessage(canvas, [text], state.lang);
  const preview = byId("picture-preview-img");
  preview.dataset.sample = "true";
  state.fileRead = null;
  byId("file-lang-note").hidden = true;
  preview.src = canvas.toDataURL();
  byId("picture-preview-wrap").hidden = false;
  byId("picture-text").value = text;
  showMsg(byId("picture-error"), "");
  showStatus(byId("picture-status"), "demo.script");
}

async function enableAI() {
  const toggle = byId("toggle-local-ai");
  toggle.disabled = true;
  state.aiStarting = true;
  renderHealthStatus();
  try {
    await fetch("/api/ollama/start", {
      method: "POST",
      headers: { "X-Pause-Check": "start" },
      signal: AbortSignal.timeout(18000),
    });
  } catch {
    // The health check below also handles older bridges and startup timeouts.
  } finally {
    await refreshHealth();
    state.aiStarting = false;
    toggle.disabled = false;
    renderHealthStatus();
  }
}

function wireEvents() {
  for (const input of document.querySelectorAll("textarea[aria-describedby]")) {
    input.addEventListener("input", () => {
      if (input.value.trim()) showMsg(byId(input.getAttribute("aria-describedby")), "");
    });
  }
  wireDemo();

  for (const btn of document.querySelectorAll("[data-nav]")) {
    btn.addEventListener("click", () => showScreen(btn.dataset.nav));
  }

  for (const btn of document.querySelectorAll("[data-channel]")) {
    btn.addEventListener("click", () => {
      state.returnScreen = btn.dataset.channel;
      showScreen(btn.dataset.channel);
    });
  }

  byId("btn-result-back")?.addEventListener("click", () => {
    showScreen(state.returnScreen || "home");
  });

  byId("btn-check-text")?.addEventListener("click", async () => {
    const input = byId("text-input");
    const errEl = byId("text-error");
    const text = input?.value || "";
    if (!text.trim()) {
      showMsg(errEl, t("text.empty-error", state.lang));
      input?.focus();
      return;
    }
    showMsg(errEl, "");
    state.returnScreen = "text";
    await runCheck({ text, lang: state.lang, source: "text" });
  });

  byId("btn-clear-text")?.addEventListener("click", () => {
    const input = byId("text-input");
    if (input) {
      input.value = "";
      input.focus();
    }
    showMsg(byId("text-error"), "");
  });

  byId("voice-file-input")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const statusEl = byId("voice-status");
    const transcriptEl = byId("voice-transcript");
    showMsg(byId("voice-error"), "");
    showStatus(statusEl, "voice.transcribing");
    try {
      const res = await transcribe(file, { langHint: state.lang });
      if (transcriptEl) transcriptEl.value = res?.text || "";
      const engineKey = res?.engine === "whisper" ? "voice.engine-whisper" : res?.text ? "voice.engine-script" : "voice.failed";
      showStatus(statusEl, engineKey);
    } catch {
      showMsg(statusEl, "");
    }
  });

  byId("btn-record-toggle")?.addEventListener("click", () => {
    const statusEl = byId("voice-status");
    const transcriptEl = byId("voice-transcript");
    const btn = byId("btn-record-toggle");
    showMsg(byId("voice-error"), "");

    if (state.recording) {
      stopActiveRecorder();
      if (btn) btn.textContent = t("voice.record-start", state.lang);
      return;
    }

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      showStatus(statusEl, "voice.mic-unavailable");
      return;
    }

    try {
      state.recording = true;
      if (btn) btn.textContent = t("voice.record-stop", state.lang);
      showStatus(statusEl, "voice.recording");

      state.activeRecorder = record({
        onStop: async (payload) => {
          state.recording = false;
          state.activeRecorder = null;
          if (btn) btn.textContent = t("voice.record-start", state.lang);

          const blob = payload instanceof Blob ? payload : payload?.blob;
          if (!blob) {
            showStatus(statusEl, "voice.mic-unavailable");
            return;
          }

          showStatus(statusEl, "voice.transcribing");
          try {
            const res = await transcribe(blob, { langHint: state.lang });
            if (transcriptEl) transcriptEl.value = res?.text || "";
            const engineKey = res?.engine === "whisper" ? "voice.engine-whisper" : res?.text ? "voice.engine-script" : "voice.failed";
            showStatus(statusEl, engineKey);
          } catch {
            showStatus(statusEl, "voice.mic-unavailable");
          }
        },
        onError: () => {
          state.recording = false;
          state.activeRecorder = null;
          if (btn) btn.textContent = t("voice.record-start", state.lang);
          showStatus(statusEl, "voice.mic-unavailable");
        },
      });
    } catch {
      state.recording = false;
      state.activeRecorder = null;
      if (btn) btn.textContent = t("voice.record-start", state.lang);
      showStatus(statusEl, "voice.mic-unavailable");
    }
  });

  byId("btn-check-voice")?.addEventListener("click", async () => {
    const input = byId("voice-transcript");
    const errEl = byId("voice-error");
    const text = input?.value || "";
    if (!text.trim()) {
      showMsg(errEl, t("text.empty-error", state.lang));
      input?.focus();
      return;
    }
    showMsg(errEl, "");
    state.returnScreen = "voice";
    await runCheck({ text, lang: state.lang, source: "voice" });
  });

  const fileInput = byId("picture-file-input");
  fileInput.accept = FILE_ACCEPT;
  fileInput.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    await handleFile(file);
  });

  byId("btn-sample-picture").addEventListener("click", showSamplePicture);

  byId("btn-check-picture")?.addEventListener("click", async () => {
    const input = byId("picture-text");
    const errEl = byId("picture-error");
    const text = input?.value || "";
    if (!text.trim()) {
      showMsg(errEl, t("text.empty-error", state.lang));
      input?.focus();
      return;
    }
    showMsg(errEl, "");
    state.returnScreen = "picture";
    const fromText = state.fileRead && !state.fileRead.ocr;
    await runCheck({ text, lang: state.lang, source: fromText ? "text" : "image" });
  });

  byId("btn-save-safeword")?.addEventListener("click", () => {
    const input = byId("safeword-input");
    const val = (input?.value || "").trim();
    try {
      if (val) {
        localStorage.setItem(SAFEWORD_KEY, val);
        showStatus(byId("safeword-status"), "safeword.saved-note");
      } else {
        localStorage.removeItem(SAFEWORD_KEY);
        showMsg(byId("safeword-status"), "");
      }
    } catch {
      showMsg(byId("safeword-status"), "");
    }
  });

  byId("btn-clear-safeword")?.addEventListener("click", () => {
    const input = byId("safeword-input");
    if (input) {
      input.value = "";
      input.focus();
    }
    try {
      localStorage.removeItem(SAFEWORD_KEY);
    } catch {
      // Ignore storage error
    }
    showMsg(byId("safeword-status"), "");
  });

  byId("toggle-local-ai")?.addEventListener("change", (event) => {
    state.useLocalAI = Boolean(event.target.checked);
    if (state.useLocalAI) enableAI();
    else renderHealthStatus();
  });
  byId("toggle-lookup-online")?.addEventListener("change", (event) => {
    state.lookupOnline = Boolean(event.target.checked);
    updatePrivacy();
  });

  byId("btn-refresh-health")?.addEventListener("click", () => {
    if (state.aiStarting) return;
    if (state.useLocalAI && !state.health.ollama) enableAI();
    else refreshHealth();
  });
}

function init() {
  const lang = new URL(location.href).searchParams.get("lang");
  if (LANGS.some(item => item.code === lang)) state.lang = lang;
  const picker = byId("language");
  for (const { code, name } of LANGS) {
    const option = new Option(name, code);
    option.lang = code;
    picker.add(option);
  }
  picker.addEventListener("change", () => setLanguage(picker.value));
  applyTranslations();
  renderExamples();
  renderClips();
  renderHealthStatus();
  wireEvents();
  refreshHealth();
}

init();
