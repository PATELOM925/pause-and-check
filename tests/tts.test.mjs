// Unit tests for local humanistic TTS voice selection and breath-paced chunking.

import { test } from "node:test";
import assert from "node:assert/strict";
import { selectLocalVoice, prepareSpeechChunks, speak, canSpeak, setNeuralLanguages } from "../app/js/voice/tts.js";

test("selectLocalVoice: ignores remote/cloud voices and filters non-Mandarin zh voices", () => {
  const voices = [
    { name: "Google Cloud Natural", lang: "en-CA", localService: false, default: true },
    { name: "Sinji", lang: "zh-HK", localService: true, default: true },
    { name: "Meijia", lang: "zh-TW", localService: true, default: false },
  ];
  assert.equal(selectLocalVoice(voices, "en"), null);
  assert.equal(selectLocalVoice(voices, "zh"), null);

  const withMandarin = [
    ...voices,
    { name: "Tingting", lang: "zh-CN", localService: true, default: false },
  ];
  assert.equal(selectLocalVoice(withMandarin, "zh")?.name, "Tingting");
});

test("selectLocalVoice: prefers warm/natural voices over robotic/novelty voices", () => {
  const voices = [
    { name: "Fred", lang: "en-US", localService: true, default: true },
    { name: "Zarvox", lang: "en-CA", localService: true, default: false },
    { name: "Microsoft Clara Online (Natural)", lang: "en-CA", localService: true, default: false },
    { name: "eSpeak en", lang: "en-GB", localService: true, default: false },
  ];
  assert.equal(selectLocalVoice(voices, "en")?.name, "Microsoft Clara Online (Natural)");

  const noNatural = [
    { name: "Zarvox", lang: "en-CA", localService: true, default: true },
    { name: "David", lang: "en-US", localService: true, default: false },
  ];
  assert.equal(selectLocalVoice(noNatural, "en")?.name, "David");
});

test("prepareSpeechChunks: creates calm opening pace, sentence splits, and natural pauses", () => {
  assert.deepEqual(prepareSpeechChunks("   \n  ", "en"), []);

  const text = [
    "Stop. Strong warning signs.",
    "Warning signs found: Pushes you to act right away.",
    "One safe next step: Open the official IRCC website yourself.",
  ].join("\n");

  const chunks = prepareSpeechChunks(text, "en");
  assert.equal(chunks.length, 4);
  assert.equal(chunks[0].text, "Stop.");
  assert.ok(chunks[0].rate <= 0.9, `expected calm opening rate <= 0.9, got ${chunks[0].rate}`);
  assert.ok(chunks[0].pauseAfterMs >= 400, `expected breath pause >= 400ms, got ${chunks[0].pauseAfterMs}`);
  assert.equal(chunks[2].text, "Warning signs found, Pushes you to act right away.");
  assert.equal(chunks[3].pauseAfterMs, 0);
  assert.ok(chunks[3].rate <= 0.92);
});

test("speak: resolves cleanly to false when browser speechSynthesis is unavailable", async () => {
  assert.equal(canSpeak("en"), false);
  const ok = await speak("Stop. Strong warning signs.", "en");
  assert.equal(ok, false);
});

test("read-aloud availability follows the latest service status", () => {
  setNeuralLanguages(["hi"]);
  try {
    assert.equal(canSpeak("hi"), true);
    assert.equal(canSpeak("ur"), false);
  } finally {
    setNeuralLanguages([]);
  }
  assert.equal(canSpeak("hi"), false);
});
