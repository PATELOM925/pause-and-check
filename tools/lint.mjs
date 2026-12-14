#!/usr/bin/env node
// Repository checks.
//   node tools/lint.mjs            check the whole repo
//   node tools/lint.mjs --staged   check only staged files (pre-commit hook)
// Errors stop the commit or push. Warnings only print.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const args = new Set(process.argv.slice(2));
const errors = [];
const warnings = [];
const err = (file, msg) => errors.push(`${file}: ${msg}`);
const warn = (file, msg) => warnings.push(`${file}: ${msg}`);
const gitFiles = (...args) => execFileSync("git", [...args, "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);

for (const file of gitFiles("ls-files", "--cached", "--ignored", "--exclude-from=.gitignore")) {
  err(file, "private or generated file is tracked; remove it from the index");
}

const candidates = args.has("--staged")
  ? gitFiles("diff", "--cached", "--name-only", "--diff-filter=ACMR")
  : gitFiles("ls-files", "--cached", "--others", "--exclude-standard");
const files = candidates.filter((file) => existsSync(file) && file !== "LICENSE.md");

const TEXT_EXT = new Set([".js", ".mjs", ".json", ".html", ".css", ".md", ".py", ".yml", ".yaml", ".txt", ".sh", ""]);
const isText = (f) => TEXT_EXT.has(path.extname(f));
const inApp = (f) => f.startsWith("app/");
const isUserFacingData = (f) => /^app\/(data|i18n)\//.test(f) || /(^|\/)card\.html$/.test(f) || f.startsWith("tests/fixtures/");

// ---------- rules ----------
const SECRET_PATTERNS = [
  [/\bsk-(or-v1-)?[A-Za-z0-9_-]{20,}/, "looks like an API key"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, "looks like a GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "looks like a cloud access key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\b(api[_-]?key|password|passwd|secret|token)\s*[:=]\s*["'][^"'\s]{8,}["']/i, "hard-coded secret"],
];
// Four short words joined by hyphens: the shape of a room code. Never commit one.
const ROOM_CODE_SHAPE = /(?<![\w/.-])[a-z]{3,7}-[a-z]{3,7}-[a-z]{3,7}-[a-z]{3,7}(?![\w/.-])/;

// Phone numbers: only made-up 555 numbers and these public help lines are allowed.
const ALLOWED_NUMBERS = new Set(["8884958501", "4168082222"]);
const PHONE = /(?<![\d-])(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})(?![\d-])/g;

// Links in user-facing data must go to official sources or the made-up domain.
const ALLOWED_HOSTS = [
  "canada.ca", "gc.ca", "antifraudcentre-centreantifraude.ca", "getcybersafe.gc.ca", "ontario.ca", "toronto.ca",
  "tps.ca", "211ontario.ca", "tpl.ca", "torontopubliclibrary.ca", "example.invalid", "example.com",
];
const hostAllowed = (h) => ALLOWED_HOSTS.some((a) => h === a || h.endsWith(`.${a}`));

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
const MODEL_FILE = /\.(gguf|ggml|bin|onnx|safetensors|pt|pth|mlmodel|tflite)$/i;

for (const f of files) {
  const size = statSync(f).size;
  if (MODEL_FILE.test(f)) err(f, "model files never go in git; download them on the laptop");
  if (size > 5 * 1024 * 1024) err(f, `file is ${(size / 1048576).toFixed(1)} MB; limit is 5 MB`);
  if (/\.(jpe?g|heic)$/i.test(f) && !inApp(f)) err(f, "keep personal photos out of Git");
  if (!isText(f)) continue;
  const text = readFileSync(f, "utf8");

  for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) err(f, `${what}; remove it and never commit keys`);
  const room = text.match(ROOM_CODE_SHAPE);
  if (room && !f.endsWith(".css")) warn(f, `"${room[0]}" looks like a room code; keep room codes out of git`);

  if (f.endsWith(".json")) {
    try { JSON.parse(text); } catch (e) { err(f, `invalid JSON: ${e.message}`); }
  }

  if (isUserFacingData(f) || inApp(f)) {
    for (const m of text.matchAll(PHONE)) {
      const digits = m[1] + m[2] + m[3];
      if (m[2] === "555" || ALLOWED_NUMBERS.has(digits)) continue;
      err(f, `phone number "${m[0].trim()}" is not made-up (use 555-01xx) or an allowed help line`);
    }
    for (const m of text.matchAll(EMAIL)) {
      if (!/^example\.(com|org|invalid)$/i.test(m[1])) err(f, `email "${m[0]}": use name@example.com`);
    }
  }

  if (isUserFacingData(f)) {
    for (const m of text.matchAll(/https?:\/\/([^/\s"'<>)]+)/g)) {
      if (!hostAllowed(m[1].toLowerCase())) err(f, `link to ${m[1]}: only official sources or example.invalid`);
    }
  }

  if (/^app\/i18n\//.test(f) && f.endsWith(".json")) {
    try {
      for (const [k, v] of Object.entries(JSON.parse(text))) {
        if (/^level\./.test(k) && /\b(is|looks|seems|it's)\s+safe\b/i.test(String(v)) && !/not\s+safe|cannot|can't/i.test(String(v))) {
          err(f, `"${k}" tells the user a message is safe; never say safe`);
        }
        if (/safe/i.test(k) && /^level\./.test(k)) err(f, `"${k}": there is no "safe" level`);
      }
    } catch { /* reported above */ }
  }

  if (inApp(f) && /\.(m?js|html)$/.test(f)) {
    if (/\beval\s*\(|new\s+Function\s*\(/.test(text)) err(f, "no eval or new Function");
    if (/document\.write\s*\(/.test(text)) err(f, "no document.write");
    if (/\.(inner|outer)HTML\s*\+?=(?!\s*["'`]\s*["'`])/.test(text) && f.endsWith("js")) {
      warn(f, "innerHTML with data can run a scam message as code; use textContent or createElement");
    }
    if (/<script[^>]+src=["']https?:/i.test(text) || /<link[^>]+href=["']https?:[^"']+\.css/i.test(text)) {
      err(f, "no scripts or styles from the internet; the app must work offline");
    }
    for (const m of text.matchAll(/fetch\(\s*["'`](https?:\/\/[^"'`]+)/g)) {
      if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(m[1])) err(f, `fetch to ${m[1]}: the app talks only to 127.0.0.1 (privacy)`);
    }
    if (/^app\/js\/engine\//.test(f) && /\b(document|window)\./.test(text)) err(f, "engine code must not touch the page (keep it testable)");
    if (/console\.log\(/.test(text)) warn(f, "console.log left in");
  }

  if (/(^|\/)server\/[^/]+\.py$/.test(f)) {
    if (/0\.0\.0\.0/.test(text)) err(f, "bind to 127.0.0.1 only, never 0.0.0.0");
    if (/requests\.(get|post)\(\s*["']https?:\/\/(?!127\.0\.0\.1|localhost)/.test(text)) err(f, "server calls only local services");
  }
}

// ---------- report ----------
const gh = process.env.GITHUB_ACTIONS === "true";
for (const w of warnings) console.log(gh ? `::warning::${w}` : `warning  ${w}`);
for (const e of errors) console.log(gh ? `::error::${e}` : `ERROR    ${e}`);
console.log(`lint: ${files.length} files, ${errors.length} errors, ${warnings.length} warnings`);
process.exit(errors.length ? 1 : 0);
