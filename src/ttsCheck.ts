import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { config } from "./config";

const run = promisify(execFile);

/**
 * Welche Sprachausgabe laeuft wirklich? (npm run tts-check, GET /api/settings/tts)
 *  - Engine und Pfade aus der .env
 *  - Kokoro: Stimmen in der voices-Datei (get_voices) und welche Stimmen die zwei Figuren
 *    des Tisch-Reels tatsaechlich bekommen (fehlende werden ersetzt, siehe scripts/kokoro_tts.py)
 *  - ob A und B per ffmpeg unterschieden werden muessen (nur eine Stimme / Fallback)
 * Mit synth=true (CLI: --synth) wird zusaetzlich ein kurzer Satz je Figur vertont.
 */
export interface TtsCheck {
  engine: string;
  kokoro?: {
    python: string;
    model: string;
    voicesFile: string;
    files: { python: boolean; model: boolean; voices: boolean };
    ok: boolean;
    available: string[];
    narrator: { requested: string; used: string | null };
    table: { requested: { A: string; B: string }; used: { A: string | null; B: string | null } };
    error?: string;
  };
  piper: { bin: string; model: string; configured: boolean };
  /** was das Tisch-Reel tun wird */
  tableVoices: string;
  warnings: string[];
  synth?: { A: string | null; B: string | null; error?: string };
}

const exists = (p: string) => {
  try {
    return Boolean(p) && fs.existsSync(p);
  } catch {
    return false;
  }
};

export async function ttsCheck(opts: { synth?: boolean } = {}): Promise<TtsCheck> {
  const warnings: string[] = [];
  const piper = { bin: config.piperBin ?? "", model: config.piperModel ?? "", configured: Boolean(config.piperBin && config.piperModel) };
  const res: TtsCheck = { engine: config.ttsEngine, piper, tableVoices: "", warnings };
  if (config.ttsEngine !== "kokoro") {
    res.tableVoices = `Engine ${config.ttsEngine} hat nur eine Stimme: Figur A wird per ffmpeg heller/schneller gemacht`;
    warnings.push("TTS_ENGINE ist nicht kokoro -> keine zwei echten Stimmen im Tisch-Reel");
    return res;
  }
  const files = { python: exists(config.kokoroPython), model: exists(config.kokoroModel), voices: exists(config.kokoroVoices) };
  const k: NonNullable<TtsCheck["kokoro"]> = {
    python: config.kokoroPython,
    model: config.kokoroModel,
    voicesFile: config.kokoroVoices,
    files,
    ok: false,
    available: [],
    narrator: { requested: config.kokoroVoice, used: null },
    table: { requested: { A: config.tableVoiceA, B: config.tableVoiceB }, used: { A: null, B: null } },
  };
  res.kokoro = k;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tts-check-"));
  try {
    const texts = opts.synth ? ["Wait, what does this card do?", "It untaps everything you control."] : [];
    const job = path.join(dir, "job.json");
    fs.writeFileSync(
      job,
      JSON.stringify({
        listVoices: !opts.synth,
        texts,
        outDir: dir,
        prefix: "check-",
        model: config.kokoroModel,
        voices: config.kokoroVoices,
        voice: config.kokoroVoice,
        roles: { A: config.tableVoiceA, B: config.tableVoiceB },
        roleList: opts.synth ? ["A", "B"] : [],
        speed: config.kokoroSpeed,
      })
    );
    const script = path.join(__dirname, "..", "scripts", "kokoro_tts.py");
    const { stdout } = await run(config.kokoroPython, [script, job], { timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024 });
    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith("VOICES ")) k.available = line.slice(7).split(",").filter(Boolean);
      else if (line.startsWith("ROLES ")) {
        const r = JSON.parse(line.slice(6));
        k.table.used = { A: r.A ?? null, B: r.B ?? null };
        k.narrator.used = r.narrator ?? null;
      } else if (line.startsWith("WARN ")) warnings.push(line.slice(5));
    }
    k.ok = k.available.length > 0;
    if (!k.ok) warnings.push("kokoro_tts.py meldet keine Stimmen - Skript veraltet? (git pull auf dem Server)");
    if (opts.synth) {
      const f = (i: number) => (exists(path.join(dir, `check-${i}.wav`)) ? path.join(dir, `check-${i}.wav`) : null);
      res.synth = { A: f(0), B: f(1) };
    }
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    k.error = String(e.stderr || e.message || err).slice(-1500);
    warnings.push("Kokoro laeuft nicht -> Reels nutzen Piper (eine Stimme)");
  } finally {
    if (!opts.synth) fs.rmSync(dir, { recursive: true, force: true });
  }
  const { A, B } = k.table.used;
  res.tableVoices =
    k.ok && A && B && A !== B
      ? `zwei Kokoro-Stimmen: A=${A}, B=${B}`
      : k.ok && A
      ? `nur eine Kokoro-Stimme (${A}): eine Figur wird per ffmpeg verschoben`
      : "Kokoro nicht nutzbar: Fallback mit einer Stimme, Figur A wird per ffmpeg verschoben";
  if (k.available.length === 1) warnings.push("Die voices-Datei enthaelt nur EINE Stimme. Volle Datei: voices-v1.0.bin (~28 MB, siehe SERVER_TODO.md)");
  return res;
}

if (require.main === module) {
  const synth = process.argv.includes("--synth");
  ttsCheck({ synth })
    .then((r) => {
      console.log(`TTS-Engine:      ${r.engine}`);
      if (r.kokoro) {
        const k = r.kokoro;
        console.log(`Kokoro Python:   ${k.python} ${k.files.python ? "ok" : "FEHLT"}`);
        console.log(`Kokoro Modell:   ${k.model} ${k.files.model ? "ok" : "FEHLT"}`);
        console.log(`Kokoro Stimmen:  ${k.voicesFile} ${k.files.voices ? "ok" : "FEHLT"}`);
        console.log(`  enthalten (${k.available.length}): ${k.available.join(", ") || "-"}`);
        console.log(`  Erzaehler (Detail-Reels): ${k.narrator.requested} -> ${k.narrator.used ?? "?"}`);
        console.log(`  Tisch-Reel A: ${k.table.requested.A} -> ${k.table.used.A ?? "?"}`);
        console.log(`  Tisch-Reel B: ${k.table.requested.B} -> ${k.table.used.B ?? "?"}`);
        if (k.error) console.log(`  FEHLER: ${k.error}`);
      }
      console.log(`Piper:           ${r.piper.configured ? `${r.piper.bin} / ${r.piper.model}` : "nicht konfiguriert"}`);
      console.log(`Tisch-Reel:      ${r.tableVoices}`);
      if (r.synth) console.log(`Probeaufnahmen:  A=${r.synth.A ?? "-"}  B=${r.synth.B ?? "-"}`);
      r.warnings.forEach((w) => console.log(`WARNUNG: ${w}`));
      process.exit(0);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
