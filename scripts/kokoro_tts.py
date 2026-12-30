#!/usr/bin/env python3
"""
Voice-over mit Kokoro (kokoro-onnx, https://github.com/thewh1teagle/kokoro-onnx),
klein genug fuer einen Server ohne Grafikkarte, Apache-2.0.

Aufruf (vom Node-Server):
  python kokoro_tts.py <job.json>
job.json: {"texts": ["...", ...], "outDir": "...", "prefix": "voice-",
           "model": "/opt/kokoro/kokoro-v1.0.int8.onnx", "voices": "/opt/kokoro/voices-v1.0.bin",
           "voice": "am_michael", "speed": 1.0,
           "voiceList": ["af_heart", "am_michael", ...]}   (optional)

Laedt das Modell EINMAL pro Reel und schreibt <outDir>/<prefix><i>.wav je Text.
Eine Zeile "OK <i>" pro fertiger Datei auf stdout. Ohne voiceList ist die Stimme
eine feste Voreinstellung: jede Szene klingt gleich. Mit voiceList (parallel zu
texts, leere Eintraege = voice) spricht jeder Text mit eigener Stimme, z. B. die
zwei Figuren im Tisch-Reel (src/render/tableReel.ts).
"""
import json
import os
import sys


def main() -> None:
    job = json.load(open(sys.argv[1], encoding="utf-8"))
    import soundfile as sf
    from kokoro_onnx import Kokoro

    kokoro = Kokoro(job["model"], job["voices"])
    voice = job.get("voice") or "am_michael"
    voice_list = job.get("voiceList") or []
    speed = float(job.get("speed") or 1.0)
    out_dir, prefix = job["outDir"], job.get("prefix", "voice-")
    for i, text in enumerate(job["texts"]):
        if not text.strip():
            continue
        v = (voice_list[i] if i < len(voice_list) else None) or voice
        samples, sr = kokoro.create(text, voice=v, speed=speed, lang="en-us")
        # 16-bit PCM: das liest auch Rhubarb Lip Sync (Mundformen im Tisch-Reel)
        sf.write(os.path.join(out_dir, f"{prefix}{i}.wav"), samples, sr, subtype="PCM_16")
        print(f"OK {i}", flush=True)


if __name__ == "__main__":
    main()
