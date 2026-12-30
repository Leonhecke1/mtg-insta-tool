#!/usr/bin/env python3
"""
Voice-over mit Kokoro (kokoro-onnx, https://github.com/thewh1teagle/kokoro-onnx),
klein genug fuer einen Server ohne Grafikkarte, Apache-2.0.

Aufruf (vom Node-Server):
  python kokoro_tts.py <job.json>
job.json: {"texts": ["...", ...], "outDir": "...", "prefix": "voice-",
           "model": "/opt/kokoro/kokoro-v1.0.int8.onnx", "voices": "/opt/kokoro/voices-v1.0.bin",
           "voice": "am_michael", "speed": 1.0,
           "roles": {"A": "af_heart", "B": "am_michael"}, "roleList": ["A", "B", ...],  (optional)
           "voiceList": ["af_heart", "am_michael", ...],                              (optional, alt)
           "listVoices": false}                                                        (optional)

Laedt das Modell EINMAL pro Reel und schreibt <outDir>/<prefix><i>.wav je Text.
Ausgabe auf stdout (zeilenweise):
  VOICES a,b,c        Stimmen in der voices-Datei (get_voices)
  WARN <text>         angeforderte Stimme fehlt / wurde ersetzt
  ROLES {json}        tatsaechlich benutzte Stimmen: {"narrator": .., "A": .., "B": ..}
  OK <i>              Datei i fertig

Ohne roles/voiceList spricht jeder Text mit "voice" (Erzaehler der Detail-Reels).
Mit roles + roleList (parallel zu texts) spricht jede Figur des Tisch-Reels mit eigener
Stimme. Fehlt eine angeforderte Stimme in der voices-Datei, nimmt das Skript eine andere
vorhandene (fuer die zweite Figur moeglichst anderes Geschlecht als die erste) statt
abzubrechen. Gibt es nur eine Stimme, bekommen beide dieselbe ("same": true in ROLES);
dann verschiebt der Node-Server eine Figur per ffmpeg (src/render/table/voices.ts).
listVoices: nur VOICES + ROLES ausgeben, nichts vertonen (npm run tts-check).
"""
import json
import os
import sys

# Vorzugsreihenfolge fuer Ersatzstimmen (gut klingende englische Stimmen zuerst)
PREFERRED = ["af_heart", "am_michael", "af_bella", "am_fenrir", "af_nicole", "am_puck", "bf_emma", "bm_george", "af_sarah", "am_adam"]


def gender(v):
    return v[1] if len(v) > 2 and v[2] == "_" and v[1] in "fm" else None


def pick(available, avoid, want_gender=None):
    """Ersatzstimme: nicht in avoid, bevorzugt want_gender, englisch (a*/b*) vor anderen."""
    pool = [v for v in available if v not in avoid]
    if not pool:
        return None

    def rank(v):
        return (
            0 if want_gender and gender(v) == want_gender else 1,
            PREFERRED.index(v) if v in PREFERRED else len(PREFERRED),
            0 if v[:1] in "ab" else 1,
            v,
        )

    return sorted(pool, key=rank)[0]


def resolve(requested, available, taken, other=None, lock=None):
    """Angeforderte Stimme, sonst Ersatz (anders als taken, moeglichst anderes Geschlecht als other;
    mit lock="f"/"m" nur Stimmen dieses Geschlechts, z. B. 3D-Tisch: zwei Frauenstimmen)."""
    if requested in available and requested not in taken:
        return requested
    want = None
    if lock:
        want = lock
        # gleiches Geschlecht: moeglichst anderer Akzent (a* amerikanisch, b* britisch) als die andere Figur
        acc = other[:1] if other else None
        pool = [v for v in available if v not in taken and gender(v) == lock and v[:1] in "ab" and v[:1] != acc]
        if acc and pool:
            v = pick(pool, taken, lock)
            print(f"WARN Stimme {requested!r} fehlt oder ist vergeben -> {v}", flush=True)
            return v
    elif other and gender(other):
        want = "f" if gender(other) == "m" else "m"
    elif gender(requested or ""):
        want = gender(requested)
    v = pick(available, taken, want)
    if requested not in available:
        print(f"WARN Stimme {requested!r} fehlt in der voices-Datei -> {v or (sorted(taken)[0] if taken else '?')}", flush=True)
    elif v:
        print(f"WARN Stimme {requested!r} ist schon an die andere Figur vergeben -> {v}", flush=True)
    if v is None:
        # nur noch bereits benutzte Stimmen uebrig: dieselbe nehmen (Node unterscheidet per ffmpeg)
        v = requested if requested in available else (sorted(taken)[0] if taken else available[0])
    return v


def main() -> None:
    job = json.load(open(sys.argv[1], encoding="utf-8"))
    import soundfile as sf
    from kokoro_onnx import Kokoro

    kokoro = Kokoro(job["model"], job["voices"])
    try:
        available = sorted(kokoro.get_voices())
    except Exception:  # aeltere kokoro-onnx ohne get_voices
        available = sorted(getattr(kokoro, "voices", {}).keys()) if isinstance(getattr(kokoro, "voices", None), dict) else []
    print("VOICES " + ",".join(available), flush=True)
    if not available:
        print("WARN voices-Datei enthaelt keine Stimmen", flush=True)
        sys.exit(3)
    if len(available) == 1:
        print(f"WARN voices-Datei enthaelt nur eine Stimme ({available[0]}) - beide Figuren klingen gleich", flush=True)

    narrator = resolve(job.get("voice") or "am_michael", available, set())
    roles = job.get("roles") or {}
    used = {"narrator": narrator}
    if roles:
        # B (Erklaerer, spricht am meisten) zuerst, A muss sich davon unterscheiden
        lock = job.get("gender") if job.get("gender") in ("f", "m") else None
        ra = roles.get("A")
        # mit lock: A behaelt seine Stimme, wenn vorhanden; Ersatz fuer B dann mit anderem Akzent als A
        keep_a = lock and ra in available and ra != roles.get("B")
        b = resolve(roles.get("B") or narrator, available, {ra} if keep_a else set(), other=ra if keep_a else None, lock=lock)
        a = resolve(roles.get("A") or narrator, available, {b}, other=b, lock=lock)
        used.update({"A": a, "B": b, "same": a == b})
    print("ROLES " + json.dumps(used), flush=True)
    if job.get("listVoices"):
        return

    role_list = job.get("roleList") or []
    voice_list = job.get("voiceList") or []
    speed = float(job.get("speed") or 1.0)
    out_dir, prefix = job["outDir"], job.get("prefix", "voice-")
    for i, text in enumerate(job["texts"]):
        if not text.strip():
            continue
        if roles and i < len(role_list) and role_list[i] in ("A", "B"):
            v = used[role_list[i]]
        else:
            v = (voice_list[i] if i < len(voice_list) else None) or narrator
            if v not in available:
                v = narrator
        samples, sr = kokoro.create(text, voice=v, speed=speed, lang="en-us")
        # 16-bit PCM: das liest auch Rhubarb Lip Sync (Mundformen im Tisch-Reel)
        sf.write(os.path.join(out_dir, f"{prefix}{i}.wav"), samples, sr, subtype="PCM_16")
        print(f"OK {i}", flush=True)


if __name__ == "__main__":
    main()
