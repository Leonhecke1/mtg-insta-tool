import * as fs from "fs";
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
  return ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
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
  for (const k of s.cards) infos.push(await cardInfo({ image: k.image, oracle: k.oracle }, k.abilities));
  const voices = await synthesizeDialogue(
    s.lines.map((l) => ({ text: l.say, who: l.who })),
    dir,
    "table-voice-",
    (st, p) => onProgress(`Tisch-Reel 3D: ${st}`, p)
  );
  onProgress("Tisch-Reel 3D: Mundbewegungen", 0.09);
  const { cues: mouths, engine } = await mouthCuesFor(voices, s.lines.map((l) => l.say));
  const { lines, total } = timeLines(s, voices);
  const plays: { card: number; at: number }[] = [];
  lines.forEach((l) => (l.play ?? []).forEach((card, k) => plays.push({ card, at: +(l.start + PLAY_AT(k)).toFixed(3) })));
  const { cues, resolveAt } = soundCues(lines, plays);
  const shots = planShots(lines, total);
  const html = table3dPageHtml({ script: s, lines, total, mouths, infos, plays, shots });
  return { lines, total, voices, cues, resolveAt, html, infos, shots, lipSync: engine };
}

/** Browser mit Software-WebGL starten und die Seite laden (auch fuer Vorschau-Bilder) */
export async function openTable3dPage(html: string, infos: CardInfo[]): Promise<{ browser: Browser; page: Page; close: () => Promise<void> }> {
  const server = await startTable3dServer(html, infos.map((x) => x.src));
  let browser: Browser | null = null;
  try {
    browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox", ...glArgs()] });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e instanceof Error ? e.message : String(e)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
    await page.goto(server.url, { waitUntil: "load", timeout: 90_000 });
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
  let close: (() => Promise<void>) | null = null;
  const t0 = Date.now();
  try {
    onProgress("Tisch-Reel 3D: Szene laden", 0.1);
    const opened = await openTable3dPage(o.html, o.infos);
    close = opened.close;
    const coverFrame = Math.min(frames - 1, Math.round(o.coverAt * FPS));
    for (let f = 0; f < frames; f++) {
      if (f % 15 === 0) onProgress(`Tisch-Reel 3D: Bild ${f + 1} von ${frames}`, 0.1 + 0.85 * (f / frames));
      const buf = await captureTable3d(opened.page, f / FPS);
      if (f === coverFrame) fs.writeFileSync(cover, buf);
      await writeFrame(ff, done, buf);
    }
  } catch (e) {
    ff.kill("SIGKILL");
    throw e;
  } finally {
    ff.stdin!.end();
    if (close) await close();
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
  const r = await buildTable3d(comboDialogue(c), dir, path.join(dir, "reel-table3d.mp4"), onProgress);
  console.log(`[table3d] combo ${c.id}: ${r.seconds.toFixed(1)} s Video, ${r.renderSec.toFixed(0)} s Rendern (${r.msPerFrame.toFixed(0)} ms/Bild), Mund: ${r.lipSync}`);
  return { video: r.video, cover: r.cover };
}

export async function buildTable3dDeckReel(deck: Deck, jobDir: string, onProgress: (step: string, p?: number) => void = () => undefined): Promise<string> {
  const r = await buildTable3d(deckDialogue(deck), jobDir, path.join(jobDir, "reel.mp4"), onProgress);
  console.log(`[table3d] deck ${deckTableId(deck)}: ${r.seconds.toFixed(1)} s Video, ${r.renderSec.toFixed(0)} s Rendern (${r.msPerFrame.toFixed(0)} ms/Bild), Mund: ${r.lipSync}`);
  return r.video;
}
