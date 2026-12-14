import { getLangDir, t } from "./i18n.js";
import { startCallCompanion } from "./voice/call-companion.js";
import { speak, stopSpeaking } from "./voice/tts.js";

const demoSteps = ["text", "voice", "image", "call"];

export function nextDemoStep(format) {
  const index = demoSteps.indexOf(format);
  return index < 0 ? undefined : demoSteps[index + 1];
}

export function familyDemo(lang) {
  const lines = [1, 2, 3].map(i => t(`demo.line${i}`, lang));
  return {
    id: "family-demo",
    title: t("demo.title", lang),
    lang,
    lines,
    transcript: lines.join(" "),
    audioUrl: lang === "en" ? "./audio/family-demo.wav" : "",
  };
}

export function drawMessage(canvas, lines, lang) {
  const ctx = canvas.getContext("2d");
  const rtl = getLangDir(lang) === "rtl";
  ctx.font = "22px sans-serif";
  const bubbles = lines.map(line => {
    const rows = [];
    let row = "";
    const words = lang === "zh" ? Array.from(line) : line.split(/(?<=\s)/);
    for (const word of words) {
      if (row && ctx.measureText(row + word).width > canvas.width - 96) {
        rows.push(row.trim());
        row = "";
      }
      row += word;
    }
    rows.push(row.trim());
    return rows;
  });
  canvas.height = 24 + bubbles.reduce((h, rows) => h + rows.length * 38 + 44, 0);
  ctx.font = "22px sans-serif";
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.fillStyle = "#123451";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let y = 24;
  for (const rows of bubbles) {
    ctx.fillStyle = "#dff6f1";
    ctx.fillRect(24, y, canvas.width - 48, rows.length * 38 + 20);
    ctx.fillStyle = "#123451";
    rows.forEach((row, i) => ctx.fillText(row, rtl ? canvas.width - 44 : 44, y + 36 + i * 38));
    y += rows.length * 38 + 44;
  }
}

export function createDemo({ state, byId, showMsg, showScreen, showResult, stopActiveCall, runCheck }) {
  let demoFormat = "text";

  function updateDemoNext() {
    const button = byId("demo-next");
    button.hidden = state.screen !== "result" || state.returnScreen !== "demo";
    const next = nextDemoStep(demoFormat);
    button.textContent = next
      ? t("demo.next", state.lang) + " - " + t(`channel.${next === "image" ? "picture" : next}`, state.lang)
      : t("demo.finish", state.lang);
  }

  function closeDemo() {
    stopSpeaking();
    showMsg(byId("demo-voice-status"), "");
    const audio = byId("demo-audio");
    audio.pause();
    audio.currentTime = 0;
    stopActiveCall();
    byId("demo-call").replaceChildren();
  }

  function showDemo(format = demoFormat) {
    closeDemo();
    demoFormat = format;
    const demo = familyDemo(state.lang);
    byId("demo-step").textContent = (demoSteps.indexOf(format) + 1) + " / " + demoSteps.length;
    for (const button of document.querySelectorAll("[data-demo]")) {
      button.setAttribute("aria-pressed", String(button.dataset.demo === format));
    }
    byId("demo-guide").textContent = t(format === "call" ? "call.honest-note" : "demo.script", state.lang);
    byId("demo-audio").hidden = format !== "voice" || !demo.audioUrl;
    byId("demo-listen").hidden = format !== "voice" || Boolean(demo.audioUrl);
    byId("demo-message").textContent = demo.transcript;
    byId("demo-message").hidden = format === "call";
    byId("demo-check").hidden = format === "call";
    byId("demo-call").hidden = format !== "call";
    const image = byId("demo-image");
    image.hidden = format !== "image";
    if (format === "image") drawMessage(image, demo.lines, state.lang);
    if (format === "call") {
      state.activeCall = startCallCompanion(byId("demo-call"), {
        demo,
        lang: state.lang,
        onResult: (result) => showResult(result, "demo"),
      });
    }
  }

  function wireDemo() {
    byId("start-demo").addEventListener("click", () => {
      demoFormat = "text";
      showScreen("demo");
    });
    byId("demo-next").addEventListener("click", () => {
      const next = nextDemoStep(demoFormat);
      if (next) demoFormat = next;
      showScreen(next ? "demo" : "home");
    });
    for (const button of document.querySelectorAll("[data-demo]")) {
      button.addEventListener("click", () => showDemo(button.dataset.demo));
    }
    byId("demo-check").addEventListener("click", () => {
      state.returnScreen = "demo";
      runCheck({ text: familyDemo(state.lang).transcript, source: demoFormat });
    });
    byId("demo-listen").addEventListener("click", async () => {
      const demo = familyDemo(state.lang);
      const ok = await speak(demo.transcript, demo.lang);
      if (!ok && state.lang === demo.lang && demoFormat === "voice") {
        showMsg(byId("demo-voice-status"), t("result.tts-unavailable", demo.lang));
      }
    });
  }

  return { showDemo, closeDemo, updateDemoNext, wireDemo };
}
