// System 1b: tiny trained scam-triage score. No model download, runs in about a millisecond.
// It is a fast hint for the local AI stage, never a verdict. Trained on made-up text only.
import { BUCKETS, BIAS, WEIGHTS } from "./classifier-weights.js";

function bucket(gram) {
  let h = 0x811c9dc5;
  for (const ch of gram) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h % BUCKETS;
}

export function classify(text) {
  const t = String(text ?? "").toLowerCase().trim().replace(/\s+/g, " ");
  const chars = [...t];
  const grams = new Set();
  for (let i = 0; i + 3 <= chars.length; i++) grams.add(chars.slice(i, i + 3).join(""));
  for (const w of t.match(/\p{L}[\p{L}\p{N}_]*|\p{N}+/gu) ?? []) grams.add(`w:${w}`);
  const idx = new Set([...grams].map(bucket));
  const norm = Math.max(1, Math.sqrt(idx.size));
  let z = BIAS;
  for (const i of idx) z += WEIGHTS[i] / norm;
  const score = 1 / (1 + Math.exp(-z));
  const band = score >= 0.7 ? "high" : score >= 0.3 ? "medium" : "low";
  return { score: Number(score.toFixed(3)), band };
}
