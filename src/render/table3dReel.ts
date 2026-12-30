import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import ffmpegPath from "ffmpeg-static";
import puppeteer, { Browser, Page } from "puppeteer";
import { config } from "../config";
import { Combo } from "../combos/spellbook";
import { Deck } from "../types";
import { getSettings } from "../settings/appSettings";
import { cardInfo, CardInfo } from "./detailKit";
import { buildSoundtrack, Cue } from "./sound";
import { audioArgs } from "./reelStyle";
import { reelCoverPath } from "./reel";
import { spawnFfmpeg, writeFrame } from "./procs";
import { comboDialogue, deckDialogue, TableScript } from "./table/dialogue";
import { ComboWin, loadComboWin } from "../combos/finisher";
import { mouthCuesFor, synthesizeDialogue, Voice } from "./table/voices";
import { planShots } from "./table3d/camera";
import { RENDER_H, RENDER_W, table3dPageHtml } from "./table3d/page3d";
import { startTable3dServer } from "./table3d/server3d";
import { minLineDur, PLAY_AT, POP3, STOP3, TimedLine3 } from "./table3d/timing";
import { buildTableComboReel, buildTableDeckReel, deckTableId } from "./tableReel";
import { currentTaskSignal, TaskCancelled, throwIfTaskCancelled } from "../tasks/tasks";

/**
 * Tisch-Reel in 3D (Stil "table3d"): dieselben zwei Rollen, derselbe Dialog und dieselben
 * Stimmen wie das 2D-Tisch-Reel (table/dialogue.ts, table/voices.ts), aber als echte
 * 3D-Szene: zwei eigene Chibi-Figuren mit Toon-Shading und Kontur (prozedural in three.js
 * gebaut, keine fremden Modelle), 3D-Karten mit Scryfall-Bild, Kamera-Plan je Satz.
 *
 * Rendern: headless Chrome mit Software-GL (SwiftShader), WebGL in 720x1280, HTML-Ebenen
 * (Ueberschriften, Sprechblase) in 1080x1920 darueber, Bildschirmfoto je Bild -> ffmpeg.
 */

const FPS = 30;

/** Chrome-Schalter fuer WebGL ohne GPU (TABLE3D_GL_ARGS ueberschreibt, Leerzeichen-getrennt) */
export function glArgs(): string[] {
  const env = process.env.TABLE3D_GL_ARGS;
  if (env != null && env.trim()) return env.trim().split(/\s+/);
  return ["--disable-gpu", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
}

/** Stil fuer Reels, die per tableReelShare ins Tisch-Format fallen: 2D oder 3D (Einstellung tableReelVariant) */
export function autoTableStyle(): "table" | "table3d" {
  return getSettings().tableReelVariant === "2d" ? "table" : "table3d";
}

function timeLines(s: TableScript, voices: Voice[]): { lines: TimedLine3[]; total: number } {
  let t = 0;
  const lines = s.lines.map((l, i) => {
    const v = voices[i];
    const voice = v ? v.seconds : l.say.length / 15 + 0.1;
    const last = i === s.lines.length - 1;
    const dur = Math.max(minLineDur(l), voice + (last ? 1.2 : 0.26));
    const tl: TimedLine3 = { ...l, start: t, dur, voice };
    t += dur;
    return tl;
  });
  return { lines, total: t };
}

function soundCues(lines: TimedLine3[], plays: { card: number; at: number }[]): { cues: Cue[]; resolveAt: number } {
  const cues: Cue[] = [{ at: 0.02, kind: "sparkle", gain: 0.6 }];
  let resolveAt = lines[lines.length - 1].start;
  for (const p of plays) cues.push({ at: p.at, kind: "thud", gain: 0.7 });
  lines.forEach((l, i) => {
    if (l.stop && l.pop != null) {
      cues.push({ at: l.start + 0.05, kind: "whoosh", gain: 0.7 });
      cues.push({ at: l.start + STOP3.LOCK, kind: "thud", gain: 0.85 });
      l.stop.rows.forEach((_, k) => cues.push({ at: l.start + STOP3.ROW + k * STOP3.ROW_GAP, kind: "pop", gain: 0.55 }));
    } else if (l.pop != null) {
      cues.push({ at: l.start + POP3.LIFT_AT, kind: "whoosh", gain: 0.6 });
      cues.push({ at: l.start + POP3.TEXT_AT, kind: "whoosh", gain: 0.35 });
      cues.push({ at: l.start + POP3.HL_AT + 0.05, kind: "pop", gain: 0.6 });
    } else if (i > 0 && lines[i - 1].pop != null) cues.push({ at: l.start - 0.05, kind: "whoosh", gain: 0.35 });
    if (l.glow?.length && l.pop == null) cues.push({ at: l.start + 0.15, kind: "tick", gain: 0.5 });
    if (l.headline?.kind === "result") {
      const hit = l.start + 0.35;
      cues.push({ at: Math.max(0, hit - 1.2), kind: "riser", dur: 1.2 }, { at: hit, kind: "impact" }, { at: hit + 0.05, kind: "sparkle" });
      resolveAt = hit;
    }
    if (l.headline?.kind === "cta") cues.push({ at: l.start + 0.2, kind: "chime", gain: 0.7 });
  });
  return { cues, resolveAt };
}

/** Karten, Stimmen, Mundformen, Zeitachse, Kamera-Plan, Ton-Cues und Seite */
export async function prepareTable3d(s: TableScript, dir: string, onProgress: (step: string, p?: number) => void = () => undefined) {
  fs.mkdirSync(dir, { recursive: true });
  onProgress("Tisch-Reel 3D: Kartenbilder laden", 0.02);
  const infos: CardInfo[] = [];
  for (const k of s.cards) {
    throwIfTaskCancelled();
    // Scryfall-/OCR-Fehler duerfen das Reel nicht kippen: Platzhalterkarte (Name auf Karton, cards.js), kein Textmarker
    try {
      let info = await cardInfo({ image: k.image, oracle: k.oracle, name: k.name }, k.abilities);
      // Bild kam nicht (Scryfall kurz nicht erreichbar / 429, viele Render gleichzeitig): zweimal nachfassen
      for (const ms of [1500, 4000]) {
        if (info.src || !k.image) break;
        console.warn(`[table3d] Kartenbild ${k.name} nicht geladen, neuer Versuch in ${ms / 1000} s`);
        await new Promise((r) => setTimeout(r, ms));
        throwIfTaskCancelled();
        info = await cardInfo({ image: k.image, oracle: k.oracle, name: k.name }, k.abilities);
      }
      infos.push(info);
    } catch (e) {
      if (e instanceof TaskCancelled) throw e;
      console.warn(`[table3d] Kartenbild/OCR fuer ${k.name} fehlgeschlagen, Platzhalter: ${(e as Error).message}`);
      infos.push({ src: "", marks: k.abilities.map(() => []), box: { y0: 0.615, y1: 0.915 } });
    }
  }
  const noImg = s.cards.filter((_, i) => !infos[i].src).map((k) => k.name);
  if (noImg.length) console.warn(`[table3d] ohne Kartenbild (Platzhalter): ${noImg.join(", ")}`);
  const voices = await synthesizeDialogue(
    s.lines.map((l) => ({ text: l.say, who: l.who })),
    dir,
    "table-voice-",
    (st, p) => onProgress(`Tisch-Reel 3D: ${st}`, p),
    // beide 3D-Figuren wirken weiblich: zwei verschiedene Frauenstimmen (2D-Tisch behaelt TABLE_VOICE_A/B)
    { roles: { A: config.table3dVoiceA, B: config.table3dVoiceB }, gender: "f" }
  );
  throwIfTaskCancelled();
  onProgress("Tisch-Reel 3D: Mundbewegungen", 0.09);
  const { cues: mouths, engine } = await mouthCuesFor(voices, s.lines.map((l) => l.say));
  const { lines, total } = timeLines(s, voices);
  const plays: { card: number; at: number }[] = [];
  lines.forEach((l) => (l.play ?? []).forEach((card, k) => plays.push({ card, at: +(l.start + PLAY_AT(k)).toFixed(3) })));
  const { cues, resolveAt } = soundCues(lines, plays);
  const shots = planShots(lines, total);
  const html = table3dPageHtml({ script: s, lines, total, mouths, infos, plays, shots });
  return { lines, total, voices, cues, resolveAt, html, infos, shots, mouths, plays, lipSync: engine };
}

// --- Render-Browser: starten, beenden, beim Abbrechen sofort weg ------------------------------

/** Laufende Render-Browser dieses Prozesses (zum Pruefen in scripts/ und fuer killTable3dBrowsers) */
const liveBrowsers = new Set<Browser>();

/** Prozessbaum hart beenden (Windows: taskkill /T, sonst die Prozessgruppe, die Puppeteer mit detached anlegt) */
function killTree(pid: number | undefined): Promise<void> {
  if (!pid) return Promise.resolve();
  if (process.platform === "win32") return new Promise((r) => execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => r()));
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* schon weg */
    }
  }
  return Promise.resolve();
}

/**
 * Browser beenden: erst normal (browser.close, Puppeteer raeumt dabei selbst den Prozessbaum ab),
 * nach graceMs hart. Haengt das CDP-Protokoll (protocolTimeout ist 10 min), bleibt so kein chrome.exe uebrig.
 */
async function killBrowser(b: Browser, graceMs = 4000): Promise<void> {
  if (!liveBrowsers.delete(b)) return;
  const proc = b.process();
  const closed = b.close().then(
    () => true,
    () => false
  );
  let timer: NodeJS.Timeout | undefined;
  const ok = await Promise.race([closed, new Promise<boolean>((r) => (timer = setTimeout(() => r(false), graceMs)))]);
  clearTimeout(timer);
  if (!ok || (proc && proc.exitCode === null && proc.signalCode === null)) await killTree(proc?.pid);
}

/** Alle Render-Browser sofort beenden (z. B. beim Herunterfahren); Anzahl */
export async function killTable3dBrowsers(): Promise<number> {
  const all = [...liveBrowsers];
  await Promise.all(all.map((b) => killBrowser(b, 500)));
  return all.length;
}

/** PIDs der laufenden Render-Browser (Hauptprozess), fuer Tests auf verwaiste chrome.exe */
export function table3dBrowserPids(): number[] {
  return [...liveBrowsers].map((b) => b.process()?.pid).filter((p): p is number => !!p);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error(`${what}: Zeitueberschreitung nach ${Math.round(ms / 1000)} s`)), ms)))]).finally(() =>
    clearTimeout(timer)
  );
}

export interface Table3dPage {
  browser: Browser;
  page: Page;
  /** WebGL-Renderer laut Browser (z. B. "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device ...") */
  glInfo: string;
  close: () => Promise<void>;
}

/**
 * Browser mit Software-WebGL starten und die Seite laden (auch fuer Vorschau-Bilder und scripts/).
 * Fehler beim Start (kein WebGL, Skriptfehler) brechen sofort ab statt nach 60 s; mit signal
 * (Standard: Abbrechen-Signal des laufenden Auftrags) wird der Browser beim Abbrechen sofort beendet.
 */
export async function openTable3dPage(html: string, infos: CardInfo[], signal: AbortSignal | undefined = currentTaskSignal()): Promise<Table3dPage> {
  if (signal?.aborted) throw new TaskCancelled();
  const server = await startTable3dServer(html, infos.map((x) => x.src));
  let browser: Browser | null = null;
  const onAbort = () => {
    if (browser) void killBrowser(browser, 1500);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const cleanup = async () => {
    signal?.removeEventListener("abort", onAbort);
    if (browser) await killBrowser(browser);
    await server.close();
  };
  try {
    browser = await puppeteer.launch({ headless: true, protocolTimeout: 600_000, executablePath: chromeExecutable(), args: ["--no-sandbox", "--disable-setuid-sandbox", ...glArgs()] });
    liveBrowsers.add(browser);
    if (signal?.aborted) throw new TaskCancelled();
    const page = await browser.newPage();
    const errors: string[] = [];
    // Uncaught-Fehler beim Laden (z. B. "Error creating WebGL context") = Szene startet nie -> sofort abbrechen
    let fail: (e: Error) => void = () => undefined;
    const failed = new Promise<never>((_, rej) => (fail = rej));
    failed.catch(() => undefined);
    page.on("pageerror", (e) => {
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(msg);
      fail(new Error(`3D-Szene startet nicht: ${msg}`));
    });
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
      if (process.env.TABLE3D_DEBUG) console.log("[table3d page]", m.text());
    });
    await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    // Kantenglaettung: msaa (Standard), fxaa oder none (TABLE3D_AA, zum Messen)
    await Promise.race([page.goto(server.url + (process.env.TABLE3D_AA ? `?aa=${encodeURIComponent(process.env.TABLE3D_AA)}` : ""), { waitUntil: "load", timeout: 90_000 }), failed]);
    try {
      await Promise.race([page.waitForFunction("typeof window.assetsReady === 'function'", { timeout: 60_000 }), failed]);
    } catch (e) {
      if (signal?.aborted) throw new TaskCancelled();
      throw new Error(`3D-Szene startet nicht: ${errors.join(" | ") || (e as Error).message || "Zeitueberschreitung"}`);
    }
    try {
      await Promise.race([withTimeout(page.evaluate("window.assetsReady()"), 180_000, "3D-Szene laden"), failed]);
    } catch (e) {
      if (signal?.aborted) throw new TaskCancelled();
      const msg = (e as Error).message;
      throw new Error(msg.startsWith("3D-Szene") ? msg : `3D-Szene startet nicht: ${[msg, ...errors].join(" | ")}`);
    }
    const glInfo = String(await page.evaluate("window.glInfo || ''").catch(() => ""));
    if (process.env.TABLE3D_DEBUG) console.log(`[table3d] WebGL: ${glInfo}`);
    if (signal?.aborted) throw new TaskCancelled();
    return { browser, page, glInfo, close: cleanup };
  } catch (e) {
    await cleanup();
    if (signal?.aborted) throw new TaskCancelled();
    throw e;
  }
}

/** Ein Bild (JPEG 1080x1920) zur Zeit t */
export async function captureTable3d(page: Page, t: number): Promise<Buffer> {
  await page.evaluate(`window.renderAt(${t.toFixed(4)})`);
  return Buffer.from(await page.screenshot({ type: "jpeg", quality: 90, optimizeForSpeed: true }));
}

/**
 * Anzahl paralleler Render-Browser: TABLE3D_WORKERS, sonst etwa ein Browser je 4 Kerne (1-3),
 * hoechstens so viele, wie in den freien Arbeitsspeicher passen (~650 MB je Browser mit Szene (Working Set), gemessen
 * unter Windows/SwiftShader; scripts/bench-table3d.ts zeigt den Wert fuer die eigene Maschine).
 */
export function renderWorkers(): number {
  const env = parseInt(process.env.TABLE3D_WORKERS ?? "", 10);
  if (env > 0) return Math.min(8, env);
  const cpus = os.cpus().length;
  // Auf kleinen Servern nur ein Browser: Software-GL belegt ohnehin alle Kerne, ein zweiter
  // Browser bringt dort kaum Tempo, kostet aber ~700 MB RAM (Gefahr: Swap/OOM, Server haengt)
  const byCpu = cpus <= 4 ? 1 : Math.floor(cpus / 4);
  // 1 GB fuer Server, Node und ffmpeg frei lassen
  const byRam = Math.floor((os.freemem() / 1024 ** 2 - 1024) / 700);
  return Math.max(1, Math.min(3, byCpu, byRam));
}

/** Zu wenig freier Speicher fuer auch nur einen 3D-Browser -> lieber gleich 2D (Fehler loest den Rueckfall aus) */
function assertEnoughMemory(): void {
  if (process.env.TABLE3D_WORKERS) return;
  const freeMb = os.freemem() / 1024 ** 2;
  if (freeMb < 1100) throw new Error(`zu wenig freier Arbeitsspeicher fuer 3D (${Math.round(freeMb)} MB frei, mind. 1100 MB)`);
}

/**
 * Linux: Chrome mit niedrigster CPU-Prioritaet (nice 19) starten. Software-GL nutzt alle Kerne;
 * ohne das reagieren Webserver und SSH waehrend eines Renders kaum noch. Kindprozesse
 * (GPU-/Renderer-Prozesse) erben die Prioritaet. TABLE3D_NICE=0 schaltet das ab.
 */
let niceWrapper: string | null | undefined;
function chromeExecutable(): string | undefined {
  if (process.platform !== "linux" || process.env.TABLE3D_NICE === "0") return undefined;
  if (niceWrapper !== undefined) return niceWrapper ?? undefined;
  try {
    const real = puppeteer.executablePath();
    const file = path.join(os.tmpdir(), "mtg-chrome-nice.sh");
    fs.writeFileSync(file, `#!/bin/sh\nexec nice -n 19 ${JSON.stringify(real)} "$@"\n`, { mode: 0o755 });
    niceWrapper = file;
  } catch (e) {
    console.warn(`[table3d] nice-Wrapper fuer Chrome nicht moeglich: ${e instanceof Error ? e.message : e}`);
    niceWrapper = null;
  }
  return niceWrapper ?? undefined;
}

export async function renderTable3dVideo(o: {
  dir: string;
  video: string;
  html: string;
  infos: CardInfo[];
  total: number;
  voices: Voice[];
  starts: number[];
  cues: Cue[];
  resolveAt: number;
  coverAt: number;
  onProgress: (step: string, p?: number) => void;
}): Promise<{ video: string; cover: string | null; msPerFrame: number }> {
  if (!ffmpegPath) throw new Error("ffmpeg-static binary not available on this platform");
  const { dir, video, total, voices, onProgress } = o;
  const frames = Math.round(total * FPS);
  const signal = currentTaskSignal();
  const cover = reelCoverPath(video);
  const t0 = Date.now();
  // Mehrere Browser rendern verschraenkt (Bild f in Browser f % n); ffmpeg bekommt die Bilder
  // in der richtigen Reihenfolge. Software-GL nutzt je Browser nur einen Teil der Kerne.
  assertEnoughMemory();
  const nWorkers = renderWorkers();
  console.log(`[table3d] ${nWorkers} Browser, ${Math.round(os.freemem() / 1024 ** 2)} MB frei, ${os.cpus().length} Kerne`);
  let failed: unknown = null;
  let wake: (() => void) | null = null;
  const waiters = new Map<number, () => void>();
  const fail = (e: unknown) => {
    failed = failed ?? e;
    // alle Wartenden wecken, damit nichts haengen bleibt
    if (wake) wake();
    for (const r of waiters.values()) r();
    waiters.clear();
  };
  // Abbrechen: sofort aufhoeren (die Browser beendet openTable3dPage, ffmpeg beendet spawnFfmpeg)
  const onAbort = () => fail(new TaskCancelled());
  signal?.addEventListener("abort", onAbort, { once: true });
  const pages: Table3dPage[] = [];
  let ff: ReturnType<typeof spawnFfmpeg> | null = null;
  try {
    onProgress("Tisch-Reel 3D: Szene laden", 0.1);
    // allSettled: startet ein Browser nicht, werden die anderen trotzdem wieder geschlossen
    const opened = await Promise.allSettled(Array.from({ length: nWorkers }, () => openTable3dPage(o.html, o.infos, signal)));
    for (const r of opened) if (r.status === "fulfilled") pages.push(r.value);
    const bad = opened.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (bad) throw bad.reason;
    if (failed) throw failed;
    // ffmpeg erst, wenn die Szene laeuft (sonst bleibt beim 2D-Rueckfall nichts haengen)
    const sfxFile = path.join(dir, "sfx.wav");
    const musicFile = path.join(dir, "music.wav");
    buildSoundtrack(o.cues, total, o.resolveAt, sfxFile, musicFile);
    const spoken = voices.flatMap((v, i) => (v ? [{ file: v.file, at: o.starts[i] + 0.1 }] : []));
    const args = ["-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", ...audioArgs(sfxFile, musicFile, spoken, total)];
    args.push("-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", video);
    ff = spawnFfmpeg(ffmpegPath, args);
    const { proc, done } = ff;
    const coverFrame = Math.min(frames - 1, Math.round(o.coverAt * FPS));
    const slots: (Buffer | undefined)[] = new Array(frames);
    let written = 0;
    const ahead = nWorkers * 3; // hoechstens so viele fertige Bilder im Speicher
    const worker = async (k: number) => {
      for (let f = k; f < frames && !failed; f += nWorkers) {
        while (f - written > ahead && !failed) await new Promise<void>((r) => waiters.set(f, r));
        if (failed) return;
        const buf = await captureTable3d(pages[k].page, f / FPS);
        slots[f] = buf;
        if (wake) wake();
      }
    };
    const runs = pages.map((_, k) => worker(k).catch(fail));
    while (written < frames) {
      if (failed) throw failed;
      const buf = slots[written];
      if (!buf) {
        await new Promise<void>((r) => (wake = r));
        wake = null;
        continue;
      }
      if (written % 15 === 0) onProgress(`Tisch-Reel 3D: Bild ${written + 1} von ${frames}`, 0.1 + 0.85 * (written / frames));
      if (written === coverFrame) fs.writeFileSync(cover, buf);
      await writeFrame(proc, done, buf);
      slots[written] = undefined;
      written++;
      for (const [f, r] of [...waiters])
        if (f - written <= ahead) {
          waiters.delete(f);
          r();
        }
    }
    await Promise.all(runs);
    if (failed) throw failed;
    proc.stdin!.end();
    await Promise.all(pages.splice(0).map((p) => p.close()));
    const msPerFrame = (Date.now() - t0) / Math.max(1, frames);
    onProgress("Tisch-Reel 3D: Video wird kodiert", 0.96);
    await done;
    voices.forEach((v) => v && fs.rmSync(v.file, { force: true }));
    [sfxFile, musicFile].forEach((f) => fs.rmSync(f, { force: true }));
    return { video, cover: fs.existsSync(cover) ? cover : null, msPerFrame };
  } catch (e) {
    fail(e);
    if (ff) {
      ff.proc.kill("SIGKILL");
      ff.proc.stdin?.end();
    }
    if (signal?.aborted) throw new TaskCancelled();
    throw e;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await Promise.all(pages.map((p) => p.close()));
  }
}

async function buildTable3d(s: TableScript, dir: string, video: string, onProgress: (step: string, p?: number) => void) {
  const t0 = Date.now();
  const p = await prepareTable3d(s, dir, onProgress);
  if (p.total > 45) console.warn(`[table3d] Reel ist ${p.total.toFixed(1)} s lang (Ziel <= 45 s)`);
  const firstPop = p.lines.find((l) => l.pop != null);
  const out = await renderTable3dVideo({
    dir,
    video,
    html: p.html,
    infos: p.infos,
    total: p.total,
    voices: p.voices,
    starts: p.lines.map((l) => l.start),
    cues: p.cues,
    resolveAt: p.resolveAt,
    coverAt: Math.min(firstPop ? firstPop.start - 0.15 : 1.6, 1.6),
    onProgress,
  });
  return { ...out, seconds: p.total, lipSync: p.lipSync, renderSec: (Date.now() - t0) / 1000 };
}

/**
 * Sicherheitsnetz: scheitert das 3D-Rendern (kein WebGL auf dem Server, Browser stuerzt ab ...),
 * entsteht stattdessen das 2D-Tisch-Reel, damit der Queue-Eintrag trotzdem ein Reel bekommt.
 * Abbrechen bleibt Abbrechen. TABLE3D_FALLBACK=0 schaltet den Rueckfall ab (zum Testen).
 */
function fallbackAllowed(e: unknown): boolean {
  if (e instanceof TaskCancelled || currentTaskSignal()?.aborted) return false;
  return !/^(0|off|false|no)$/i.test(process.env.TABLE3D_FALLBACK ?? "");
}

function logFallback(what: string, e: unknown): void {
  const msg = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 300);
  console.error(`[table3d] 3D-Render fuer ${what} fehlgeschlagen -> Rueckfall auf 2D-Tisch-Reel. Grund: ${msg}`);
}

export async function buildTable3dComboReel(c: Combo, onProgress: (step: string, p?: number) => void = () => undefined): Promise<{ video: string; cover: string | null }> {
  const dir = path.join(config.outDir, "combos", c.id.replace(/[^\w-]/g, "_"));
  // Siegkarte (finisher.ts): eigener "+ WIN CON"-Beat, nur wenn die Combo nicht selbst gewinnt und die Karte geladen werden kann
  let win: ComboWin | undefined;
  try {
    win = await loadComboWin(c);
  } catch (e) {
    console.warn(`[table3d] Siegkarte fuer ${c.id} nicht ladbar: ${(e as Error).message}`);
  }
  try {
    const r = await buildTable3d(comboDialogue(c, win), dir, path.join(dir, "reel-table3d.mp4"), onProgress);
    console.log(`[table3d] combo ${c.id}: ${r.seconds.toFixed(1)} s Video, ${r.renderSec.toFixed(0)} s Rendern (${r.msPerFrame.toFixed(0)} ms/Bild), Mund: ${r.lipSync}`);
    return { video: r.video, cover: r.cover };
  } catch (e) {
    if (!fallbackAllowed(e)) throw e;
    logFallback(`Combo ${c.id}`, e);
    return buildTableComboReel(c, (st, p) => onProgress(`2D-Rueckfall: ${st}`, p));
  }
}

export async function buildTable3dDeckReel(deck: Deck, jobDir: string, onProgress: (step: string, p?: number) => void = () => undefined): Promise<string> {
  try {
    const r = await buildTable3d(deckDialogue(deck), jobDir, path.join(jobDir, "reel.mp4"), onProgress);
    console.log(`[table3d] deck ${deckTableId(deck)}: ${r.seconds.toFixed(1)} s Video, ${r.renderSec.toFixed(0)} s Rendern (${r.msPerFrame.toFixed(0)} ms/Bild), Mund: ${r.lipSync}`);
    return r.video;
  } catch (e) {
    if (!fallbackAllowed(e)) throw e;
    logFallback(`Deck ${deckTableId(deck)}`, e);
    return buildTableDeckReel(deck, jobDir, (st, p) => onProgress(`2D-Rueckfall: ${st}`, p));
  }
}
