<img src="assets/icon.svg" width="64" height="64" alt="">

# Pause and Check
Pause and Check looks for common scam warning signs in messages. **Use made-up examples only.** Never enter real messages, recordings, screenshots or personal details. A check can miss warning signs.

## What it looks like

All screenshots use made-up messages. They show the real app running on a laptop, with no internet and no AI model.

<p>
  <img src="assets/screenshots/home.png" width="640" alt="Home screen: four ways to check a message: text, voice note, picture, phone call">
  <img src="assets/screenshots/result-ircc-ur-phone.png" width="200" alt="Phone-sized result in Urdu for a fake IRCC message: Stop, with 6 warning signs">
</p>

A fake Service Canada text says a SIN is blocked and asks for a $100 gift card. The result is **Stop**, with one next step, and the exact words that are warning signs:

<p>
  <img src="assets/screenshots/result-sin-en.png" width="420" alt="Result: Stop. Strong warning signs. The message says it is from Service Canada. Next step: open Canada.ca yourself">
  <img src="assets/screenshots/signs-sin-en.png" width="420" alt="The original message with the warning words marked, and the list of 4 warning signs">
</p>

## Run locally

Use Python 3.12 or later and a modern browser. From the project folder, run the command for your platform.

| Platform | Command |
| --- | --- |
| macOS or Linux | `python3 server/bridge.py` |
| Windows | `python server/bridge.py` or `py -3 server/bridge.py` |

Open [Pause and Check](http://127.0.0.1:8787/) and leave the terminal open. Press **Ctrl+C** to stop the server. The basic demo needs no account, API key, package installation or model download.

## Try the demo

Choose **English → Start demo** on the home screen. The same made-up emergency appears in four formats. Choose **Next** on each result to advance through all four steps, or select a format directly. Choose **Finish demo** after the call.

| Format | What to try |
| --- | --- |
| Message | Read the request for bail money and choose **Check now**. |
| Voice note | Play the synthetic voice. **Check now** uses the prepared transcript, so Whisper can stay off. |
| Picture | Compare the screenshot with the prepared text underneath it. The demo checks that text without image recognition. |
| Phone call | Accept the scripted call notice. Listen for urgency, a cash pickup and secrecy. Hang up to see the check for the lines played so far. No microphone or real call is involved. |

For the full script, expect **Stop. Strong warning signs.** Try hanging up after the first line to compare the result.

### Other examples

1. Choose a language and select a made-up example on the home screen.
2. Review the message, run the check and look for the warning signs and suggested next step.
3. Choose **Read aloud** to hear the result if a matching offline voice is available. Use **Stop reading** to interrupt it.
4. For a voice demo, open **Voice note or speak** and choose a supplied clip. A prepared transcript demonstrates the flow even when live transcription is unavailable.

## Optional local features

Start with the text demo. The app does not install these services for you.

| Feature | Local setup |
| --- | --- |
| Read aloud | English, Hindi and Mandarin use the local Kokoro voice (see [local dependencies](system-architecture-diagram.md#local-dependencies)). Gujarati and Urdu, or a missing Kokoro, use a voice installed on the computer. If neither exists, use the on-screen result. |
| Microphone and audio transcription | Whisper is enabled by default when the local CLI and model are present. The microphone starts only when you choose to speak. |
| Extra text checks | Turn on **Use local AI (Ollama)** in Settings. The app reuses an existing Ollama service or starts the installed program locally. A text model such as `qwen3:0.6b` must already be installed. Turning it off disables extra text checks for this page and leaves the service running. |
| Picture reading | PNG and JPEG uploads first try a local Ollama vision model. On macOS, Apple Vision and PDFKit support fallback image reading, HEIC and PDFs. The scripted demo uses prepared text. |
| Show the message in my language | On the result page, the browser's on-device translator is used when its language pack is already installed. Otherwise the bridge asks an installed Ollama model (`gemma4:e4b`, `gemma4:e2b` or `qwen2.5:3b`). It never downloads a model, and the translation is only shown, never used to decide. |
| Official-page lookup | Off by default. See [Official-page lookup](#official-page-lookup-optional-off-by-default). |

On Windows, the bridge automatically looks for `models/whisper/Release/whisper-cli.exe` (with its DLLs) and `models/ggml-base.bin` at startup. These files stay on the laptop. Restart the bridge after adding them. The model loads only for transcription. A separate whisper-server on `127.0.0.1:8080` can also be used when the CLI is unavailable.

For a custom Whisper installation, replace both example paths with existing files. Run these commands in the same PowerShell window before starting the app.

```powershell
$env:WHISPER_CLI = "C:\tools\whisper-cli.exe"
$env:WHISPER_MODEL = "C:\models\ggml-small.bin"
python server/bridge.py
```

## How a check works

The browser looks for nine warning signs and highlights the words it found. A small classifier provides a second signal. The three possible results are **No signs found**, **Careful** and **Stop**. Even a message with no matching signs can be fraudulent.

With local AI enabled, an installed model can add evidence and help choose the warning level. The model can make mistakes. See [architecture, API and limitations](system-architecture-diagram.md) for the decision rules.

## Official-page lookup (optional, off by default)

Enable **Use local AI** and **Look up official pages online** in Settings to try online lookup. A search uses a recognized organization or category and a limited set of topic words. The search provider and websites can see your IP address. The bridge caches public source information in `data/rag-cache.db`. Use fictional examples only.

## Contributors

| Contributor | Work |
| --- | --- |
| **Om** | Set up the project, repository, specifications and development checks. Built the first clickable prototype, multilingual content, file upload and reading flow, and demo presentation. |
| **Awais** | Built the core multilingual app and local server, classifier, model decision flow, guided demo, voice features and official-page lookup. |
| **Tirth** | Developed warning signs, checked official quotes, and created demo scenarios and held-out test messages. |
| **Mohit** | Built a parallel text-checking prototype with phrase matching, text normalization and a trained language-processing model. |

## Troubleshooting

- **Page won't load** — Check the address printed in the terminal. If port 8787 is busy, run the following in PowerShell and visit [port 8791](http://127.0.0.1:8791/). The setting lasts for that terminal session.

  ```powershell
  $env:PORT = "8791"
  python server/bridge.py
  ```

- **"AI isn't ready"** — Turn **Use local AI** off and on, or press refresh in Settings. The bridge reuses a running Ollama or starts the installed one on `127.0.0.1` only. If it still fails, check that `ollama list` shows `qwen3:0.6b`. Text checks keep working without it.
- **Read aloud sounds robotic or is silent** — Natural voices need the Kokoro files in `models/` and the bridge restarted. Gujarati and Urdu always use the computer's own voice.
- **A feature is unavailable** — Open **Settings** or [the service status page](http://127.0.0.1:8787/api/health) on the same port as the app. With `rules` true, text checks work even if Ollama and Whisper are down. The Whisper CLI also needs a valid model file.

## Development

Run `node tools/check.mjs` in a Git checkout with Node.js 22 and Python 3.12 or later. See the [contribution guide](CONTRIBUTING.md) for tests and review expectations and the [architecture reference](system-architecture-diagram.md) for service setup, data flow and API changes.
