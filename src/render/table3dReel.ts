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
import { deckTableId } from "./tableReel";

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
  for (const k of s.cards) infos.push(await cardInfo({ image: k.image, oracle: k.oracle, name: k.name }, k.abilities));
  const voices = await synthesizeDialogue(
    s.lines.map((l) => ({ text: l.say, who: l.who })),
    dir,
    "table-voice-",
    (st, p) => onProgress(`Tisch-Reel 3D: ${st}`, p),
    // beide 3D-Figuren wirken weiblich: zwei verschiedene Frauenstimmen (2D-Tisch behaelt TABLE_VOICE_A/B)
    { roles: { A: config.table3dVoiceA, B: config.table3dVoiceB }, gender: "f" }
  );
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

/** Browser mit Software-WebGL starten und die Seite laden (auch fuer Vorschau-Bilder) */
export async function openTable3dPage(html: string, infos: CardInfo[]): Promise<{ browser: Browser; page: Page; close: () => Promise<void> }> {
  const server = await startTable3dServer(html, infos.map((x) => x.src));
  let browser: Browser | null = null;
  try {
    browser = await puppeteer.launch({ headless: true, protocolTimeout: 600_000, args: ["--no-sandbox", "--disable-setuid-sandbox", ...glArgs()] });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e instanceof Error ? e.message : String(e)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
      if (process.env.TABLE3D_DEBUG) console.log("[table3d page]", m.text());
    });
    await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    // Kantenglaettung: msaa (Standard), fxaa oder none (TABLE3D_AA, zum Messen)
    await page.goto(server.url + (process.env.TABLE3D_AA ? `?aa=${encodeURIComponent(process.env.TABLE3D_AA)}` : ""), { waitUntil: "load", timeout: 90_000 });
    try {
      await page.waitForFunction("typeof window.assetsReady === 'function'", { timeout: 60_000 });
    } catch {
      throw new Error(`3D-Szene startet nicht: ${errors.join(" | ") || "Zeitueberschreitung"}`);
    }
    await page.evaluate("window.assetsReady()");
    const b = browser;
    return {
      browser: b,
      page,
      close: async () => {
        await b.close().catch(() => undefined);
        await server.close();
      },
    };
  } catch (e) {
    if (browser) await browser.close().catch(() => undefined);
    await server.close();
    throw e;
  }
}

/** Ein Bild (JPEG 1080x1920) zur Zeit t */
export async function captureTable3d(page: Page, t: number): Promise<Buffer> {
  await page.evaluate(`window.renderAt(${t.toFixed(4)})`);
  return Buffer.from(await page.screenshot({ type: "jpeg", quality: 90, optimizeForSpeed: true }));
}

/** Anzahl paralleler Render-Browser: TABLE3D_WORKERS, sonst etwa ein Browser je 4 Kerne (1-3) */
export function renderWorkers(): number {
  const env = parseInt(process.env.TABLE3D_WORKERS ?? "", 10);
  if (env > 0) return Math.min(8, env);
  return Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4)));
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
  const sfxFile = path.join(dir, "sfx.wav");
  const musicFile = path.join(dir, "music.wav");
  buildSoundtrack(o.cues, total, o.resolveAt, sfxFile, musicFile);
  const spoken = voices.flatMap((v, i) => (v ? [{ file: v.file, at: o.starts[i] + 0.1 }] : []));
  const args = ["-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", ...audioArgs(sfxFile, musicFile, spoken, total)];
  args.push("-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-b:a", "160k", "-shortest", "-movflags", "+faststart", video);
  const { proc: ff, done } = spawnFfmpeg(ffmpegPath, args);
  const cover = reelCoverPath(video);
  const closers: (() => Promise<void>)[] = [];
  const t0 = Date.now();
  // Mehrere Browser rendern verschraenkt (Bild f in Browser f % n); ffmpeg bekommt die Bilder
  // in der richtigen Reihenfolge. Software-GL nutzt je Browser nur einen Teil der Kerne.
  const nWorkers = renderWorkers();
  let failed: unknown = null;
  try {
    onProgress("Tisch-Reel 3D: Szene laden", 0.1);
    const pages = await Promise.all(Array.from({ length: nWorkers }, () => openTable3dPage(o.html, o.infos)));
    pages.forEach((p) => closers.push(p.close));
    const coverFrame = Math.min(frames - 1, Math.round(o.coverAt * FPS));
    const slots: (Buffer | undefined)[] = new Array(frames);
    const waiters = new Map<number, () => void>();
    let written = 0;
    let wake: (() => void) | null = null;
    const ahead = nWorkers * 3; // hoechstens so viele fertige Bilder im Speicher
    const worker = async (k: number) => {
      for (let f = k; f < frames && !failed; f += nWorkers) {
        while (f - written > ahead && !failed) await new Promise<void>((r) => waiters.set(f, r));
        const buf = await captureTable3d(pages[k].page, f / FPS);
        slots[f] = buf;
        if (wake) wake();
      }
    };
    const runs = pages.map((_, k) =>
      worker(k).catch((e) => {
        failed = failed ?? e;
        if (wake) wake();
      })
    );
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
      await writeFrame(ff, done, buf);
      slots[written] = undefined;
      written++;
      for (const [f, r] of [...waiters]) if (f - written <= ahead) { waiters.delete(f); r(); }
    }
    await Promise.all(runs);
    if (failed) throw failed;
  } catch (e) {
    failed = failed ?? e;
    ff.kill("SIGKILL");
    throw e;
  } finally {
    ff.stdin!.end();
    await Promise.all(closers.map((c) => c()));
  }
  const msPerFrame = (Date.now() - t0) / Math.max(1, frames);
  onProgress("Tisch-Reel 3D: Video wird kodiert", 0.96);
  await done;
  voices.forEach((v) => v && fs.rmSync(v.file, { force: true }));
  [sfxFile, musicFile].forEach((f) => fs.rmSync(f, { force: true }));
  return { video, cover: fs.existsSync(cover) ? cover : null, msPerFrame };
}

async function buildTable3d(s: TableScript, dir: string, video: string, onProgress: (step: string, p?: number) => void) {
  const t0 = Date.now();
  const p = await prepareTable3d(s, dir, onProgress);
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

export async function buildTable3dComboReel(c: Combo, onProgress: (step: string, p?: number) => void = () => undefined): Promise<{ video: string; cover: string | null }> {
  const dir = path.join(config.outDir, "combos", c.id.replace(/[^\w-]/g, "_"));
  // Siegkarte (finisher.ts): eigener "+ WIN CON"-Beat, nur wenn die Combo nicht selbst gewinnt und die Karte geladen werden kann
  let win: ComboWin | undefined;
  try {
    win = await loadComboWin(c);
  } catch (e) {
    console.warn(`[table3d] Siegkarte fuer ${c.id} nicht ladbar: ${(e as Error).message}`);
  }
  const r = await buildTable3d(comboDialogue(c, win), dir, path.join(dir, "reel-table3d.mp4"), onProgress);
  console.log(`[table3d] combo ${c.id}: ${r.seconds.toFixed(1)} s Video, ${r.renderSec.toFixed(0)} s Rendern (${r.msPerFrame.toFixed(0)} ms/Bild), Mund: ${r.lipSync}`);
  return { video: r.video, cover: r.cover };
}

export async function buildTable3dDeckReel(deck: Deck, jobDir: string, onProgress: (step: string, p?: number) => void = () => undefined): Promise<string> {
  const r = await buildTable3d(deckDialogue(deck), jobDir, path.join(jobDir, "reel.mp4"), onProgress);
  console.log(`[table3d] deck ${deckTableId(deck)}: ${r.seconds.toFixed(1)} s Video, ${r.renderSec.toFixed(0)} s Rendern (${r.msPerFrame.toFixed(0)} ms/Bild), Mund: ${r.lipSync}`);
  return r.video;
}
