// Local speech-to-text helper: calls local /api/transcribe first, then falls back to speaker-checked script.

// Browser microphones often produce WebM/Opus. Normalize recordings locally for whisper.cpp.
async function whisperAudio(blob) {
  if (!globalThis.OfflineAudioContext || /wav/i.test(blob.type)) return blob;
  const context = new OfflineAudioContext(1, 1, 16000);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  const samples = audio.getChannelData(0);
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const tag = (at, text) => new Uint8Array(buffer, at, text.length).set(new TextEncoder().encode(text));
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, audio.sampleRate, true);
  view.setUint32(28, audio.sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export async function transcribe(audioBlob, { langHint = "en", fallbackTranscript = "" } = {}) {
  if (audioBlob) {
    try {
      const url = `/api/transcribe?lang=${encodeURIComponent(langHint)}`;
      const options = {
        method: "POST",
        body: await whisperAudio(audioBlob),
      };
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        options.signal = AbortSignal.timeout(35000);
      }
      const res = await fetch(url, options);
      if (res.ok) {
        const data = await res.json();
        const text = typeof data?.text === "string" ? data.text.trim() : "";
        if (text && data?.engine === "whisper") {
          return { text, lang: langHint, engine: "whisper" };
        }
      }
    } catch {
      // Fall back cleanly when local bridge or whisper is unavailable.
    }
  }

  if (fallbackTranscript) {
    return { text: fallbackTranscript, lang: langHint, engine: "script" };
  }

  return { text: "", lang: langHint, engine: "script" };
}

function stopMediaStream(stream) {
  if (!stream || typeof stream.getTracks !== "function") return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export function record({ onStop, onError } = {}) {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  const Recorder = globalThis.MediaRecorder;

  if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function" || typeof Recorder !== "function") {
    Promise.resolve().then(() => {
      onError?.(new Error("Local microphone recording is unavailable in this browser."));
    });
    return { stop() {} };
  }

  let recorder = null;
  let stream = null;
  let stopRequested = false;
  const chunks = [];

  mediaDevices
    .getUserMedia({ audio: true })
    .then((mediaStream) => {
      stream = mediaStream;
      if (stopRequested) {
        stopMediaStream(stream);
        onStop?.(new Blob([], { type: "audio/webm" }));
        return;
      }

      recorder = new Recorder(stream);
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };
      recorder.onstop = () => {
        const mimeType = recorder.mimeType || "audio/webm";
        stopMediaStream(stream);
        onStop?.(new Blob(chunks, { type: mimeType }));
      };
      recorder.onerror = (event) => {
        stopMediaStream(stream);
        onError?.(event?.error || new Error("Microphone recording failed."));
      };
      recorder.start();
    })
    .catch((err) => {
      stopMediaStream(stream);
      onError?.(err instanceof Error ? err : new Error(String(err || "Microphone permission denied.")));
    });

  return {
    stop() {
      stopRequested = true;
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
      } else if (stream) {
        stopMediaStream(stream);
      }
    },
  };
}
