// Integration tests verifying cross-role contracts across i18n, signs, scenarios, voice clips, and UI references.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LANGS, LEVELS, SIGN_IDS } from "./helpers/contract.mjs";
import { t, LANGS as I18N_LANGS, getLangDir } from "../app/js/i18n.js";
import { ruleCheck, mergeSystem2, check } from "../app/js/engine/check.js";

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

test("i18n.js: exports all 5 contract languages and sets RTL only for Urdu", () => {
  assert.deepEqual(
    I18N_LANGS.map((l) => l.code),
    LANGS,
  );
  assert.equal(getLangDir("ur"), "rtl");
  for (const code of ["en", "hi", "gu", "zh"]) {
    assert.equal(getLangDir(code), "ltr");
  }
});

test("i18n: variable interpolation works in all 5 languages", () => {
  for (const lang of LANGS) {
    const share = t("result.share-template", lang, { claims: "IRCC", count: "4" });
    assert.ok(share.includes("IRCC"), `${lang}: share-template missing interpolated claims`);
    assert.ok(share.includes("4"), `${lang}: share-template missing interpolated count`);
    assert.ok(!share.includes("{claims}") && !share.includes("{count}"), `${lang}: unreplaced placeholder`);
  }
});

test("signs.json: every official quoteKey and byOrg quoteKey exists in all 5 i18n files", () => {
  const signs = readJson("app/data/signs.json");
  assert.deepEqual(Object.keys(signs).sort(), [...SIGN_IDS].sort());
  for (const lang of LANGS) {
    const dict = readJson(`app/i18n/${lang}.json`);
    for (const [id, sign] of Object.entries(signs)) {
      assert.equal(sign.id, id);
      for (const source of [sign.official, ...Object.values(sign.byOrg ?? {})]) {
        assert.equal(new URL(source.url).protocol, "https:", id);
        assert.ok(dict[source.quoteKey], `${lang}: missing ${source.quoteKey} for ${id}`);
      }
    }
  }
});

test("UI & Voice modules: every static data-i18n and t(...) key exists in app/i18n/en.json", () => {
  const en = readJson("app/i18n/en.json");
  const html = readFileSync("app/index.html", "utf8");
  for (const m of html.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)) {
    assert.ok(en[m[1]], `index.html references missing i18n key: ${m[1]}`);
  }

  const jsFiles = [
    "app/js/app.js",
    "app/js/demo.js",
    "app/js/ui/result-view.js",
    "app/js/voice/call-companion.js",
  ];
  for (const file of jsFiles) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\bt\(\s*["']([a-z0-9.-]+)["']/g)) {
      assert.ok(en[m[1]], `${file} references missing i18n key: ${m[1]}`);
    }
  }
});

test("scenarios.json & clips.json: Urdu IRCC gives stop with 4+ signs, claimsToBe and nextStep resolve", async () => {
  const en = readJson("app/i18n/en.json");
  const { scenarios } = readJson("app/data/scenarios.json");
  const { clips } = readJson("app/audio/clips.json");

  const irccUr = scenarios.find((s) => s.id === "ircc-ur");
  assert.ok(irccUr, "Missing ircc-ur scenario");
  const res = await check({ text: irccUr.text, lang: "ur", source: "text", useLocalAI: false });
  assert.equal(res.level, "stop");
  assert.equal(res.claimsToBe, "ircc");
  assert.ok(res.signs.length >= 4, `Expected >=4 signs for ircc-ur, got ${res.signs.length}`);
  assert.ok(en[`claims.${res.claimsToBe}`], `Missing claims key for ${res.claimsToBe}`);
  assert.ok(en[`next.${res.nextStep.id}`], `Missing nextStep key for ${res.nextStep.id}`);

  for (const s of scenarios) {
    assert.ok(LEVELS.includes(s.expectedLevel), s.id);
    const r = ruleCheck(s.text, s.lang);
    assert.equal(r.level, s.expectedLevel, `Scenario ${s.id}: expected ${s.expectedLevel}, got ${r.level}`);
    assert.ok(en[`claims.${r.claimsToBe}`], `Missing claims key: claims.${r.claimsToBe}`);
    assert.ok(en[`next.${r.nextStep.id}`], `Missing next key: next.${r.nextStep.id}`);
  }

  for (const clip of clips) {
    const r = ruleCheck(clip.transcript, clip.lang);
    assert.equal(r.level, "stop", `Clip ${clip.id} should give stop`);
  }
});

test("System 2 merge: keeps rule signs and never lowers level even on partial extra sign", () => {
  const base = ruleCheck("Please open example.invalid/pay", "en");
  assert.equal(base.level, "careful");
  const merged = mergeSystem2(base, {
    extraSigns: [
      { id: "urgency", evidence: ["Please open"] },
      { id: "threat", evidence: ["not in text"] },
    ],
  });
  assert.ok(merged.signs.some((s) => s.id === "link" && s.foundBy === "rules"));
  assert.ok(merged.signs.some((s) => s.id === "urgency" && s.foundBy === "local-model"));
  assert.ok(!merged.signs.some((s) => s.id === "threat"));
  assert.ok(merged.engines.includes("local-model"));
});

test("System 2 merge: preserves linkless local RAG guidance (url: null) without requiring a URL", () => {
  const base = ruleCheck("Please send $200 by e-transfer right now, do not tell anyone", "en");
  const merged = mergeSystem2(base, {
    extraSigns: [],
    ragHits: [
      {
        org: "Pause and Check Local Guide",
        title: "Friend or relative asking for urgent money",
        summary: "Call them back on a phone number you already saved before sending anything.",
        url: null,
        origin: "local-guide",
      },
      {
        org: "Bad Unsafe Claim",
        title: "Unsafe",
        summary: "This message is safe to pay.",
        url: null,
      },
    ],
  });
  assert.equal(merged.ragGuidance.length, 1);
  assert.equal(merged.ragGuidance[0].url, null);
  assert.equal(merged.ragGuidance[0].origin, "local-guide");
});

test("System 2 merge: preserves grounded Phase 2 reasoning/suggestions and drops unsafe claims", () => {
  const base = ruleCheck("Scotiabank alert: send your PIN within 24 hours.", "en");
  const merged = mergeSystem2(base, {
    extraSigns: [],
    model: "qwen3:0.6b",
    reasoning: "Demands your PIN urgently, which official bank security rules warn against.",
    suggestions: [
      "Call the number on the back of your bank card.",
      "This message is safe to reply to.",
      "Do not share any security code.",
    ],
  });
  assert.ok(merged.phase2);
  assert.match(merged.phase2.reasoning, /official bank security/);
  assert.deepEqual(merged.phase2.suggestions, [
    "Call the number on the back of your bank card.",
    "Do not share any security code.",
  ]);

  const rejected = mergeSystem2(base, {
    extraSigns: [],
    reasoning: "This message is safe.",
    suggestions: ["It looks safe to pay."],
  });
  assert.equal(rejected.phase2, null);
});
