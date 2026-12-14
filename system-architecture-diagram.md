# Pause and Check architecture

The browser performs the basic check. A Python server bound to `127.0.0.1` serves the app and connects it to optional local services. The [README](README.md) covers startup and the four-step demo.

```mermaid
flowchart TD
  Input[Text or reviewed transcript] --> Rules[Rules and local classifier]
  Rules --> Result[Warning level and highlighted evidence]
  Rules -->|Local AI enabled and signal found| Bridge[Python bridge]
  Bridge --> Assessment[Assessment and validation]
  Assessment --> Client[Ollama client]
  Assessment --> Retrieval[Local guidance]
  Retrieval --> Cache[(Public source cache)]
  Assessment -->|Online lookup enabled| Web[Official page lookup]
  Web --> Cache
  Assessment -->|Validated model response| Result
```

## How the decision works

1. [Rules](app/js/engine/rules.js) match phrases and patterns against the message. [Sign definitions](app/data/signs.json) link to the official sources. A [classifier](app/js/engine/classifier.js) provides a separate score for the message.
2. [The decision engine](app/js/engine/check.js) returns the rule result when local AI is off. It also skips the model when there are no signs and the classifier band is low.
3. [Assessment](server/assessment.py) selects an installed model, retrieves relevant guidance and validates the response. [The Ollama client](server/ollama_client.py) handles model discovery, chat and embeddings. When no text model is available, the rules still work.
4. Added signs require matching evidence. With signs present, the model can choose careful or stop. A high classifier band and a rules result of stop together prevent a downgrade. An invalid model level leaves the merged result unchanged.
5. [The result view](app/js/ui/result-view.js) displays the message, evidence and next steps. [The guided demo](app/js/demo.js) renders the scripted text, voice, picture and call formats.

## Local API

The [bridge](server/bridge.py) accepts browser POST requests from the matching local origin. Use JSON for request bodies except for audio transcription and the bodyless Ollama start request.

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /api/health` | None | Rules, Ollama models, retrieval, transcription and voice availability |
| `POST /api/ollama/start` | Local origin and `X-Pause-Check: start` | Whether the installed service is up |
| `POST /api/explain` | `text`, `lang`, `signs`, `system1`, optional `allowWeb` | Additional signs, suggested level, guidance and sources, or a rules-only fallback |
| `POST /api/read-file` | `name`, `lang`, `dataBase64`, up to 10 MiB decoded | Extracted text, file kind and OCR status, or an error |
| `POST /api/transcribe?lang=en` | Audio bytes or multipart audio | Transcript, language and engine |
| `POST /api/translate` | `text` up to 2,000 characters, `sourceLanguage`, `targetLanguage` | Display translation or null |
| `POST /api/tts` | `text`, `lang` | WAV audio when a local voice is available |

**API changes** — The standalone `/api/read-image` and `/api/verify-sources` routes now return 404. Use `/api/read-file` for pictures. Source lookup runs as part of `/api/explain` with explicit `allowWeb: true` and a local text model. There is no standalone lookup replacement.

## Local dependencies

- Plain text files are read in the browser. [File reading](server/file_reader.py) handles email locally. PNG and JPEG uploads try an installed Ollama vision model before falling back to Apple Vision. HEIC and PDF reading use the [macOS helper](server/mac_read.swift) with Swift or a compiled helper. File reading is independent of the text AI switch.
- The bridge uses Ollama on port 11434. The preferred text model is `qwen3:0.6b`. [Retrieval](server/local_rag.py) uses local embeddings when available and word matching otherwise.
- Whisper supports a local CLI or server on port 8080. See [voice configuration](README.md#optional-local-features). Transcription uses a temporary audio file which the bridge removes after processing.
- Optional Kokoro speech needs `models/kokoro-v1.0.onnx`, `models/voices-v1.0.bin` and a Python environment at `models/kokoro-env` with NumPy, SoundFile and kokoro-onnx. Browser voices provide a fallback where available.
- The [classifier training script](tools/train_classifier.py) requires NumPy. The shipped weights work without Python training dependencies.

## Data and limitations

[Official lookup](server/web_verify.py) uses a [curated source list](server/official_sources.json). With online lookup enabled, searches use recognized public names or categories and fixed topic words. Sites can see the requesting IP address. Public page information is cached in SQLite under `data/`. Cached guidance may be stale. Retrieved links are shown only when backed by the verified sources for that check.

The optional family code word is saved in browser local storage until cleared. Use a fictional value. The scripted call does not connect to a phone call. The demo picture has prepared text and does not test OCR.

The classifier was trained on synthetic examples. The [held-out messages](tests/fixtures/heldout.json) exercise five languages but cannot establish real-world accuracy. Translation, speech recognition and generated guidance can be wrong. A lack of detected signs does not establish authenticity.
