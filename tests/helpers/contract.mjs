export const LANGS = ["en", "hi", "gu", "ur", "zh"];

export const LEVELS = ["no-signs-found", "careful", "stop"];
export const RANK = { "no-signs-found": 0, careful: 1, stop: 2 };

export const SIGN_IDS = [
  "urgency",
  "threat",
  "unusual-payment",
  "link",
  "secrecy",
  "asks-personal-info",
  "impersonates-government",
  "family-emergency",
  "too-good-to-be-true",
];

export const DO_NOT_IDS = ["pay", "click", "share-code", "reply"];

// Keys every i18n file must have.
export const REQUIRED_I18N_KEYS = [
  "level.stop",
  "level.careful",
  "level.no-signs-found",
  "notice.made-up",
  "notice.not-proof",
  ...SIGN_IDS.map((id) => `sign.${id}`),
  ...DO_NOT_IDS.map((id) => `donot.${id}`),
];

// Made-up English warning phrase that every version of the rules must catch.
export const ENGLISH_TRIGGER =
  "IRCC: pay a $240 fee with gift cards within 24 hours or you will be deported. Do not tell anyone.";

export function hasEvidence(text, evidence) {
  if (typeof evidence !== "string" || evidence.length === 0) return false;
  if (text.includes(evidence)) return true;
  const norm = (s) => s.normalize("NFKC").toLowerCase();
  return norm(text).includes(norm(evidence));
}
