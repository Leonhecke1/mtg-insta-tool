import * as fs from "fs";
import * as path from "path";
import { config } from "../../config";
import { TaskCancelled } from "../../tasks/tasks";
import { spawnFfmpeg } from "../procs";
import { speakable, synthesizeVoices } from "../reel";

/**
 * Stimmen + Mundformen fuer das Tisch-Reel.
 *
 * Stimmen: mit TTS_ENGINE=kokoro spricht jede Figur mit eigener Kokoro-Stimme
 * (TABLE_VOICE_A / TABLE_VOICE_B, scripts/kokoro_tts.py mit "voiceList"). Andere
 * Engines (Piper, Dia, VoiceStudio) haben nur eine Stimme -> synthesizeVoices.
 *
 * Mundformen (Preston-Blair-Satz wie bei Rhubarb: A-H, X):
 *  - RHUBARB_BIN gesetzt: Rhubarb Lip Sync (MIT) erkennt die Laute in der WAV,
 *    der Sprechtext hilft dabei (--dialogFile).
 *  - sonst / bei Fehler: aus der Lautstaerke der WAV (leise = zu, laut = weit offen).
 */

export type Voice = { file: string; seconds: number } | null;
export interface MouthCue {
  start: number;
  end: number;
  value: string;
}

export async function synthesizeDialogue(
  lines: { text: string; who: "A" | "B" }[],
  dir: string,
  prefix: string,
  report: (step: string, p?: number) => void = () => undefined
): Promise<Voice[]> {
  const texts = lines.map((l) => speakable(l.text));
  if (config.ttsEngine === "kokoro") {
    try {
      return await kokoroTwoVoices(texts, lines.map((l) => (l.who === "A" ? config.tableVoiceA : config.tableVoiceB)), dir, prefix, report);
    } catch (err) {
      if (err instanceof TaskCancelled) throw err;
      console.warn(`[table] Kokoro mit zwei Stimmen fehlgeschlagen, nutze Standard-TTS: ${err instanceof Error ? err.message : err}`);
    }
  }
  return synthesizeVoices(texts, dir, prefix, report);
}

async function kokoroTwoVoices(
  texts: string[],
  voiceList: string[],
  dir: string,
  prefix: string,
  report: (step: string, p?: number) => void
): Promise<Voice[]> {
  const jobFile = path.join(dir, `${prefix}kokoro-job.json`);
  fs.writeFileSync(
    jobFile,
    JSON.stringify({ texts, outDir: dir, prefix, model: config.kokoroModel, voices: config.kokoroVoices, voice: config.kokoroVoice, voiceList, speed: config.kokoroSpeed * config.tableSpeed })
  );
  const script = path.join(__dirname, "..", "..", "..", "scripts", "kokoro_tts.py");
  report(`Sprachaufnahme (Kokoro, 2 Stimmen) 0/${texts.length}`, 0);
  const { proc, done } = spawnFfmpeg(config.kokoroPython, [script, jobFile]);
  let n = 0;
  proc.stdout?.on("data", (d) => {
    n += (String(d).match(/^OK \d+/gm) ?? []).length;
    try {
      report(`Sprachaufnahme (Kokoro, 2 Stimmen) ${n}/${texts.length}`, (n / texts.length) * 0.08);
    } catch {
      /* abgebrochen */
    }
  });
  const timer = setTimeout(() => proc.kill("SIGKILL"), config.kokoroTimeoutMin * 60_000);
  try {
    await done;
  } finally {
    clearTimeout(timer);
    fs.rmSync(jobFile, { force: true });
  }
  const out: Voice[] = texts.map((t, i) => {
    const file = path.join(dir, `${prefix}${i}.wav`);
    if (!t || !fs.existsSync(file)) return null;
    const w = readWav(file);
    return w ? { file, seconds: w.samples.length / w.rate } : null;
  });
  if (!out.some(Boolean)) throw new Error("Kokoro hat keine Audiodateien erzeugt");
  return out;
}

// --- WAV lesen (PCM 16 bit oder float 32, mono oder Kanal 1) ------------------

export function readWav(file: string): { rate: number; samples: Float32Array } | null {
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let pos = 12;
  let fmt = 1, ch = 1, rate = 24000, bits = 16;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") {
      fmt = buf.readUInt16LE(body);
      ch = buf.readUInt16LE(body + 2);
      rate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
      if (fmt === 0xfffe) fmt = buf.readUInt16LE(body + 24); // WAVE_FORMAT_EXTENSIBLE
    } else if (id === "data") {
      const bytes = bits / 8;
      const n = Math.floor(Math.min(size, buf.length - body) / (bytes * ch));
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const o = body + i * bytes * ch;
        samples[i] = fmt === 3 && bits === 32 ? buf.readFloatLE(o) : bits === 16 ? buf.readInt16LE(o) / 32768 : 0;
      }
      return { rate, samples };
    }
    pos = body + size + (size % 2);
  }
  return null;
}

// --- Mundformen ---------------------------------------------------------------

/** Mundformen aus der Lautstaerke: 30 Fenster pro Sekunde, Schwellen relativ zum Pegel der Zeile */
export function amplitudeCues(file: string): MouthCue[] {
  const w = readWav(file);
  if (!w) return [];
  const step = Math.round(w.rate / 30);
  const rms: number[] = [];
  for (let i = 0; i < w.samples.length; i += step) {
    let s = 0;
    const end = Math.min(w.samples.length, i + step);
    for (let k = i; k < end; k++) s += w.samples[k] * w.samples[k];
    rms.push(Math.sqrt(s / Math.max(1, end - i)));
  }
  const peak = [...rms].sort((a, b) => a - b)[Math.floor(rms.length * 0.95)] || 1e-6;
  const cues: MouthCue[] = [];
  rms.forEach((r, i) => {
    const v = r / peak;
    // leichtes Flackern zwischen aehnlichen Formen, damit es nicht wie ein Klappmaul wirkt
    const alt = i % 4 < 2;
    const value = v < 0.08 ? "X" : v < 0.22 ? (alt ? "B" : "A") : v < 0.5 ? (alt ? "C" : "E") : v < 0.8 ? (alt ? "D" : "C") : "D";
    const last = cues[cues.length - 1];
    if (last && last.value === value) last.end = (i + 1) / 30;
    else cues.push({ start: i / 30, end: (i + 1) / 30, value });
  });
  return cues;
}

/** Rhubarb Lip Sync (optional) auf eine Sprachdatei; null bei Fehler/nicht installiert */
async function rhubarbCues(file: string, text: string): Promise<MouthCue[] | null> {
  if (!config.rhubarbBin || !fs.existsSync(config.rhubarbBin)) return null;
  const dialog = file.replace(/\.wav$/i, "-dialog.txt");
  const json = file.replace(/\.wav$/i, "-mouth.json");
  fs.writeFileSync(dialog, text);
  const { proc, done } = spawnFfmpeg(config.rhubarbBin, ["-q", "-f", "json", "-d", dialog, "--extendedShapes", "GHX", "-o", json, file]);
  const timer = setTimeout(() => proc.kill("SIGKILL"), 120_000);
  try {
    await done;
    const data = JSON.parse(fs.readFileSync(json, "utf8"));
    return Array.isArray(data.mouthCues) ? data.mouthCues : null;
  } catch (err) {
    if (err instanceof TaskCancelled) throw err;
    console.warn(`[table] Rhubarb fehlgeschlagen (${path.basename(file)}), Mund folgt der Lautstaerke: ${err instanceof Error ? err.message : err}`);
    return null;
  } finally {
    clearTimeout(timer);
    fs.rmSync(dialog, { force: true });
    fs.rmSync(json, { force: true });
  }
}

/** Mundformen je Zeile (Rhubarb, sonst Lautstaerke). Hoechstens 4 Rhubarb-Prozesse gleichzeitig. */
export async function mouthCuesFor(voices: Voice[], texts: string[]): Promise<{ cues: MouthCue[][]; engine: "rhubarb" | "amplitude" | "mixed" }> {
  const out: MouthCue[][] = voices.map(() => []);
  let rh = 0, amp = 0;
  let next = 0;
  const worker = async () => {
    while (next < voices.length) {
      const i = next++;
      const v = voices[i];
      if (!v) continue;
      const r = await rhubarbCues(v.file, speakable(texts[i]));
      if (r && r.length) {
        out[i] = r;
        rh++;
      } else {
        out[i] = amplitudeCues(v.file);
        amp++;
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { cues: out, engine: rh && amp ? "mixed" : rh ? "rhubarb" : "amplitude" };
}
