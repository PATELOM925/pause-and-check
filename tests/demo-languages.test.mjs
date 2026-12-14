import { familyDemo, nextDemoStep, drawMessage } from "../app/js/demo.js";
import test from "node:test";
import assert from "node:assert/strict";
import { LANGS, t, translateLocally } from "../app/js/i18n.js";
import { ruleCheck, mergeSystem2 } from "../app/js/engine/check.js";

test("tips match the final signs, including evidence added by the local model", () => {
  const result = ruleCheck("The library closes at five today.", "en");
  assert.deepEqual(result.doNot, ["verify"]);
  const updated = mergeSystem2(result, { extraSigns: [{ id: "urgency", evidence: ["today"] }] });
  assert.deepEqual(updated.doNot, ["rush"]);
  const delivery = ruleCheck("Parcel delivery: example.invalid/track", "en");
  assert.deepEqual(delivery.doNot, ["delivery"]);
  for (const { code } of LANGS) {
    for (const id of [...result.doNot, ...updated.doNot, ...delivery.doNot]) {
      assert.notEqual(t(`donot.${id}`, code), `donot.${id}`);
    }
  }
});

test("the scripted family call keeps its warning across language changes", () => {
  for (const { code } of LANGS) {
    const { lines, transcript: text } = familyDemo(code);
    assert.equal(text, lines.join(" "));
    if (code !== "en") assert.notEqual(lines[0], t("demo.line1", "en"));
    const result = ruleCheck(text, code);
    assert.equal(result.level, "stop", code);
    assert.equal(result.originalText, text);
  }
});

test("only use a browser translator when the language pair is already installed", async context => {
  const previous = globalThis.Translator;
  context.after(() => {
    if (previous) globalThis.Translator = previous;
    else delete globalThis.Translator;
  });
  let created = 0;
  let destroyed = 0;
  globalThis.Translator = {
    availability: async () => "downloadable",
    create: async () => {
      created++;
      return { translate: async () => "translated", destroy: () => destroyed++ };
    },
  };
  assert.equal(await translateLocally("example", "en", "hi"), null);
  assert.equal(created, 0);
  globalThis.Translator.availability = async () => "available";
  assert.equal(await translateLocally("example", "en", "hi"), "translated");
  assert.equal(destroyed, 1);
});

test("guided demo advances through four formats and stops after the call", () => {
  assert.deepEqual(["text", "voice", "image", "call"].map(nextDemoStep), ["voice", "image", "call", undefined]);
});

test("demo pictures use the selected language and writing direction", () => {
  for (const { code, dir } of LANGS) {
    const drawn = [];
    const context = {
      measureText: (text) => ({ width: text.length }),
      fillRect() {},
      fillText: (text) => drawn.push(text),
    };
    const { lines } = familyDemo(code);
    drawMessage({ width: 640, getContext: () => context }, lines, code);
    assert.equal(context.direction, dir);
    assert.deepEqual(drawn, lines);
  }
});
