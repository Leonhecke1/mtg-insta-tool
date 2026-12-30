import * as path from "path";
import { Deck, EnrichedCard } from "../types";
import { analyzeDeck, DeckAnalysis, engineClaim, EngineClaim, shortName, supportCards } from "../llm/fallback";
import { escapeHtml } from "./components";
import { FONT_STACK, MANA_CIRCLE_COLORS } from "./theme";
import { manaToWords, speakable, synthesizeVoices } from "./reel";
import { Cue } from "./sound";
import { end, lcFirst } from "../skills/narration";
import { STYLE_HTML, STYLE_JS, styleCss } from "./reelStyle";
import { loadManaFontCss } from "./manaFont";
import { renderComboVideo, timeBeats, trimClause } from "./comboReel";
import { abilityGist, abilityHtml, bgHtml, CardInfo, cardImg, cardInfo, cardsJson, DETAIL_JS, detailCss, HL_AT, HL_DUR, manaHtml, progHtml, srcJson, ZOOM_AT, ZOOM_DUR } from "./detailKit";

/**
 * Deck-Reel im "detail"-Stil (Standard, Einstellung deckReelStyle). Kurz (Ziel 15-25 s
 * MIT Stimme) und nah an den Karten, gleiche Bausteine wie das Combo-Detail-Reel:
 *
 *   HOOK (< 1,5 s): eine Aussage, was das Deck TUT (5-8 Woerter, aus der Engine des
 *        Commanders, siehe engineClaim), Commander-Karte schlaegt ab Bild 1 ein
 *   -> COMMANDER: Kamerafahrt in den Textkasten, die Engine-Faehigkeit wird markiert
 *        und gross neu gesetzt, ein kurzer gesprochener Satz (nicht der ganze Text)
 *   -> 2-3 ENGINE-KARTEN: gleiche Behandlung, schneller; Manawert-Karten zoomen auf
 *        die Manakosten ("12 mana = 12 damage")
 *   -> ENDE: Sieg-Zeile + Preis (zaehlt hoch) + eine Frage
 *
 * Ueberschriften nutzen immer den Commander-Namen, nie den Archidekt-Decknamen.
 */

const W = 1080;
const H = 1920;
const FONT = FONT_STACK.replace(/"/g, "'");
const HI = "#FFD84A";

// Zeiten der Kartenszenen: Commander etwas ruhiger, Engine-Karten schnell
const CMD_T = { za: 0.75, zd: 0.7, ha: 1.45, hd: 0.7, panel: 1.4 };
const KEY_T = { za: 0.45, zd: 0.55, ha: 1.0, hd: 0.55, panel: 0.95 };
const PRICE_HIT = 0.95; // Endkarte: Preis-Zaehler steht
const HOOK_SLAM = [-0.1, 0.18]; // Hook: Commander schlagen ein (erster schon in Bild 1 sichtbar)

type Kind = "hook" | "piece" | "end";
interface DBeat {
  kind: Kind;
  base: number;
  say: string;
  /** Untertitel, falls anders als say ("" = keiner) */
  cap?: string;
  card?: number;
  label?: string;
}
type TBeat = DBeat & { start: number; dur: number; voiceSec: number };

/** Eine Karte im Reel: was markiert wird und was im Feld darunter steht */
interface DCard {
  card: EnrichedCard;
  abilities: string[];
  /** Manawert-Karte: Kamera auf die Manakosten statt auf den Textkasten */
  mv?: { value: number; payoff: string };
}

export interface DeckDetailScript {
  hook: string;
  hookScreen: string;
  claim: EngineClaim;
  analysis: DeckAnalysis;
  cards: DCard[];
  /** Karten-Indizes, die im Hook einschlagen (nur der Commander mit der Engine, damit er das Bild fuellt) */
  hookCards: number[];
  beats: DBeat[];
}

/** "costs 12 mana, so casting it ... makes Vial Smasher deal 12 damage" -> 12 / "12 damage" */
const MV_WHY = /^costs (\d+) mana, so .* (deal|draw you|gain you|mill|get a bonus worth) (.+)$/;

/** Kartenszenen der Commander (ruhigeres Timing, gleiche Behandlung) */
const isCmdLabel = (l?: string) => /^(COMMANDER|PARTNER|BACKGROUND)/.test(l ?? "");

/**
 * Die Faehigkeit eines Partners/Backgrounds, die im Reel markiert wird: die erste echte
 * Faehigkeit, nicht die Partner-Zeile selbst oder reine Schluesselwoerter.
 */
function partnerAbility(card: EnrichedCard): string | null {
  const lines = (card.oracleText ?? "")
    .split(" // ")[0]
    .split("\n")
    .map((l) => l.replace(/\([^)]*\)/g, "").trim())
    .filter((l) => l.length > 12)
    .filter((l) => !/^(Partner|Choose a Background|Friends forever|Doctor's companion)\b/i.test(l))
    .filter((l) => !/^[A-Za-z ]+(, [A-Za-z ]+)*$/.test(l) || l.split(" ").length > 4);
  // ausgeloeste/aktivierte Faehigkeiten erklaeren am meisten
  return lines.find((l) => /^(When|Whenever|At the beginning)|:/.test(l)) ?? lines[0] ?? null;
}

const euros = (n: number) => (n < 1 ? `${Math.round(n * 100)} cents` : n < 10 ? `${n.toFixed(2)} euros` : `${Math.round(n)} euros`);

export function deckDetailScript(deck: Deck, hookOverride?: string): DeckDetailScript {
  const a = analyzeDeck(deck);
  const claim = engineClaim(deck);
  const cmd = deck.commanders.find((c) => c.name === claim.commander) ?? deck.commanders[0];
  const cmdShort = cmd ? shortName(cmd.name) : a.name;
  const cards: DCard[] = [];
  if (cmd) cards.push({ card: cmd, abilities: claim.line ? [claim.line] : [] });
  // Partner/Background: bekommt eine eigene Szene und schlaegt im Hook mit ein (Index 1)
  const partner = deck.commanders.find((c) => c !== cmd) ?? null;
  const partnerLine = partner ? partnerAbility(partner) : null;
  if (partner) cards.push({ card: partner, abilities: partnerLine ? [partnerLine] : [] });
  const hookCards = partner ? [0, 1] : [0];
  const partnerLabel = partner && /Choose a Background/i.test(cmd?.oracleText ?? "") ? "BACKGROUND" : "PARTNER";

  // Engine-Karten (ueber den Commander gefunden), sonst Synergie-Karten auffuellen
  type Key = { card: EnrichedCard; line: string | null; why: string; mech: string };
  const all: Key[] = a.keyCards.map((k) => ({ card: k, line: a.engineLine[k.name] ?? null, why: a.engineWhy[k.name] ?? "", mech: a.engineMech[k.name] ?? "" }));
  // Karten mit echter Verbindung zum Commander zuerst; reine Deck-Synergien ("deck-...") nur zum Auffuellen auf 2
  const linked = all.filter((k) => !/^deck-/.test(k.mech));
  const keys: Key[] = linked.length >= 2 ? linked.slice(0, 3) : [...linked, ...all.filter((k) => /^deck-/.test(k.mech))].slice(0, 2);
  if (keys.length < 2) {
    for (const s of supportCards(deck, 2 - keys.length, [...deck.commanders.map((c) => c.name), ...keys.map((k) => k.card.name)])) {
      keys.push({ card: s.card, line: s.line, why: s.role, mech: "support" });
    }
  }

  const hook = hookOverride?.trim() || claim.claim;
  const words = hook.split(/\s+/);
  const hookScreen = words.length <= 9 ? hook : hook.split(/(?<=[.!?,])\s+/)[0];
  const beats: DBeat[] = [{ kind: "hook", base: 1.8, say: end(hook), cap: "" }];

  // Commander: ein Satz statt des ganzen Oracle-Texts
  let cmdSay = claim.commanderSay;
  if (!cmdSay && cmd && claim.line) {
    const g = end(abilityGist(claim.line, { name: cmd.name, shortName: cmdShort }));
    cmdSay = /^It /.test(g) ? `${cmdShort} ${g.slice(3)}` : `${cmdShort}: ${lcFirst(g)}`;
    if (cmdSay.length > 100) cmdSay = end(trimClause(cmdSay, 92));
  }
  beats.push({ kind: "piece", card: 0, base: 3.4, say: cmdSay ?? `${cmdShort} runs the show.`, label: "COMMANDER" });
  if (partner) {
    const pShort = shortName(partner.name);
    let pSay = `${pShort} rides along as the partner.`;
    if (partnerLine) {
      const g = end(abilityGist(partnerLine, { name: partner.name, shortName: pShort }));
      pSay = /^It /.test(g) ? `${pShort} ${g.slice(3)}` : `And ${pShort}: ${lcFirst(g)}`;
      if (pSay.length > 100) pSay = end(trimClause(pSay, 92));
    }
    beats.push({ kind: "piece", card: 1, base: 3.0, say: pSay, label: partnerLabel });
  }

  const endSay = `${end(claim.win)} All for about ${euros(a.priceEur)}. Would you build it?`;
  const keyBeats = keys.map((k, i) => {
    const nm = shortName(k.card.name);
    const mv = k.why.match(MV_WHY);
    if (k.mech === "mv" && mv) {
      const payoff = mv[3].replace(/^you /, "");
      return { dc: { card: k.card, abilities: [], mv: { value: +mv[1], payoff } } as DCard, say: `${nm}: ${mv[1]} mana, ${payoff}.` };
    }
    const why = k.why.split(", ")[0];
    // gleiche Begruendung wie die Karte davor nicht wortgleich wiederholen
    const prev = keys[i - 1];
    const say = prev && prev.why.split(", ")[0] === why ? `${nm} does the same job, so you have a backup.` : end(trimClause(`${nm} ${why}`, 82));
    return { dc: { card: k.card, abilities: k.line ? [k.line] : [] } as DCard, say };
  });
  // Ziel 15-25 s: Kokoro spricht ~14 Zeichen/s, dazu Luft je Szene -> notfalls nur zwei Engine-Karten
  // Mit Partner ist eine Commander-Szene mehr drin: dafuer weniger Engine-Karten
  const fixed = beats.slice(1).map((b) => b.say);
  const chars = (n: number) => [hook, ...fixed, endSay, ...keyBeats.slice(0, n).map((k) => k.say)].join(" ").length;
  const budget = partner ? 330 : 285;
  let nKeys = Math.min(keyBeats.length, partner ? 2 : 3);
  while (nKeys > 1 && chars(nKeys) > budget) nKeys--;
  keyBeats.slice(0, nKeys).forEach((k, i) => {
    cards.push(k.dc);
    beats.push({ kind: "piece", card: cards.length - 1, base: 2.6, say: k.say, label: `ENGINE ${i + 1}/${nKeys}` });
  });

  beats.push({ kind: "end", base: 3.2, say: endSay });
  return { hook, hookScreen, claim, analysis: a, cards, hookCards, beats };
}

function detailCues(beats: TBeat[], nHook: number): { cues: Cue[]; impacts: [number, number][]; resolveAt: number } {
  const cues: Cue[] = [];
  const impacts: [number, number][] = [];
  let resolveAt = beats[beats.length - 1].start;
  beats.forEach((b, i) => {
    if (i > 0) cues.push({ at: b.start - 0.22, kind: "whoosh" });
    switch (b.kind) {
      case "hook":
        cues.push({ at: b.start + 0.02, kind: "sparkle", gain: 0.6 });
        for (let k = 0; k < nHook; k++) {
          const at = Math.max(0.02, b.start + HOOK_SLAM[k] + 0.18);
          cues.push({ at, kind: "thud", gain: 0.95 });
          impacts.push([at, 0.32]);
        }
        break;
      case "piece": {
        const T = isCmdLabel(b.label) ? CMD_T : KEY_T;
        cues.push({ at: b.start + 0.2, kind: "thud", gain: 0.8 });
        impacts.push([b.start + 0.2, 0.18]);
        cues.push({ at: b.start + T.za, kind: "whoosh", gain: 0.6 });
        cues.push({ at: b.start + T.ha + 0.05, kind: "pop", gain: 0.7 });
        break;
      }
      case "end": {
        const hit = b.start + PRICE_HIT;
        cues.push({ at: hit - 1.2, kind: "riser", dur: 1.2 });
        for (let d = 0.1; d < PRICE_HIT; d += 0.07) cues.push({ at: b.start + d, kind: "tick", gain: 0.5 });
        cues.push({ at: hit, kind: "impact" }, { at: hit + 0.05, kind: "sparkle" }, { at: b.start + 1.6, kind: "chime" });
        impacts.push([hit, 0.8]);
        resolveAt = hit;
        break;
      }
    }
  });
  return { cues, impacts, resolveAt };
}

/** Letztes Wort der Aussage in Akzentfarbe ("Every big spell is also a FIREBALL.") */
function claimHtml(s: string): string {
  const t = s.toUpperCase().replace(/\.$/, "");
  const m = t.match(/^(.*\s)(\S+)$/);
  return m ? `${escapeHtml(m[1])}<span class="acc">${escapeHtml(m[2])}</span>` : escapeHtml(t);
}

function sceneHtml(b: TBeat, s: DeckDetailScript, accent: string): string {
  const attrs = (extra = "") => `class="beat k-${b.kind}" data-kind="${b.kind}" data-start="${b.start}" data-dur="${b.dur}"${b.card != null ? ` data-card="${b.card}"` : ""}${extra}`;
  const cmdShort = shortName(s.cards[0]?.card.name ?? s.analysis.name);
  switch (b.kind) {
    case "hook": {
      const n = s.hookCards.length;
      const w = n === 2 ? 530 : 700;
      const dx = n === 2 ? [-250, 250] : [0];
      const rot = n === 2 ? [-6, 6] : [-3];
      return `<section ${attrs()}>
        <div class="payoff claim fit slam" data-d="-0.18" data-max="140" data-min="64"><div>${claimHtml(s.hookScreen)}</div></div>
        <div class="hfan" style="top:${n === 2 ? 590 : 540}px">${s.hookCards
          .map((ci, k) => `<div class="hc slam hard" data-d="${HOOK_SLAM[k] ?? 0.2}" style="--x:${dx[k] ?? 0}px;--r:${rot[k] ?? 0}deg;width:${w}px;margin-left:${-w / 2}px"><div class="push">${cardImg(ci, "")}</div></div>`)
          .join("")}</div>
      </section>`;
    }
    case "piece": {
      const dc = s.cards[b.card!];
      const T = isCmdLabel(b.label) ? CMD_T : KEY_T;
      const panel = dc.mv
        ? `<div class="ab"><div class="cost"><span class="lbl">MANA VALUE</span><span class="cv">${manaHtml(dc.card.manaCost.split(" // ")[0])}</span><span class="pl">=</span><span>${dc.mv.value}</span></div><div class="eff"><b class="trig">${escapeHtml(dc.mv.payoff)}</b> from ${escapeHtml(cmdShort)}</div></div>`
        : dc.abilities.map(abilityHtml).join("") || `<div class="ab"><div class="eff">${escapeHtml(dc.card.typeLine)}</div></div>`;
      return `<section ${attrs(` data-za="${T.za}" data-zd="${T.zd}" data-ha="${T.ha}" data-hd="${T.hd}"`)}>
        <div class="chip anim" data-d="0" data-y="-30">${escapeHtml(b.label ?? "")}</div>
        <div class="cname fit1 anim" data-d="0.05" data-y="-20" data-max="62" data-min="34">${escapeHtml(dc.card.name.split(" // ")[0])}</div>
        <div class="lens"><div class="cwrap">${cardImg(b.card!, "lensimg")}<div class="spot"></div></div></div>
        <div class="panel fit anim" data-d="${T.panel}" data-y="50" data-max="64" data-min="28">${panel}</div>
      </section>`;
    }
    case "end": {
      // Commander in der Mitte, Engine-Karten daneben; mit Partner beide Commander gross in der Mitte
      const pair = s.hookCards.length === 2;
      const shown = s.cards.map((_, i) => i).filter((i) => i !== 0 && !s.hookCards.includes(i)).slice(0, pair ? 0 : 2);
      const order = pair ? [0, 1] : shown.length === 2 ? [shown[0], 0, shown[1]] : shown.length === 1 ? [shown[0], 0] : [0];
      const mains = pair ? [0, 1] : [0];
      const step = pair ? 350 : 270;
      const mid = (order.length - 1) / 2;
      return `<section ${attrs()}>
        <div class="chip anim" data-d="0" data-y="-30">${escapeHtml(s.analysis.name.toUpperCase())}</div>
        <div class="cfan">${order
          .map((ci, k) => `<div class="fc anim${mains.includes(ci) ? " main" : ""}" data-d="${0.05 + k * 0.08}" data-s="0.7" style="--x:${(k - mid) * step}px;--r:${(k - mid) * 8}deg">${cardImg(ci, "")}</div>`)
          .join("")}</div>
        <div class="win fit anim" data-d="0.15" data-y="30" data-max="64" data-min="36"><div>${escapeHtml(s.claim.win.replace(/\.$/, ""))}</div></div>
        <div class="burst" data-at="${PRICE_HIT}" style="top:1010px"></div>
        <div class="price anim" data-d="0.1" data-s="0.7"><span class="plbl">WHOLE DECK</span><span data-count="${Math.round(s.analysis.priceEur * 100)}" data-cents="${s.analysis.priceEur < 10 ? 1 : ""}">€0</span></div>
        <div class="ask anim" data-d="${PRICE_HIT + 0.35}" data-y="30">Would you build it?</div>
        <div class="sub anim" data-d="${PRICE_HIT + 0.6}" data-y="20">Full decklist in the first comment</div>
      </section>`;
    }
  }
}

function pageHtml(deck: Deck, s: DeckDetailScript, beats: TBeat[], total: number, impacts: [number, number][], infos: CardInfo[]): string {
  const accent = MANA_CIRCLE_COLORS[deck.colorIdentity[0] ?? "B"] ?? "#F8E7B9";
  // Hintergrund je Szene: Kunst der gezeigten Karte (Hook + Ende: Commander)
  const art = (i: number) => s.cards[i]?.card.imageArtCrop ?? s.cards[i]?.card.imageNormal ?? "";
  const bgOf = (b: TBeat) => art(b.card ?? 0);
  const bgs = [...new Set(beats.map(bgOf))];
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${loadManaFontCss()}
  * { box-sizing: border-box; }
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: #111; color: #fff; font-family: ${FONT}; }
  ${styleCss(accent)}
  ${detailCss(accent, HI)}
  .claim { top: 160px; height: 380px; z-index: 3; }
  .push { transform-origin: 50% 30%; }
  /* Ende */
  .cfan { position: absolute; left: 0; right: 0; top: 200px; height: 470px; }
  .fc { position: absolute; left: 50%; top: 20px; width: 300px; margin-left: -150px; }
  .fc.main { width: 340px; margin-left: -170px; top: 0; z-index: 2; }
  .win { position: absolute; left: 70px; right: 70px; top: 700px; height: 190px; display: flex; align-items: center; justify-content: center; text-align: center;
         font-weight: 900; line-height: 1.05; text-shadow: 0 8px 40px rgba(0,0,0,.8); }
  .price { position: absolute; left: 0; right: 0; top: 915px; display: flex; flex-direction: column; align-items: center; font-size: 190px; line-height: 1; font-weight: 900;
           color: ${HI}; font-variant-numeric: tabular-nums; -webkit-text-stroke: 5px #000; paint-order: stroke fill; text-shadow: 0 10px 60px rgba(0,0,0,.6); }
  .price .plbl { font-size: 34px; letter-spacing: 6px; color: rgba(255,255,255,.85); -webkit-text-stroke: 0; margin-bottom: 8px; }
  .ask { position: absolute; left: 0; right: 0; top: 1175px; margin: 0 auto; width: fit-content; font-size: 62px; font-weight: 900; color: #1F1D18; background: ${HI}; padding: 18px 44px; border-radius: 999px; }
  .sub { position: absolute; left: 80px; right: 80px; top: 1320px; text-align: center; font-size: 40px; font-weight: 700; color: rgba(255,255,255,.88); }
</style></head><body>
  ${bgHtml(bgs)}
  <div id="shade"></div>
  <div id="stage">
    ${beats.map((b) => sceneHtml(b, s, accent)).join("\n")}
  </div>
  ${STYLE_HTML}
  ${progHtml(beats.map((b) => b.start), total)}
<script>
  const TOTAL = ${total};
  const BEATS = ${JSON.stringify(beats.map((b) => ({ start: b.start, dur: b.dur, cap: manaToWords(b.cap ?? b.say), voice: b.voiceSec })))};
  const IMPACTS = ${JSON.stringify(impacts)};
  const BG_OF = ${JSON.stringify(beats.map((b) => bgs.indexOf(bgOf(b))))};
  const CARDS = ${cardsJson(infos)};
  const SRC = ${srcJson(infos)};
  const ZOOM_AT = ${ZOOM_AT}, ZOOM_DUR = ${ZOOM_DUR}, HL_AT = ${HL_AT}, HL_DUR = ${HL_DUR};
  ${STYLE_JS}
  ${DETAIL_JS}
  window.renderAt = (t) => {
    bgFrame(t);
    const shown = styleFrame(t, true);
    if (!shown) return;
    const { sec, lt, dur } = shown;
    animEls(sec, lt);
    const kind = sec.dataset.kind;
    if (kind === "piece") pieceFrame(sec, lt, dur);
    // Hook: Karte schiebt sich langsam naeher, damit das Bild nie steht
    if (kind === "hook") sec.querySelectorAll(".push").forEach((el) => { el.style.transform = "scale(" + (1 + .07 * clamp(lt / Math.max(1, dur))) + ")"; });
    if (kind === "end") {
      sec.querySelectorAll("[data-count]").forEach((el) => {
        const v = +el.dataset.count * easeOut(clamp((lt - .1) / (${PRICE_HIT} - .1)));
        el.textContent = "€" + (el.dataset.cents ? (v / 100).toFixed(2) : String(Math.round(v / 100)));
      });
      sec.querySelectorAll(".price").forEach((el) => {
        const d = lt - ${PRICE_HIT};
        if (d >= 0) el.style.transform = "scale(" + (1 + .35 * Math.exp(-d * 8)) + ")";
      });
    }
  };
  window.assetsReady = detailReady;
</script></body></html>`;
}

/** Skript, Stimmen, Zeitachse, Ton-Cues und Seite (auch fuer Vorschau-Bilder ohne Video nutzbar) */
export async function prepareDeckDetailReel(deck: Deck, jobDir: string, opts: { hook?: string; onProgress?: (step: string, p?: number) => void } = {}) {
  const report = opts.onProgress ?? (() => undefined);
  const script = deckDetailScript(deck, opts.hook);
  report("Reel: Kartenbilder laden", 0.02);
  const infos: CardInfo[] = [];
  for (const dc of script.cards) {
    // Manawert-Karte: Kamera auf die Manakosten oben rechts
    const focus = dc.mv ? { x0: 0.5, x1: 0.95, y0: 0.035, y1: 0.1 } : undefined;
    infos.push(await cardInfo({ image: dc.card.imageNormal, oracle: dc.card.oracleText, scryfallId: dc.card.scryfallId, name: dc.card.name }, dc.abilities, focus));
  }
  const voices = await synthesizeVoices(
    script.beats.map((b) => speakable(b.say)),
    jobDir,
    "reel-voice-",
    (st, p) => report(`Reel: ${st}`, p)
  );
  const { beats, total } = timeBeats(script.beats, voices);
  const { cues, impacts, resolveAt } = detailCues(beats, script.hookCards.length);
  const html = pageHtml(deck, script, beats, total, impacts, infos);
  return { script, beats, total, voices, cues, resolveAt, html };
}

/** Deck-Reel im Detail-Stil rendern; Rueckgabe: Pfad zur MP4 (Titelbild daneben, reelCoverPath) */
export async function buildDeckDetailReel(deck: Deck, jobDir: string, opts: { hook?: string; onProgress?: (step: string, p?: number) => void } = {}): Promise<string> {
  const { beats, total, voices, cues, resolveAt, html } = await prepareDeckDetailReel(deck, jobDir, opts);
  const { video } = await renderComboVideo({
    dir: jobDir,
    video: path.join(jobDir, "reel.mp4"),
    html,
    total,
    voices,
    starts: beats.map((b) => b.start),
    cues,
    resolveAt,
    // Titelbild: Hook mit Aussage und eingeschlagenem Commander
    coverAt: Math.min(1.0, beats[1] ? beats[1].start - 0.2 : 1.0),
    onProgress: opts.onProgress ?? (() => undefined),
    label: "Reel",
  });
  return video;
}

/** Hook des Detail-Stils (fuer Labels in der Freigabe-Queue) */
export const deckDetailHook = (deck: Deck, hookOverride?: string) => deckDetailScript(deck, hookOverride).hook;
