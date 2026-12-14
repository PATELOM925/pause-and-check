const KINDS = {
  txt: "text",
  eml: "email",
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  heic: "image",
};
const READ_TIMEOUT_MS = 30000;
const PICTURE_READER_LANGS = ["en", "zh"];

export const FILE_ACCEPT = Object.keys(KINDS).map((ext) => "." + ext).join(",");
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export function fileKind(name) {
  const match = /\.([a-z0-9]+)$/i.exec(typeof name === "string" ? name : "");
  return (match && KINDS[match[1].toLowerCase()]) || null;
}

export function readerMissesLanguage(read, lang) {
  return Boolean(read?.ocr || read?.kind === "image") && !PICTURE_READER_LANGS.includes(lang);
}

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export async function readFileLocally(file, lang = "en") {
  const kind = fileKind(file?.name);
  if (!kind) return { text: "", kind: null, error: "unsupported" };
  if (file.size > MAX_FILE_BYTES) return { text: "", kind, error: "too-big" };
  try {
    if (kind === "text") {
      const text = (await file.text()).replace(/^\uFEFF/, "").trim();
      return { text, kind, ocr: false };
    }
    const res = await fetch("/api/read-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: file.name, lang, dataBase64: await toBase64(file) }),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    const data = await res.json();
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    return { text, kind, ocr: data?.ocr === true, error: text ? undefined : "unreadable" };
  } catch {
    return { text: "", kind, error: "unreadable" };
  }
}
