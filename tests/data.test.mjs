import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as engine from "../app/js/engine/check.js";
import { LANGS, RANK, SIGN_IDS, REQUIRED_I18N_KEYS } from "./helpers/contract.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));

const en = read("app/i18n/en.json");
for (const lang of LANGS) {
  test(`${lang} translations match English and include required text`, (t) => {
    const dict = lang === "en" ? en : read(`app/i18n/${lang}.json`);
    assert.equal(dict["app.title"], "Pause and Check");
    if (lang !== "en") {
      const same = Object.keys(en).filter((k) => k !== "app.title" && dict[k] === en[k] && /[a-z]{4}/i.test(en[k]));
      if (same.length) t.diagnostic(`${same.length} lines match English: ${same.slice(0, 5).join(", ")}`);
    }
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(en).sort());
    for (const key of REQUIRED_I18N_KEYS) assert.ok(dict[key], `Missing ${key}`);
    for (const [key, value] of Object.entries(dict)) assert.ok(String(value).trim(), `Empty ${key}`);
  });

  test(`${lang} keywords use contract sign IDs`, () => {
    const data = read(`app/data/keywords/${lang}.json`);
    assert.ok(data && typeof data === "object" && !Array.isArray(data));
    for (const key of Object.keys(data)) {
      if (!key.startsWith("_")) assert.ok(SIGN_IDS.includes(key), `Unknown sign ID ${key}`);
    }
  });
}

test("held-out set: report missed scams and false alarms per language", (t) => {
  const { items: list } = read("tests/fixtures/heldout.json");
  const stats = {};
  for (const item of list) {
    const s = (stats[item.lang] ??= { scams: 0, missed: 0, harmless: 0, falseAlarms: 0 });
    const got = engine.ruleCheck(item.text, item.lang).level;
    if (RANK[item.expectedLevel] > 0) {
      s.scams++;
      if (got === "no-signs-found") s.missed++;
    } else {
      s.harmless++;
      if (got !== "no-signs-found") s.falseAlarms++;
    }
  }
  for (const [lang, s] of Object.entries(stats)) {
    t.diagnostic(
      `${lang}: missed ${s.missed}/${s.scams} scams, false alarms ${s.falseAlarms}/${s.harmless} harmless (made-up test set)`,
    );
  }
});
