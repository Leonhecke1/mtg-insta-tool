import * as fs from "fs";
import * as path from "path";
import { config } from "../config";
import { Combo } from "../combos/spellbook";
import { loadComboWin } from "../combos/finisher";
import { Deck } from "../types";
import { getSettings } from "../settings/appSettings";
import { cardInfo, CardInfo } from "./detailKit";
import { renderComboVideo } from "./comboReel";
import { Cue } from "./sound";
import { comboDialogue, deckDialogue, TableScript } from "./table/dialogue";
import { mouthCuesFor, synthesizeDialogue, Voice } from "./table/voices";
import { PLAY_AT, POP, STOP, tablePageHtml, TimedLine } from "./table/page";

/**
 * Tisch-Reel: zwei gezeichnete Figuren am Spieltisch erklaeren eine Combo oder ein Deck.
 * A fragt/staunt, B erklaert und spielt die Karten aus; die besprochene Karte klappt gross
 * auf (Kamerafahrt + Textmarker aus detailKit), Untertitel als Sprechblase, Mundformen aus
 * Rhubarb Lip Sync (optional) oder der Lautstaerke. Zwei Kokoro-Stimmen.
 *
 * Wird fuer einen Teil der Reels genutzt: Stil "table" direkt, oder automatisch fuer etwa
 * tableReelShare % der Reels (fest je Combo-ID bzw. Commander, siehe useTableFormat).
 */

/** Deterministisch: dieselbe Combo / derselbe Commander bekommt immer dasselbe Format */
export function useTableFormat(id: string, share = getSettings().tableReelShare): boolean {
  if (share <= 0) return false;
  if (share >= 100) return true;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 100 < share;
}

export const deckTableId = (deck: Deck) => deck.commanders.map((c) => c.name).join("|");

/** Zeitachse: Zeile = Stimme + kurze Pause; Zeilen mit grosser Karte brauchen Zeit fuer Zoom + Marker */
function timeLines(s: TableScript, voices: Voice[]): { lines: TimedLine[]; total: number } {
  let t = 0;
  const lines = s.lines.map((l, i) => {
    const v = voices[i];
    const read = l.say.length / 15 + 0.4;
    const voice = v ? v.seconds : read - 0.3;
    let min = l.stop ? STOP.ROW + (l.stop.rows.length - 1) * STOP.ROW_GAP + 1.6 : l.pop != null ? POP.HL_AT + POP.HL_DUR + 0.55 : 1.0;
    if (l.play?.length) min = Math.max(min, PLAY_AT(l.play.length - 1) + 0.5);
    if (l.headline?.kind === "result") min = Math.max(min, 2.0);
    const last = i === s.lines.length - 1;
    const dur = Math.max(min, voice + (last ? 1.1 : 0.24));
    const tl: TimedLine = { ...l, start: t, dur, voice };
    t += dur;
    return tl;
  });
  return { lines, total: t };
}

function tableCues(lines: TimedLine[], plays: { card: number; at: number }[]): { cues: Cue[]; resolveAt: number } {
  const cues: Cue[] = [{ at: 0.02, kind: "sparkle", gain: 0.6 }];
  let resolveAt = lines[lines.length - 1].start;
  for (const p of plays) cues.push({ at: p.at, kind: "thud", gain: 0.75 });
  lines.forEach((l, i) => {
    if (l.stop) {
      cues.push({ at: l.start + 0.02, kind: "whoosh", gain: 0.7 });
      cues.push({ at: l.start + STOP.LOCK, kind: "thud", gain: 0.85 });
      l.stop.rows.forEach((_, k) => cues.push({ at: l.start + STOP.ROW + k * STOP.ROW_GAP, kind: "pop", gain: 0.55 }));
    } else if (l.pop != null) {
      cues.push({ at: l.start + 0.02, kind: "whoosh", gain: 0.7 });
      cues.push({ at: l.start + POP.ZOOM_AT, kind: "whoosh", gain: 0.45 });
      cues.push({ at: l.start + POP.HL_AT + 0.05, kind: "pop", gain: 0.6 });
    } else if (i > 0 && lines[i - 1].pop != null) cues.push({ at: l.start - 0.1, kind: "whoosh", gain: 0.4 });
    if (l.glow?.length && l.pop == null) cues.push({ at: l.start + 0.1, kind: "tick", gain: 0.5 });
    if (l.headline?.kind === "result") {
      const hit = l.start + 0.35;
      cues.push({ at: Math.max(0, hit - 1.2), kind: "riser", dur: 1.2 }, { at: hit, kind: "impact" }, { at: hit + 0.05, kind: "sparkle" });
      resolveAt = hit;
    }
    if (l.headline?.kind === "cta") cues.push({ at: l.start + 0.2, kind: "chime", gain: 0.7 });
  });
  return { cues, resolveAt };
}

/** Karten, Stimmen, Mundformen, Zeitachse, Ton-Cues und Seite (auch fuer Vorschau-Bilder ohne Video) */
export async function prepareTable(s: TableScript, dir: string, onProgress: (step: string, p?: number) => void = () => undefined) {
  fs.mkdirSync(dir, { recursive: true });
  onProgress("Tisch-Reel: Kartenbilder laden", 0.02);
  const infos: CardInfo[] = [];
  for (const k of s.cards) infos.push(await cardInfo({ image: k.image, oracle: k.oracle, name: k.name }, k.abilities));
  const voices = await synthesizeDialogue(
    s.lines.map((l) => ({ text: l.say, who: l.who })),
    dir,
    "table-voice-",
    (st, p) => onProgress(`Tisch-Reel: ${st}`, p)
  );
  onProgress("Tisch-Reel: Mundbewegungen", 0.09);
  const { cues: mouths, engine } = await mouthCuesFor(voices, s.lines.map((l) => l.say));
  const { lines, total } = timeLines(s, voices);
  const plays: { card: number; at: number }[] = [];
  lines.forEach((l) => (l.play ?? []).forEach((card, k) => plays.push({ card, at: +(l.start + PLAY_AT(k)).toFixed(3) })));
  const { cues, resolveAt } = tableCues(lines, plays);
  const html = tablePageHtml(s, lines, total, mouths, infos, plays);
  return { lines, total, voices, cues, resolveAt, html, lipSync: engine };
}

async function buildTable(
  s: TableScript,
  dir: string,
  video: string,
  onProgress: (step: string, p?: number) => void
): Promise<{ video: string; cover: string | null; seconds: number; lipSync: string }> {
  const { lines, total, voices, cues, resolveAt, html, lipSync } = await prepareTable(s, dir, onProgress);
  const firstPop = lines.find((l) => l.pop != null);
  const out = await renderComboVideo({
    dir,
    video,
    html,
    total,
    voices,
    starts: lines.map((l) => l.start),
    cues,
    resolveAt,
    // Titelbild: Hook mit Ueberschrift, beiden Figuren und den Karten auf dem Tisch
    coverAt: Math.min(firstPop ? firstPop.start - 0.15 : 1.4, 1.4),
    onProgress: (st, p) => onProgress(st.replace(/^Combo-Reel/, "Tisch-Reel"), p),
  });
  return { ...out, seconds: total, lipSync };
}

export async function buildTableComboReel(c: Combo, onProgress: (step: string, p?: number) => void = () => undefined): Promise<{ video: string; cover: string | null }> {
  const dir = path.join(config.outDir, "combos", c.id.replace(/[^\w-]/g, "_"));
  // Siegkarte (finisher.ts) zur Renderzeit: "Okay, but how do I actually win with that?"
  const win = await loadComboWin(c);
  const r = await buildTable(comboDialogue(c, win), dir, path.join(dir, "reel-table.mp4"), onProgress);
  console.log(`[table] combo ${c.id}: ${r.seconds.toFixed(1)} s, Mund: ${r.lipSync}`);
  return { video: r.video, cover: r.cover };
}

/** Deck-Reel im Tisch-Format; Rueckgabe wie buildReel (Pfad, Titelbild daneben als -cover.jpg) */
export async function buildTableDeckReel(deck: Deck, jobDir: string, onProgress: (step: string, p?: number) => void = () => undefined): Promise<string> {
  const r = await buildTable(deckDialogue(deck), jobDir, path.join(jobDir, "reel.mp4"), onProgress);
  console.log(`[table] deck ${deckTableId(deck)}: ${r.seconds.toFixed(1)} s, Mund: ${r.lipSync}`);
  return r.video;
}

/** Hook-Text des Tisch-Reels (fuer Labels in der Freigabe-Queue) */
export function tableDeckHook(deck: Deck): string {
  return deckDialogue(deck).lines[0].say;
}
