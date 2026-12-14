// Open a file: the pure parts of app/js/file-read.js. Made-up data only. No network.

import { test } from "node:test";
import assert from "node:assert/strict";
import { fileKind, readerMissesLanguage, readFileLocally, FILE_ACCEPT, MAX_FILE_BYTES } from "../app/js/file-read.js";

test("file-read: kinds by extension, unknown types are null", () => {
  assert.equal(fileKind("note.TXT"), "text");
  assert.equal(fileKind("mail.eml"), "email");
  assert.equal(fileKind("letter.pdf"), "pdf");
  for (const name of ["a.png", "a.jpg", "a.JPEG", "a.heic"]) assert.equal(fileKind(name), "image");
  for (const name of ["a.exe", "a.docx", "png", "", undefined, null]) assert.equal(fileKind(name), null);
  assert.equal(FILE_ACCEPT, ".txt,.eml,.pdf,.png,.jpg,.jpeg,.heic");
});

test("file-read: the language note shows only for read pictures in hi, gu, ur", () => {
  for (const lang of ["hi", "gu", "ur"]) assert.equal(readerMissesLanguage({ ocr: true }, lang), true);
  for (const lang of ["en", "zh"]) assert.equal(readerMissesLanguage({ ocr: true }, lang), false);
  assert.equal(readerMissesLanguage({ kind: "image", text: "", error: "unreadable" }, "ur"), true);
  assert.equal(readerMissesLanguage({ kind: "pdf", ocr: false }, "hi"), false);
  assert.equal(readerMissesLanguage(null, "hi"), false);
});

test("file-read: .txt is read in the browser as UTF-8, with no network call", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("a .txt file must not call the bridge");
  try {
    const file = new File(["\uFEFF  आपका खाता बंद है 你好 \n"], "made-up.txt");
    assert.deepEqual(await readFileLocally(file, "hi"), { text: "आपका खाता बंद है 你好", kind: "text", ocr: false });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("file-read: unknown type and too-big files are refused before any upload", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => assert.fail("no bridge call expected");
  try {
    assert.equal((await readFileLocally(new File(["x"], "a.exe"))).error, "unsupported");
    const big = new File([new Uint8Array(MAX_FILE_BYTES + 1)], "big.png");
    assert.equal((await readFileLocally(big)).error, "too-big");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("file-read: pictures, PDFs and emails go to the local bridge; failures ask the user to type", async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  const answers = [
    { text: " Pay $100 with a gift card. ", ocr: true },
    { text: "", error: "This reader works only on a Mac" },
  ];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return { json: async () => answers.shift() };
  };
  try {
    const read = await readFileLocally(new File(["png"], "scam.png"), "zh");
    assert.deepEqual(read, { text: "Pay $100 with a gift card.", kind: "image", ocr: true, error: undefined });
    assert.equal(calls[0].url, "/api/read-file");
    assert.deepEqual(calls[0].body, { name: "scam.png", lang: "zh", dataBase64: btoa("png") });

    const failed = await readFileLocally(new File(["%PDF"], "scan.pdf"));
    assert.equal(failed.text, "");
    assert.equal(failed.error, "unreadable");

    globalThis.fetch = async () => { throw new Error("bridge is down"); };
    assert.equal((await readFileLocally(new File(["x"], "a.eml"))).error, "unreadable");
  } finally {
    globalThis.fetch = realFetch;
  }
});
