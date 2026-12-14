const languageTags = { en: "en-CA", hi: "hi-IN", gu: "gu-IN", ur: "ur-PK", zh: "zh-CN" };

const NATURAL_VOICE_RE =
  /\b(natural|neural|premium|enhanced|siri|ava|zoe|samantha|allison|nicky|clara|liam|aria|jenny|guy|hazel|lekha|tingting|meijia|shelley|flo|eddy)\b/i;

const ROBOTIC_VOICE_RE =
  /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|fred|good news|hysterical|jester|junior|kathy|organ|ralph|superstar|trinoids|whisper|wobble|zarvox|espeak|festival|mbrola)\b/i;

let active;
let neuralLangs = [];

export function setNeuralLanguages(languages) {
  neuralLangs = Array.isArray(languages) ? languages : [];
  globalThis.dispatchEvent?.(new Event("pc-tts-ready"));
}

function neuralText(text) {
  return String(text)
    .split(/\n+/)
    .map((line) => line.trim().replace(/:$/, ""))
    .filter(Boolean)
    .map((line) => (/[.!?。।۔]$/u.test(line) ? line : `${line}.`))
    .join(" ");
}

async function fetchNeuralClip(text, lang) {
  if (!neuralLangs.includes(lang)) return "";
  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: neuralText(text), lang }),
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) return "";
    return URL.createObjectURL(await res.blob());
  } catch {
    return "";
  }
}

export function selectLocalVoice(voices, lang = "en") {
  const target = languageTags[lang];
  if (!target || !Array.isArray(voices)) return null;

  let best = null;
  let high = -Infinity;

  for (const voice of voices) {
    if (!voice || !voice.localService) continue;
    const tag = String(voice.lang || "").replaceAll("_", "-").toLowerCase();
    if (tag.split("-")[0] !== lang) continue;
    if (lang === "zh" && /-(hk|mo|hant|tw|yue)\b/.test(tag)) continue;

    const name = String(voice.name || "");
    const naturalBonus = NATURAL_VOICE_RE.test(name) ? 6 : 0;
    const roboticPenalty = ROBOTIC_VOICE_RE.test(name) ? -8 : 0;
    const localeBonus = tag === target.toLowerCase() ? 3 : 0;
    const defaultBonus = voice.default ? 1 : 0;
    const score = naturalBonus + roboticPenalty + localeBonus + defaultBonus;

    if (score > high) {
      best = voice;
      high = score;
    }
  }

  return best;
}

function localVoice(lang) {
  if (!globalThis.SpeechSynthesisUtterance) return null;
  const voices = globalThis.speechSynthesis?.getVoices?.() || [];
  return selectLocalVoice(voices, lang);
}

function normalizeSpokenText(raw) {
  return String(raw || "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]*:[ \t]+/g, ", ")
    .replace(/\s*\/\s*/g, ", ")
    .replace(/([.!?。।۔])\.+/gu, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function splitSentences(section) {
  const parts = section
    .split(/(?<=[.!?。।۔])\s+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [section];
}

export function prepareSpeechChunks(text, lang = "en") {
  if (typeof text !== "string" || !text.trim()) return [];

  const normalized = normalizeSpokenText(text);
  if (!normalized) return [];

  const sections = normalized
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const flat = [];
  for (const section of sections) {
    const sentences = splitSentences(section);
    for (let i = 0; i < sentences.length; i++) {
      flat.push({
        text: sentences[i],
        sectionEnd: i === sentences.length - 1,
      });
    }
  }

  const total = flat.length;
  const isSlowScript = lang === "gu" || lang === "ur";

  return flat.map((entry, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === total - 1;
    let rate = idx % 2 === 0 ? 0.93 : 0.95;
    let pitch = idx % 2 === 0 ? 1.0 : 1.01;

    if (isFirst) {
      rate = 0.88;
      pitch = 0.99;
    } else if (isLast && total > 2) {
      rate = 0.9;
      pitch = 0.99;
    }

    if (isSlowScript && !isFirst) {
      rate = Math.max(0.86, Number((rate - 0.02).toFixed(2)));
    }

    let pauseAfterMs = 0;
    if (!isLast) {
      if (isFirst) pauseAfterMs = 460;
      else if (entry.sectionEnd) pauseAfterMs = 320;
      else pauseAfterMs = 200;
    }

    return {
      text: entry.text,
      pauseAfterMs,
      rate,
      pitch,
    };
  });
}

export function canSpeak(lang = "en") {
  return neuralLangs.includes(lang) || Boolean(localVoice(lang));
}

export function stopSpeaking() {
  if (active) {
    active.finish(true);
  }
  globalThis.speechSynthesis?.cancel?.();
}

function playLocalClip(clipUrl, session) {
  return new Promise((resolve) => {
    if (!clipUrl || typeof globalThis.Audio !== "function") {
      resolve(false);
      return;
    }
    try {
      const audio = new globalThis.Audio(clipUrl);
      session.stopAudio = () => {
        try {
          audio.pause();
          audio.currentTime = 0;
        } catch {
          // Ignore audio cleanup errors
        }
      };
      audio.onended = () => resolve(true);
      audio.onerror = () => resolve(false);
      const maybePromise = audio.play();
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(() => resolve(false));
      }
    } catch {
      resolve(false);
    }
  });
}

export async function speak(text, lang = "en", options = {}) {
  stopSpeaking();

  let clipUrl = typeof options?.clipUrl === "string" ? options.clipUrl : "";
  const chunks = prepareSpeechChunks(text, lang);
  const voice = localVoice(lang);

  if (!clipUrl && !neuralLangs.includes(lang) && (!voice || chunks.length === 0)) {
    return false;
  }

  let timer;
  let finished = false;
  let resolveOuter;

  const donePromise = new Promise((resolve) => {
    resolveOuter = resolve;
  });

  const session = {
    stopAudio: null,
    finish(ok) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (session.stopAudio) {
        session.stopAudio();
        session.stopAudio = null;
      }
      if (active === session) active = null;
      resolveOuter(Boolean(ok));
    },
  };
  active = session;

  let generatedUrl = "";
  if (!clipUrl && typeof text === "string" && text.trim()) {
    generatedUrl = await fetchNeuralClip(text, lang);
    if (finished) {
      if (generatedUrl) URL.revokeObjectURL(generatedUrl);
      return donePromise;
    }
    clipUrl = generatedUrl;
  }

  if (clipUrl) {
    const clipPlayed = await playLocalClip(clipUrl, session);
    if (generatedUrl) URL.revokeObjectURL(generatedUrl);
    if (finished) return donePromise;
    if (clipPlayed) {
      session.finish(true);
      return donePromise;
    }
  }

  if (!voice || chunks.length === 0) {
    session.finish(false);
    return donePromise;
  }

  function read(index) {
    if (active !== session || finished) return;
    try {
      const chunk = chunks[index];
      const line = new SpeechSynthesisUtterance(chunk.text);
      line.voice = voice;
      line.lang = voice.lang;
      line.rate = chunk.rate;
      line.pitch = chunk.pitch;
      line.onerror = () => session.finish(false);
      line.onend = () => {
        if (active !== session || finished) return;
        if (index + 1 >= chunks.length) {
          session.finish(true);
        } else {
          timer = setTimeout(() => read(index + 1), chunk.pauseAfterMs);
        }
      };
      globalThis.speechSynthesis.speak(line);
    } catch {
      session.finish(false);
    }
  }

  read(0);
  return donePromise;
}
