import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { config } from "../../config";
import { TaskCancelled } from "../../tasks/tasks";
import { spawnFfmpeg } from "../procs";
import { speakable, synthesizeVoices } from "../reel";

// eslint-disable-next-line @typescript-eslint/no-var-requires
const ffmpegPath: string | null = require("ffmpeg-static");

/**
 * Stimmen + Mundformen fuer das Tisch-Reel.
 *
 * Stimmen: mit TTS_ENGINE=kokoro spricht jede Figur mit eigener Kokoro-Stimme
 * (TABLE_VOICE_A / TABLE_VOICE_B, scripts/kokoro_tts.py mit "roles"). Das Skript liest
 * die Stimmen in der voices-Datei (get_voices), ersetzt fehlende durch eine andere
 * vorhandene (moeglichst anderes Geschlecht) und meldet, welche wirklich benutzt wurden.
 * Klingen beide Figuren trotzdem gleich (nur eine Stimme in der Datei, altes Skript,
 * Kokoro gescheitert -> Piper/Dia/VoiceStudio mit einer Stimme), wird eine Figur per
 * ffmpeg in Tonhoehe/Klangfarbe und Tempo verschoben (differentiate), damit man die
 * beiden immer auseinanderhalten kann.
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

/** Was beim Vertonen wirklich passiert ist (Log, tts-check) */
export interface DialogueVoiceInfo {
  engine: "kokoro" | "fallback";
  /** Stimmen in der Kokoro-voices-Datei (leer = unbekannt) */
  available: string[];
  /** tatsaechlich benutzte Kokoro-Stimmen je Figur (null = unbekannt/kein Kokoro) */
  used: { A: string | null; B: string | null };
  /** Figur, deren Stimme per ffmpeg verschoben wurde (sonst null) */
  shifted: "A" | "B" | null;
  warnings: string[];
}

/** letzte Info (fuer Log/Diagnose) */
export let lastDialogueVoices: DialogueVoiceInfo | null = null;

/** Geschlecht aus dem Kokoro-Namen: af_/bf_/... = weiblich, am_/bm_/... = maennlich */
export const voiceGender = (v: string | null | undefined): "f" | "m" | null => (v && /^[a-z][fm]_/.test(v) ? (v[1] as "f" | "m") : null);

/** Stimmenwahl je Reel-Art: 2D-Tisch nutzt TABLE_VOICE_A/B, 3D-Tisch TABLE3D_VOICE_A/B (nur weiblich) */
export interface DialogueVoiceOpts {
  roles?: { A: string; B: string };
  /** Ersatzstimmen nur aus diesem Geschlecht (sonst moeglichst anderes Geschlecht als die andere Figur) */
  gender?: "f" | "m";
}

export async function synthesizeDialogue(
  lines: { text: string; who: "A" | "B" }[],
  dir: string,
  prefix: string,
  report: (step: string, p?: number) => void = () => undefined,
  opts: DialogueVoiceOpts = {}
): Promise<Voice[]> {
  const texts = lines.map((l) => speakable(l.text));
  const who = lines.map((l) => l.who);
  let voices: Voice[] | null = null;
  let info: DialogueVoiceInfo = { engine: "fallback", available: [], used: { A: null, B: null }, shifted: null, warnings: [] };
  if (config.ttsEngine === "kokoro") {
    try {
      const r = await kokoroTwoVoices(texts, who, dir, prefix, report, opts);
      voices = r.voices;
      info = r.info;
    } catch (err) {
      if (err instanceof TaskCancelled) throw err;
      info.warnings.push(`Kokoro mit zwei Stimmen fehlgeschlagen, Standard-TTS (eine Stimme): ${err instanceof Error ? err.message : err}`);
    }
  }
  if (!voices) {
    voices = await synthesizeVoices(texts, dir, prefix, report);
    info.engine = "fallback";
  }
  // Beide Figuren gleich? -> eine Figur hoerbar anders machen
  const same = info.engine === "fallback" || !info.used.A || !info.used.B || info.used.A === info.used.B;
  if (same && voices.some(Boolean)) {
    // weibliche Einheitsstimme: B (der Erklaerer) tiefer; sonst A (die Neugierige) heller
    // nur Frauenstimmen erlaubt (3D-Tisch): A heller statt B tiefer, damit keine maennlich klingt
    const target: "A" | "B" = opts.gender !== "f" && voiceGender(info.used.B ?? info.used.A) === "f" ? "B" : "A";
    info.shifted = target;
    info.warnings.push(
      `Beide Figuren haetten dieselbe Stimme (${info.engine === "kokoro" ? info.used.A ?? "?" : `Engine ${config.ttsEngine}, Fallback`}) -> Figur ${target} wird per ffmpeg ${target === "A" ? "heller/schneller" : "tiefer/langsamer"} gemacht. Abhilfe: SERVER_TODO.md, Kokoro-Stimmen (voices-v1.0.bin) installieren`
    );
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      if (v && who[i] === target) voices[i] = await differentiate(v, target === "A" ? "up" : "down");
    }
  }
  lastDialogueVoices = info;
  info.warnings.forEach((w) => console.warn(`[table] ${w}`));
  console.log(
    `[table] Stimmen: engine=${info.engine === "kokoro" ? "kokoro" : `${config.ttsEngine} (Fallback, eine Stimme)`} A=${info.used.A ?? "-"} B=${info.used.B ?? "-"}${info.shifted ? `, Figur ${info.shifted} per ffmpeg verschoben` : ""}`
  );
  return voices;
}

/** Zeilen fuer Kokoro (stdout von kokoro_tts.py) auswerten */
function parseKokoroLines(out: string): { available: string[] | null; roles: Record<string, string> | null; warnings: string[] } {
  let available: string[] | null = null;
  let roles: Record<string, string> | null = null;
  const warnings: string[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("VOICES ")) available = line.slice(7).split(",").map((s) => s.trim()).filter(Boolean);
    else if (line.startsWith("ROLES ")) {
      try {
        roles = JSON.parse(line.slice(6));
      } catch {
        /* ignorieren */
      }
    } else if (line.startsWith("WARN ")) warnings.push(line.slice(5));
  }
  return { available, roles, warnings };
}

let loggedVoices = "";

async function kokoroTwoVoices(
  texts: string[],
  who: ("A" | "B")[],
  dir: string,
  prefix: string,
  report: (step: string, p?: number) => void,
  opts: DialogueVoiceOpts = {}
): Promise<{ voices: Voice[]; info: DialogueVoiceInfo }> {
  const jobFile = path.join(dir, `${prefix}kokoro-job.json`);
  const roles = opts.roles ?? { A: config.tableVoiceA, B: config.tableVoiceB };
  const voiceList = who.map((w) => roles[w]);
  fs.writeFileSync(
    jobFile,
    // voiceList fuer aeltere Skripte; neue nutzen roles/roleList (fehlende Stimmen ersetzen, zwei verschiedene)
    JSON.stringify({ texts, outDir: dir, prefix, model: config.kokoroModel, voices: config.kokoroVoices, voice: config.kokoroVoice, voiceList, roles, roleList: who, gender: opts.gender ?? null, speed: config.kokoroSpeed * config.tableSpeed })
  );
  const script = path.join(__dirname, "..", "..", "..", "scripts", "kokoro_tts.py");
  report(`Sprachaufnahme (Kokoro, 2 Stimmen) 0/${texts.length}`, 0);
  const { proc, done } = spawnFfmpeg(config.kokoroPython, [script, jobFile]);
  let n = 0;
  let stdout = "";
  proc.stdout?.on("data", (d) => {
    stdout += String(d);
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
  const p = parseKokoroLines(stdout);
  const info: DialogueVoiceInfo = { engine: "kokoro", available: p.available ?? [], used: { A: null, B: null }, shifted: null, warnings: p.warnings };
  if (p.available && p.available.join(",") !== loggedVoices) {
    loggedVoices = p.available.join(",");
    console.log(`[table] Kokoro-Stimmen in ${config.kokoroVoices} (${p.available.length}): ${p.available.join(", ")}`);
  }
  if (p.roles) info.used = { A: p.roles.A ?? null, B: p.roles.B ?? null };
  else info.warnings.push("scripts/kokoro_tts.py ist veraltet (meldet keine benutzten Stimmen) - ob A und B verschieden klingen, ist unklar");
  return { voices: out, info };
}

// --- Stimme verschieben (wenn beide Figuren dieselbe Stimme haben) ---------------

let rubberband: boolean | null = null;
function hasRubberband(): boolean {
  if (rubberband == null) {
    try {
      rubberband = /\brubberband\b/.test(execFileSync(ffmpegPath!, ["-hide_banner", "-filters"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
      rubberband = false;
    }
  }
  return rubberband;
}

/** ffmpeg-Filter fuer eine hoerbar andere Stimme: Tonhoehe + Klangfarbe (Formanten) und Tempo */
export function shiftFilter(dir: "up" | "down", rate: number): string {
  // up: ~+4 Halbtoene, 6 % schneller (wirkt juenger/aufgeregter); down: ~-3 Halbtoene, 3 % langsamer
  const pitch = dir === "up" ? 1.25 : 0.84, tempo = dir === "up" ? 1.06 : 0.97;
  if (hasRubberband()) return `rubberband=pitch=${pitch}:tempo=${tempo}:formant=shifted`;
  // ohne librubberband: Abtastrate umdeuten (Tonhoehe + Formanten), Tempo mit atempo zurechtruecken
  return `asetrate=${Math.round(rate * pitch)},aresample=${rate},atempo=${(tempo / pitch).toFixed(4)}`;
}

/** Sprachdatei in Tonhoehe/Tempo verschieben (16-bit-PCM-WAV, gleiche Abtastrate); bei Fehler unveraendert */
async function differentiate(v: { file: string; seconds: number }, dir: "up" | "down"): Promise<Voice> {
  if (!ffmpegPath) return v;
  const w = readWav(v.file);
  if (!w) return v;
  const tmp = v.file.replace(/\.wav$/i, "-shift.wav");
  try {
    const { done } = spawnFfmpeg(ffmpegPath, ["-y", "-i", v.file, "-af", shiftFilter(dir, w.rate), "-ac", "1", "-c:a", "pcm_s16le", tmp]);
    await done;
    fs.renameSync(tmp, v.file);
    const n = readWav(v.file);
    return n ? { file: v.file, seconds: n.samples.length / n.rate } : v;
  } catch (err) {
    if (err instanceof TaskCancelled) throw err;
    console.warn(`[table] Stimme verschieben fehlgeschlagen (${path.basename(v.file)}): ${err instanceof Error ? err.message : err}`);
    fs.rmSync(tmp, { force: true });
    return v;
  }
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
