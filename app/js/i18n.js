import en from "../i18n/en.json" with { type: "json" };
import hi from "../i18n/hi.json" with { type: "json" };
import gu from "../i18n/gu.json" with { type: "json" };
import ur from "../i18n/ur.json" with { type: "json" };
import zh from "../i18n/zh.json" with { type: "json" };

export const LANGS = [
  { code: "en", name: "English", dir: "ltr" },
  { code: "hi", name: "हिन्दी", dir: "ltr" },
  { code: "gu", name: "ગુજરાતી", dir: "ltr" },
  { code: "ur", name: "اردو", dir: "rtl" },
  { code: "zh", name: "中文", dir: "ltr" }
];

const DICTS = { en, hi, gu, ur, zh };

/**
 * Look up a translated UI string and substitute `{varName}` placeholders.
 */
export function t(key, lang = "en", vars = {}) {
  const template = DICTS[lang]?.[key] ?? DICTS.en[key] ?? key;
  return String(template).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
  );
}

/**
 * Return text direction ("rtl" for Urdu, "ltr" otherwise).
 */
export function getLangDir(lang = "en") {
  return LANGS.find(({ code }) => code === lang)?.dir ?? "ltr";
}

// Only use language packs already on the device. Never trigger a model download.
export async function translateLocally(text, sourceLanguage, targetLanguage) {
  if (sourceLanguage === targetLanguage) return text;
  const api = globalThis.Translator;
  const pair = { sourceLanguage, targetLanguage };
  let translator;
  try {
    if (api && await api.availability(pair) === "available") {
      translator = await api.create(pair);
      return await translator.translate(text);
    }
  } catch {
    // A language pack can become unavailable between the check and translation.
  } finally {
    translator?.destroy?.();
  }
  if (!["127.0.0.1", "localhost", "[::1]"].includes(globalThis.location?.hostname)) return null;
  try {
    const response = await fetch("/api/translate", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, ...pair }),
      signal: AbortSignal.timeout(35000),
    });
    const value = response.ok && (await response.json()).translation;
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}
