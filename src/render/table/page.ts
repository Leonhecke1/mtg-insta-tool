import { escapeHtml } from "../components";
import { FONT_STACK, MANA_CIRCLE_COLORS } from "../theme";
import { ColorCode } from "../../types";
import { manaToWords } from "../reel";
import { CardInfo, cardsJson, DETAIL_JS, detailCss, srcJson } from "../detailKit";
import { loadManaFontCss } from "../manaFont";
import { characterA, characterB, OUTLINE, PAL_A, PAL_B } from "./characters";
import { FinisherInfo, Headline, StopInfo, StopRow, TableScript } from "./dialogue";
import { MouthCue } from "./voices";

/**
 * Seite des Tisch-Reels (1080x1920). Alles deterministisch ueber window.renderAt(t):
 * keine CSS-Animationen, keine Zufallszahlen ohne festen Startwert, keine Bibliothek.
 *
 * Ebenen: #cam (Szene als ein SVG: Wand, Figuren, Tisch, Karten auf dem Tisch, Arme)
 *         -> #heads (Ueberschriften oben) -> #pops (Karte gross, Kamerafahrt + Textmarker
 *         aus detailKit) -> #sub (Untertitel-Sprechblase der sprechenden Figur).
 * Kamera: "nah" (Figuren gross) und "Karte" (Szene skaliert nach unten, Karte oben).
 */

const FONT = FONT_STACK.replace(/"/g, "'");

/** Figuren-Positionen (Halsansatz) in Szenen-Koordinaten */
export const POS = { A: { x: 290, y: 850 }, B: { x: 790, y: 850 } };
/** Zeiten innerhalb einer Zeile mit grosser Karte */
export const POP = { ZOOM_AT: 0.95, ZOOM_DUR: 0.7, HL_AT: 1.55, HL_DUR: 0.6 };
/** Landung der ausgespielten Karten (Sekunden nach Zeilenbeginn) */
export const PLAY_AT = (k: number) => 0.45 + k * 0.24;

export interface TimedLine {
  who: "A" | "B";
  say: string;
  start: number;
  dur: number;
  voice: number;
  pop?: number;
  glow?: number[];
  play?: number[];
  gesture?: string;
  headline?: Headline;
  stop?: StopInfo;
  finisher?: FinisherInfo;
}

/** Symbole je Art der Antwort (wie im Detail-Reel, 100x100, currentColor) */
const KIND_ICON: Record<StopRow["kind"], string> = {
  removal: `<circle cx="50" cy="50" r="30" fill="none" stroke-width="9"/><circle cx="50" cy="50" r="6"/><path d="M50 6v22M50 72v22M6 50h22M72 50h22" stroke-width="9"/>`,
  graveyard: `<path d="M26 88V44a24 24 0 0 1 48 0v44z" fill="none" stroke-width="8"/><path d="M38 52h24M50 40v26" stroke-width="7"/><path d="M14 88h72" stroke-width="8"/>`,
  counter: `<circle cx="50" cy="50" r="36" fill="none" stroke-width="10"/><path d="M25 75L75 25" stroke-width="10"/>`,
  stax: `<rect x="22" y="46" width="56" height="42" rx="8"/><path d="M34 46V34a16 16 0 0 1 32 0v12" fill="none" stroke-width="9"/>`,
  timing: `<path d="M50 8l34 12v24c0 22-15 38-34 48C31 82 16 66 16 44V20z" fill="none" stroke-width="8"/><path d="M50 30v24M50 66v4" stroke-width="9"/>`,
  lifegain: `<path d="M50 84L18 52a18 18 0 0 1 32-24 18 18 0 0 1 32 24z" fill="none" stroke-width="8"/><path d="M20 80L80 20" stroke-width="9"/>`,
  other: `<circle cx="50" cy="50" r="36" fill="none" stroke-width="9"/><path d="M50 28v28M50 66v6" stroke-width="10"/>`,
};
const kindSvg = (k: StopRow["kind"]) => `<svg viewBox="0 0 100 100" fill="currentColor" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${KIND_ICON[k] ?? KIND_ICON.other}</svg>`;
/** Sekunden nach Zeilenbeginn: Fadenkreuz/Symbol rastet ein, erste Antwort-Zeile */
export const STOP = { LOCK: 0.6, ROW: 0.8, ROW_GAP: 0.4 };

/** "How to stop it": Zielkarte ganz, rotes Fadenkreuz (oder Symbol der Antwort), daneben 1-2 Antworten */
function stopHtml(i: number, card: number, st: StopInfo): string {
  const mark = st.crosshair ? `<div class="xh">${kindSvg("removal")}</div>` : `<div class="sbadge">${kindSvg(st.kind)}</div>`;
  const rows = st.rows
    .map(
      (r, k) => `<div class="srow${k === 0 ? " best" : ""}"><span class="sk">${kindSvg(r.kind)}</span><span class="stx"><b>${escapeHtml(r.answer)}</b>${
        r.when ? `<i>${escapeHtml(r.when)}</i>` : ""
      }${r.sub ? `<small>${escapeHtml(r.sub)}</small>` : ""}</span></div>`
    )
    .join("");
  return `<section class="pop stopx" data-line="${i}" data-card="${card}"><div class="schip">HOW TO STOP IT</div>
    <div class="scw"><img class="card" data-card="${card}" alt=""><div class="red"></div>${mark}</div><div class="srows">${rows}</div></section>`;
}

function headlineHtml(h: Headline, i: number): string {
  const chip = h.chip ? `<div class="hchip">${escapeHtml(h.chip)}</div>` : "";
  // Loop: Zaehler laeuft hoch (bis zur Aufloesung)
  if (h.kind === "loop") return `<div class="hd k-loop" data-h="${i}">${chip}<div class="lbig"><span class="lbl2">LOOPS</span><span class="ctr">1</span></div></div>`;
  // Ergebnis: grosses Unendlich-Zeichen + bis zu 2 Ergebnisse
  if (h.kind === "result")
    return `<div class="hd k-result" data-h="${i}"><div class="burst"></div>${chip}<div class="inf">${h.big ? "∞" : ""}</div><div class="hlines">${(h.lines ?? [])
      .slice(0, 2)
      .map((l) => `<div class="hl1"><span class="fit1" data-max="46" data-min="28">${escapeHtml(l)}</span></div>`)
      .join("")}</div></div>`;
  const big = h.big ? `<div class="hbig fit" data-max="118" data-min="48"><div>${escapeHtml(h.big).replace(/\n/g, "<br>")}</div></div>` : "";
  const lines = h.lines?.length
    ? `<div class="hlines">${h.lines.map((l) => `<div class="hl1"><span class="ck">${h.kind === "result" ? "∞" : h.kind === "plan" ? "›" : "✓"}</span><span class="fit1" data-max="46" data-min="28">${escapeHtml(l)}</span></div>`).join("")}</div>`
    : "";
  return `<div class="hd k-${h.kind}" data-h="${i}">${chip}${big}${lines}</div>`;
}

export function tablePageHtml(s: TableScript, lines: TimedLine[], total: number, mouths: MouthCue[][], infos: CardInfo[], plays: { card: number; at: number }[]): string {
  const colors = s.colors.filter((x) => "WUBRG".includes(x)) as ColorCode[];
  const accent = colors.length ? MANA_CIRCLE_COLORS[colors[0]] : "#F8E7B9";
  const hi = "#FFD84A";
  const n = s.cards.length;
  // Kartenplaetze auf dem Spielteppich
  const gap = Math.min(170, 700 / Math.max(1, n));
  // Siegkarten (+ WIN CON) kommen erst spaet dazu: die Combo-Karten bleiben mittig, die Siegkarte liegt rechts daneben
  const fin = new Set(lines.flatMap((l) => (l.finisher ? [l.finisher.card] : [])));
  const nBase = n - fin.size;
  const slots = s.cards.map((_, i) => ({ x: 540 + (i - (nBase - 1) / 2) * gap, y: 1222, r: ((i * 37) % 11) - 5 }));
  const cw = Math.min(124, gap - 26);
  // absolute Mundform-Zeiten (Stimme startet 0,1 s nach Zeilenbeginn)
  const mouthAbs = lines.map((l, i) => (mouths[i] ?? []).map((c) => [+(l.start + 0.1 + c.start).toFixed(3), +(l.start + 0.1 + c.end).toFixed(3), c.value]));
  const heads = lines.map((l) => l.headline ?? null);

  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${loadManaFontCss()}
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1080px; height: 1920px; overflow: hidden; background: #1d1729; color: #fff; font-family: ${FONT}; }
  ${detailCss(accent, hi)}
  #cam { position: absolute; left: 0; top: 0; width: 1080px; height: 1920px; transform-origin: 540px 1500px; }
  #scene { position: absolute; left: 0; top: 0; overflow: visible; }
  #vig { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse 80% 65% at 50% 50%, rgba(0,0,0,0) 55%, rgba(8,4,18,.55) 100%); }
  /* Ueberschriften */
  .hd { position: absolute; left: 50px; right: 50px; top: 170px; height: 320px; opacity: 0; display: flex; flex-direction: column; align-items: center; gap: 14px; }
  .hchip { flex: none; white-space: nowrap; font-size: 36px; font-weight: 900; letter-spacing: 3px; padding: 10px 26px; border-radius: 14px; background: rgba(0,0,0,.6); border: 4px solid ${accent}; }
  .hbig { flex: 1; width: 100%; display: flex; align-items: center; justify-content: center; text-align: center; font-weight: 900; line-height: .98; letter-spacing: -1px;
          color: #fff; -webkit-text-stroke: 12px #1a1222; paint-order: stroke fill; text-shadow: 0 10px 40px rgba(0,0,0,.6); overflow: hidden; }
  .k-result .hbig, .k-hook .hbig { color: ${hi}; }
  .hlines { width: 100%; display: flex; flex-direction: column; gap: 12px; }
  .hl1 { display: flex; align-items: center; gap: 18px; padding: 12px 22px; border-radius: 18px; background: rgba(14,10,24,.78); border: 3px solid rgba(255,255,255,.14); }
  .hl1 .ck { flex: none; width: 56px; height: 56px; border-radius: 50%; background: ${hi}; color: #111; font-size: 38px; font-weight: 900; display: flex; align-items: center; justify-content: center; }
  .hl1 .fit1 { display: block; flex: 1; height: 56px; line-height: 56px; white-space: nowrap; overflow: hidden; font-weight: 800; }
  .lbig { display: flex; align-items: baseline; gap: 24px; font-weight: 900; color: ${hi}; -webkit-text-stroke: 12px #1a1222; paint-order: stroke fill; }
  .lbig .lbl2 { font-size: 64px; color: #fff; letter-spacing: 4px; }
  .lbig .ctr { font-size: 170px; line-height: 1; font-variant-numeric: tabular-nums; min-width: 2ch; }
  .k-result .hchip { display: none; }
  .inf { font-size: 210px; line-height: .7; font-weight: 900; color: ${hi}; -webkit-text-stroke: 12px #1a1222; paint-order: stroke fill; }
  .k-result .hlines { gap: 8px; }
  .k-result .hl1 { justify-content: center; padding: 6px 22px; }
  .k-result .hl1 .fit1 { flex: none; max-width: 860px; height: 50px; line-height: 50px; color: ${hi}; }
  .burst { position: absolute; left: 50%; top: 150px; width: 1200px; height: 1200px; margin: -600px 0 0 -600px; border-radius: 50%; opacity: 0; z-index: -1;
           background: repeating-conic-gradient(from 0deg, ${hi}aa 0deg 7deg, transparent 7deg 20deg);
           -webkit-mask: radial-gradient(circle, transparent 12%, #000 26%, transparent 62%); mask: radial-gradient(circle, transparent 12%, #000 26%, transparent 62%); }
  /* grosse Karte (detailKit: .lens/.cwrap/.hl/.ul/.spot) */
  #pops { position: absolute; left: 0; top: 0; width: 1080px; height: 1920px; transform: translateY(-118px); }
  .pop { position: absolute; inset: 0; opacity: 0; }
  .lens { background: rgba(12,8,22,.0); }
  /* How to stop it */
  .k-stop .hbig { color: #FF6B5E; }
  /* Siegkarte (+ WIN CON): Chip ueber der grossen Karte, gehoert nicht zur Combo */
  .wchip { position: absolute; left: 50%; top: 218px; transform: translateX(-50%); white-space: nowrap; font-size: 40px; font-weight: 900; letter-spacing: 3px; padding: 10px 28px;
           border-radius: 14px; background: ${hi}; color: #1a1222; border: 5px solid #1a1222; box-shadow: 0 8px 0 rgba(0,0,0,.3); }
  .stopx .schip { position: absolute; left: 50%; top: 236px; transform: translateX(-50%); white-space: nowrap; font-size: 40px; font-weight: 900; letter-spacing: 3px; padding: 10px 28px;
                  border-radius: 14px; background: #E2463A; color: #fff; border: 5px solid #1a1222; box-shadow: 0 8px 0 rgba(0,0,0,.3); }
  .stopx .scw { position: absolute; left: 52px; top: 330px; width: 372px; border-radius: 20px; }
  .stopx .scw img { display: block; width: 100%; border-radius: 20px; box-shadow: 0 18px 40px rgba(0,0,0,.55); }
  .stopx .red { position: absolute; inset: 0; border-radius: 20px; background: #E2463A; mix-blend-mode: multiply; opacity: 0; }
  .stopx .xh, .stopx .sbadge { position: absolute; left: 50%; top: 42%; width: 250px; height: 250px; margin: -125px 0 0 -125px; color: #FF3B30; opacity: 0;
                  filter: drop-shadow(0 0 3px #fff) drop-shadow(0 0 3px #fff) drop-shadow(0 6px 14px rgba(0,0,0,.6)); }
  .stopx .sbadge { width: 190px; height: 190px; margin: -95px 0 0 -95px; padding: 30px; border-radius: 50%; background: #fff; border: 8px solid #E2463A; color: #E2463A; filter: drop-shadow(0 8px 16px rgba(0,0,0,.5)); }
  .stopx .xh svg, .stopx .sbadge svg { width: 100%; height: 100%; display: block; }
  .stopx .srows { position: absolute; left: 452px; right: 36px; top: 340px; display: flex; flex-direction: column; gap: 22px; }
  .stopx .srow { display: flex; gap: 16px; align-items: flex-start; padding: 18px 20px; border-radius: 22px; background: rgba(14,10,24,.86); border: 4px solid rgba(255,255,255,.16); opacity: 0; }
  .stopx .srow.best { border-color: #E2463A; }
  .stopx .sk { flex: none; width: 60px; height: 60px; padding: 9px; border-radius: 50%; background: #E2463A; color: #fff; }
  .stopx .sk svg { width: 100%; height: 100%; display: block; }
  .stopx .srow:not(.best) .sk { background: #5b5270; }
  .stopx .stx { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .stopx .stx b { font-size: 40px; line-height: 1.08; font-weight: 900; }
  .stopx .stx i { font-style: normal; font-size: 26px; font-weight: 900; letter-spacing: 2px; text-transform: uppercase; color: #FFB4AC; }
  .stopx .stx small { font-size: 27px; line-height: 1.22; font-weight: 700; color: #d8d0e6; }
  /* Untertitel als Sprechblase */
  #sub { position: absolute; left: 56px; right: 56px; top: 1392px; min-height: 120px; padding: 22px 34px; border-radius: 34px; background: #FFFDF6;
         border: 6px solid ${OUTLINE}; box-shadow: 0 14px 0 rgba(0,0,0,.28); color: #241a1a; font-size: 52px; line-height: 1.16; font-weight: 900; text-align: center; opacity: 0; }
  #sub .tail { position: absolute; top: -40px; width: 60px; height: 44px; }
  #sub .w { color: #b9b0a6; }
  #sub .w.on { color: #241a1a; }
  #sub .w.now { color: var(--sp); }
  #sub .who { position: absolute; top: -26px; padding: 4px 18px; border-radius: 12px; font-size: 26px; letter-spacing: 3px; color: #fff; border: 4px solid ${OUTLINE}; }
</style></head><body>
  <div id="cam"><svg id="scene" width="1080" height="1920" viewBox="0 0 1080 1920">
    <defs>
      <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a2040"/><stop offset="1" stop-color="#4a3658"/></linearGradient>
      <radialGradient id="lamp" cx="540" cy="760" r="760" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ffcf8a" stop-opacity=".42"/><stop offset=".55" stop-color="#ff9e5e" stop-opacity=".12"/><stop offset="1" stop-color="#ff9e5e" stop-opacity="0"/></radialGradient>
      <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9a6440"/><stop offset="1" stop-color="#6e4129"/></linearGradient>
      <radialGradient id="mat" cx="540" cy="1250" r="560" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#2f6b55"/><stop offset="1" stop-color="#1d4a3b"/></radialGradient>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b2a5c"/><stop offset="1" stop-color="#5a4a8a"/></linearGradient>
      <filter id="soft" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="8"/></filter>
    </defs>
    <rect x="-420" y="-820" width="1920" height="1920" fill="url(#wall)"/>
    <g opacity=".9">
      <rect x="40" y="150" width="290" height="300" rx="18" fill="url(#sky)" stroke="#20182e" stroke-width="16"/>
      <circle cx="250" cy="230" r="42" fill="#fff4cf"/><circle cx="268" cy="218" r="38" fill="#2a3566" opacity=".9"/>
      ${[[90, 200], [140, 300], [210, 360], [300, 320], [110, 400], [180, 190]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="#fff" opacity=".8"/>`).join("")}
      <path d="M185,150 L185,450 M40,300 L330,300" stroke="#20182e" stroke-width="12"/>
      <rect x="760" y="170" width="270" height="250" rx="14" fill="#2c2238" stroke="#20182e" stroke-width="14"/>
      ${["W", "U", "B", "R", "G"].map((c, i) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5; return `<circle cx="${895 + Math.cos(a) * 70}" cy="${295 + Math.sin(a) * 70}" r="30" fill="${MANA_CIRCLE_COLORS[c as ColorCode]}" stroke="#20182e" stroke-width="5"/>`; }).join("")}
    </g>
    <rect x="-420" y="560" width="1920" height="480" fill="#1f1830" opacity=".35"/>
    <rect id="lampglow" x="-420" y="-820" width="1920" height="1920" fill="url(#lamp)"/>
    <g id="dust"></g>
    <g id="chrA" transform="translate(${POS.A.x},${POS.A.y})"><g class="lean">${characterA()}</g></g>
    <g id="chrB" transform="translate(${POS.B.x},${POS.B.y})"><g class="lean">${characterB()}</g></g>
    <ellipse cx="540" cy="1050" rx="760" ry="40" fill="#000" opacity=".35" filter="url(#soft)"/>
    <rect x="-420" y="1032" width="1920" height="1500" fill="url(#wood)"/>
    <rect x="-420" y="1032" width="1920" height="16" fill="#b67d55"/>
    ${[1110, 1190, 1300, 1420, 1560].map((y, i) => `<path d="M-420,${y} C100,${y - 12 + i * 3} 700,${y + 14} 1500,${y - 4}" fill="none" stroke="#5a341f" stroke-width="4" opacity=".35"/>`).join("")}
    <rect x="150" y="1118" width="780" height="250" rx="26" fill="url(#mat)" stroke="#173a2f" stroke-width="6"/>
    <rect x="166" y="1134" width="748" height="218" rx="18" fill="none" stroke="#7fc2a4" stroke-width="3" opacity=".35" stroke-dasharray="14 10"/>
    <g id="deckA"><rect x="70" y="1150" width="84" height="116" rx="8" fill="#3b2a55" stroke="${OUTLINE}" stroke-width="5"/><rect x="64" y="1142" width="84" height="116" rx="8" fill="#4d3870" stroke="${OUTLINE}" stroke-width="5"/></g>
    <g id="d20" transform="translate(985,1200)"><path d="M0,-44 L38,-22 L38,22 L0,44 L-38,22 L-38,-22 Z" fill="#c7354a" stroke="${OUTLINE}" stroke-width="5"/><path d="M0,-44 L-22,12 L22,12 Z M-38,-22 L-22,12 M38,-22 L22,12 M-22,12 L0,44 L22,12" fill="none" stroke="#7d1d2c" stroke-width="3"/><text x="0" y="6" text-anchor="middle" font-size="20" font-weight="900" fill="#fff">20</text></g>
    ${s.cards
      .map(
        (_, i) => `<g class="tc" data-i="${i}" transform="translate(${slots[i].x},${slots[i].y})" opacity="0">
      <g class="tcin"><rect x="${-cw / 2 - 7}" y="${-cw * 0.7 - 7}" width="${cw + 14}" height="${cw * 1.4 + 14}" rx="12" fill="none" stroke="${hi}" stroke-width="8" class="glow" opacity="0"/>
      <rect x="${-cw / 2 + 4}" y="${-cw * 0.7 + 8}" width="${cw}" height="${cw * 1.4}" rx="7" fill="#000" opacity=".35"/>
      <image class="tci" data-src="${i}" x="${-cw / 2}" y="${-cw * 0.7}" width="${cw}" height="${cw * 1.4}" preserveAspectRatio="xMidYMid slice"/></g></g>`
      )
      .join("")}
    <g id="arms"></g>
  </svg></div>
  <div id="vig"></div>
  <div id="heads">${heads.map((h, i) => (h ? headlineHtml(h, i) : "")).join("")}</div>
  <div id="pops">${lines
    .map((l, i) =>
      l.pop != null && l.stop
        ? stopHtml(i, l.pop, l.stop)
        : l.pop != null
        ? `<section class="k-piece pop" data-line="${i}" data-card="${l.pop}" data-za="${POP.ZOOM_AT}" data-zd="${POP.ZOOM_DUR}" data-ha="${POP.HL_AT}" data-hd="${POP.HL_DUR}">
        <div class="lens"><div class="cwrap"><img class="card lensimg" data-card="${l.pop}" alt=""><div class="spot"></div></div></div>${
          l.finisher ? `<div class="wchip">+ WIN CON</div>` : ""
        }</section>`
        : ""
    )
    .join("")}</div>
  <div id="sub"><svg class="tail" viewBox="0 0 60 44"><path d="M6,44 L30,4 L54,44" fill="#FFFDF6" stroke="${OUTLINE}" stroke-width="6" stroke-linejoin="round"/></svg><div class="txt"></div></div>
<script>
  const TOTAL = ${total};
  const BEATS = ${JSON.stringify(lines.map((l) => ({ start: l.start, dur: l.dur })))};
  const BG_OF = BEATS.map(() => 0);
  const LINES = ${JSON.stringify(lines.map((l) => ({ who: l.who, start: l.start, dur: l.dur, voice: l.voice, cap: manaToWords(l.say), pop: l.pop ?? null, glow: l.glow ?? [], gesture: l.gesture ?? null, head: l.headline ? l.headline.kind : null, stop: !!l.stop })))};
  const STOP = ${JSON.stringify(STOP)};
  const MOUTH = ${JSON.stringify(mouthAbs)};
  const PLAYS = ${JSON.stringify(plays)};
  const SLOTS = ${JSON.stringify(slots)};
  const CARDS = ${cardsJson(infos)};
  const SRC = ${srcJson(infos)};
  const ZOOM_AT = ${POP.ZOOM_AT}, ZOOM_DUR = ${POP.ZOOM_DUR}, HL_AT = ${POP.HL_AT}, HL_DUR = ${POP.HL_DUR};
  const POS = ${JSON.stringify(POS)};
  const PAL = { A: ${JSON.stringify(PAL_A)}, B: ${JSON.stringify(PAL_B)} };
  const OUT = "${OUTLINE}";
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const easeIn = (t) => t * t * t;
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeOutBack = (t) => { const c = 1.6; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
  const lerp = (a, b, k) => a + (b - a) * k;
  // Wackeln beim Aufprall: ~7 und ~5,5 Hz. (Vorher 95/77 rad/s = 15/12 Hz: bei 30 Bildern/s an der
  // Nyquist-Grenze -> das Bild sprang nur abwechselnd links/rechts, Flackern statt Wackeln.)
  const SHAKE_X = 44, SHAKE_Y = 35;
  ${DETAIL_JS}
  document.querySelectorAll("image.tci").forEach((im) => im.setAttribute("href", SRC[+im.dataset.src]));

  const lineAt = (t) => { for (let i = LINES.length - 1; i >= 0; i--) if (t >= LINES[i].start) return i; return 0; };
  const hsh = (k) => { let x = Math.sin(k * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  /**
   * Gewichteter Mittelwert ueber die letzten span Sekunden: weiche Uebergaenge ohne Zustand
   * (Bild fuer Bild reproduzierbar). Abtastung im 1/60-s-Raster mit Hann-Gewichten: ein Sprung
   * in fn wird so zu einer S-Kurve, die sich in JEDEM Bild ein Stueck bewegt. (Frueher 5-6
   * gleich gewichtete Proben -> Treppe, z. B. Kameraschwenk in 6 Rucken alle 3 Bilder.)
   */
  const smooth = (fn, t, span = 0.25) => {
    const n = Math.max(4, Math.round(span * 60));
    let s = 0, wsum = 0;
    for (let k = 0; k <= n; k++) { const w = Math.sin(Math.PI * (k + 0.5) / (n + 1)); s += fn(t - (span * k) / n) * w * w; wsum += w * w; }
    return s / wsum;
  };

  // --- Wer spricht, welche Mundform ---
  function speakingAt(who, t) {
    const i = lineAt(t), l = LINES[i];
    if (l.who !== who) return 0;
    const lt = t - l.start - 0.1;
    return lt >= 0 && lt <= l.voice ? 1 : 0;
  }
  /** Mundform + seit wann sie gilt (fuer die kurze Ueberblendung zwischen zwei Formen) */
  function mouthCue(who, t) {
    const i = lineAt(t), l = LINES[i];
    if (l.who !== who) return { m: "X", from: l.start };
    const cues = MOUTH[i];
    if (cues && cues.length) {
      for (const c of cues) if (t >= c[0] && t < c[1]) return { m: c[2], from: c[0] };
      const last = cues[cues.length - 1];
      return { m: "X", from: t >= last[1] ? last[1] : l.start };
    }
    // ohne Stimme/Mundformen: einfache Folge, solange die Zeile laeuft
    return speakingAt(who, t) ? { m: ["C", "B", "D", "E", "A", "C"][Math.floor(t * 9) % 6], from: Math.floor(t * 9) / 9 } : { m: "X", from: l.start };
  }
  const mouthAt = (who, t) => mouthCue(who, t).m;
  /** Ueberblendzeit zwischen zwei Mundformen (s): etwa ein Bild halb/halb statt hartem Wechsel */
  const MOUTH_XF = 0.05;
  const OPEN = { X: 0, A: 0, B: .35, C: .7, D: 1, E: .6, F: .3, G: .3, H: .6 };

  /** 0..1: wie sehr eine grosse Karte gerade im Bild ist (Kamera "Karte") */
  function popW(t) {
    const i = lineAt(t), l = LINES[i];
    if (l.pop == null) return 0;
    const lt = t - l.start;
    const nextPop = LINES[i + 1] && LINES[i + 1].pop != null;
    return clamp((lt - 0.45) / 0.4) * (nextPop ? 1 : clamp((l.dur - lt) / 0.3));
  }

  // --- Arme: Zwei-Gelenk-IK, Ellbogen immer nach aussen ---
  function ik(S, T, L1, L2, cx, side) {
    let dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy);
    // Hand nie dichter als 85 px an der Schulter (radial nach aussen geschoben, stetig)
    const dd = Math.max(Math.abs(L1 - L2) + 1, 85, Math.min(L1 + L2 - 1, d));
    if (d > 0.01 && d !== dd) { T = { x: S.x + dx / d * dd, y: S.y + dy / d * dd }; dx = T.x - S.x; dy = T.y - S.y; }
    d = dd;
    const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
    const px = S.x + a * dx / d, py = S.y + a * dy / d;
    const e1 = { x: px - h * dy / d, y: py + h * dx / d }, e2 = { x: px + h * dy / d, y: py - h * dx / d };
    // Ellbogen nach aussen: welche der beiden Loesungen, als Wert -1..1 (e2..e1)
    const pref = Math.tanh(((Math.abs(e1.x - cx) + e1.y * .15) - (Math.abs(e2.x - cx) + e2.y * .15)) / 40);
    // side (zeitlich geglaettet, siehe elbowSide) statt hartem Umspringen zwischen e1 und e2 (sah aus
    // wie ein ausgekugelter Arm, bis zu 250 px in einem Bild): der Ellbogen gleitet hinueber und
    // zeigt dabei kurz "zur Kamera" (verkuerzt auf der Linie Schulter-Hand).
    const sgn = side == null ? pref : side;
    const out = { x: px - sgn * h * dy / d, y: py + sgn * h * dx / d };
    return { E: out, T, pref };
  }

  /** Handziele (Szene) einer Figur zur Zeit t: [innen, aussen] */
  function handTargets(who, t) {
    const X = POS[who].x, inw = who === "A" ? 1 : -1, ph = who === "A" ? 0 : 2.4;
    // Ruhehaltung lebt: Haende driften leicht, ab und zu ein kleines Verlagern
    const shift = idleNoise(t * .21 + ph) * 10;
    const restIn = { x: X + inw * 78 + Math.sin(t * .7 + ph) * 4 + shift, y: 1112 + Math.sin(t * 1.1 + ph) * 3 };
    const restOut = { x: X - inw * 92 + Math.sin(t * .6 + ph + 1) * 4 + shift, y: 1104 + Math.sin(t * .9 + ph + 2) * 3 };
    const i = lineAt(t), l = LINES[i], lt = t - l.start;
    let gin = null, gout = null, w = 0;
    // B spielt die Karten aus: Hand geht zum Stapel, waehrend sie fliegen
    if (who === "B" && PLAYS.length) {
      const a = PLAYS[0].at - 0.6, z = PLAYS[PLAYS.length - 1].at + 0.15;
      if (t > a - 0.3 && t < z + 0.35) {
        const k = clamp((t - (a - 0.3)) / 0.3) * clamp((z + 0.35 - t) / 0.35);
        const flick = Math.max(0, Math.sin((t - a) * 13)) * 16;
        return [{ x: lerp(restIn.x, X - 190, k), y: lerp(restIn.y, 1150 - flick, k) }, restOut];
      }
    }
    if (l.who === who && l.gesture) {
      // weich rein (0,45 s) und raus (0,4 s), Arm folgt mit leichter Verzoegerung (smooth in charFrame)
      w = easeInOut(clamp(lt / 0.45)) * easeInOut(clamp((l.dur - lt) / 0.4));
      const g = l.gesture, wob = Math.sin(t * 5.3) * 8;
      if (g === "wait") { gin = { x: X + inw * 190, y: 770 + Math.sin(lt * 14) * 10 * clamp(1.2 - lt) }; }
      else if (g === "point") { gin = { x: X + inw * 178, y: 790 + wob }; }
      else if (g === "tap") { const gi = l.glow && l.glow.length ? l.glow[0] : null; const sl = gi != null ? SLOTS[gi] : { x: 540, y: 1222 }; gin = { x: sl.x - inw * 30, y: sl.y + 30 - Math.abs(Math.sin(lt * 6.5)) * 26 }; }
      // Hand ans Kinn, von der Innenseite (kreuzt das Gesicht nicht), Finger tippen leicht
      else if (g === "think") { gin = { x: X + inw * 52, y: 852 + Math.sin(lt * 7) * 3 }; }
      else if (g === "cheer") { const b = Math.sin(lt * 10) * 12; gin = { x: X + inw * 185, y: 615 + b }; gout = { x: X - inw * 185, y: 615 - b }; }
      else if (g === "ask") { gin = { x: X + inw * 165, y: 975 + wob }; gout = { x: X - inw * 150, y: 975 - wob }; }
      else if (g === "present") { gin = { x: X + inw * 215, y: 965 + wob }; }
    }
    // Hand fliegt im Bogen (vom Koerper weg) statt auf gerader Linie: natuerlicher, und sie kommt
    // nicht dicht an der Schulter vorbei (dort drehte sich der Arm in einem Bild um die Schulter)
    // Interpolation in Polarkoordinaten um die Schulter (Winkel + Abstand): die Hand schwingt im
    // Bogen, kuerzester Drehweg (Schulter: X +- Schulterbreite, Hoehe Y+70)
    const mix = (r, g, shX) => {
      if (!g) return r;
      const sy = POS[who].y + 70, ar = Math.atan2(r.y - sy, r.x - shX), ag = Math.atan2(g.y - sy, g.x - shX);
      let da = ag - ar;
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      // fast eine halbe Drehung: immer aussen herum (sonst kippt die Richtung bei +-180 Grad von Bild zu Bild)
      if (Math.abs(da) > 2.6 && Math.cos(ar + da / 2) * (shX - X) < 0) da -= Math.sign(da) * 2 * Math.PI;
      const a = ar + da * w, rr = lerp(Math.hypot(r.x - shX, r.y - sy), Math.hypot(g.x - shX, g.y - sy), w);
      return { x: shX + Math.cos(a) * rr, y: sy + Math.sin(a) * rr };
    };
    const SW = who === "A" ? 122 : 136;
    return [mix(restIn, gin, X + inw * SW), mix(restOut, gout, X - inw * SW)];
  }

  /** Handhaltung je Hand: "point" (Zeigefinger), "open" (gespreizt), "rest" (locker) */
  function handPoses(who, t) {
    const i = lineAt(t), l = LINES[i], lt = t - l.start;
    if (l.who !== who || !l.gesture || lt < .15 || lt > l.dur - .2) return ["rest", "rest"];
    const g = l.gesture;
    if (g === "point" || g === "tap") return ["point", "rest"];
    if (g === "wait" || g === "present") return ["open", "rest"];
    if (g === "cheer" || g === "ask") return ["open", "open"];
    return ["rest", "rest"];
  }

  /** weiches Rauschen (Summe von Sinus), -1..1 */
  const idleNoise = (x) => (Math.sin(x * 2.1) * .5 + Math.sin(x * 3.7 + 1.3) * .3 + Math.sin(x * 5.9 + 2.1) * .2);

  function leanAt(who, t) {
    const inw = who === "A" ? 1 : -1;
    // gelegentliches Verlagern des Gewichts, damit in Pausen nichts einfriert
    return speakingAt(who, t) * 3 * inw - popW(t) * 1.5 * inw + idleNoise(t * .17 + (who === "A" ? 0 : 5)) * 1.3;
  }

  const armsEl = document.getElementById("arms");
  const f1 = (v) => v.toFixed(1);
  const circ = (x, y, r, fill, sw) => '<circle cx="' + f1(x) + '" cy="' + f1(y) + '" r="' + r + '" fill="' + fill + '" stroke="' + OUT + '" stroke-width="' + sw + '"/>';
  /** Hand mit Daumen und Fingern; pose: rest (locker gekruemmt), open (gespreizt), point (Zeigefinger) */
  function handSvg(H, ang, side, pose, skin) {
    let s = "";
    const at = (a, dist) => ({ x: H.x + Math.cos(a) * dist, y: H.y + Math.sin(a) * dist });
    // Finger zuerst (die Handflaeche liegt darueber, nur die Fingerkuppen schauen raus)
    if (pose === "point") {
      const tip = at(ang, 50);
      s += '<path d="M' + f1(H.x) + "," + f1(H.y) + " L" + f1(tip.x) + "," + f1(tip.y) + '" stroke="' + OUT + '" stroke-width="22" stroke-linecap="round"/>' +
        '<path d="M' + f1(H.x) + "," + f1(H.y) + " L" + f1(tip.x) + "," + f1(tip.y) + '" stroke="' + skin + '" stroke-width="12" stroke-linecap="round"/>';
      [-0.45, -0.05].forEach((o) => { const c = at(ang + side * (o - .5), 24); s += circ(c.x, c.y, 10, skin, 5); });
    } else {
      const spread = pose === "open" ? .42 : .3, dist = pose === "open" ? 32 : 26, r = pose === "open" ? 11 : 10;
      [-1, 0, 1].forEach((k) => { const c = at(ang + k * spread, dist); s += circ(c.x, c.y, r, skin, 5); });
    }
    const th = at(ang + side * (pose === "open" ? 1.45 : 1.15), pose === "open" ? 29 : 25);
    s += circ(th.x, th.y, 11, skin, 5);
    s += '<ellipse cx="' + f1(H.x) + '" cy="' + f1(H.y) + '" rx="29" ry="26" transform="rotate(' + f1(ang * 180 / Math.PI) + " " + f1(H.x) + " " + f1(H.y) + ')" fill="' + skin + '" stroke="' + OUT + '" stroke-width="6"/>';
    return s;
  }
  function armSvg(who, S, T, cx, pose, elbow) {
    const p = PAL[who], r = ik(S, T, 128, 138, cx, elbow), E = r.E, H = r.T;
    const ang = Math.atan2(H.y - E.y, H.x - E.x);
    // Unterarm endet am Handgelenk (Manschette), die Hand sitzt davor
    const W = { x: H.x - Math.cos(ang) * 24, y: H.y - Math.sin(ang) * 24 };
    const d = "M" + f1(S.x) + "," + f1(S.y) + " L" + f1(E.x) + "," + f1(E.y) + " L" + f1(W.x) + "," + f1(W.y);
    const side = H.x < cx ? 1 : -1;
    return '<path d="' + d + '" fill="none" stroke="' + OUT + '" stroke-width="60" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<path d="' + d + '" fill="none" stroke="' + p.shirt + '" stroke-width="48" stroke-linecap="round" stroke-linejoin="round"/>' +
      circ(W.x, W.y, 24, p.shirtDark, 5) + handSvg(H, ang, side, pose, p.skin);
  }

  // --- Figur ---
  const chars = { A: document.getElementById("chrA"), B: document.getElementById("chrB") };
  const eyes = { A: [...chars.A.querySelectorAll(".eye")], B: [...chars.B.querySelectorAll(".eye")] };
  const mouthEls = { A: [...chars.A.querySelectorAll("[data-m]")], B: [...chars.B.querySelectorAll("[data-m]")] };
  function blinkAt(who, t) {
    const off = who === "A" ? 0.7 : 2.1;
    for (let k = 0; k < 40; k++) {
      const tb = off + k * 3.3 + hsh(k + (who === "A" ? 0 : 99)) * 1.6;
      if (t >= tb && t < tb + 0.17) return 1 - Math.sin(Math.PI * (t - tb) / 0.17) * 0.94;
      if (tb > t) break;
    }
    return 1;
  }
  /** Blick: x -1..1 (links/rechts), y (-1 = nach oben zur Karte); turn = 3/4-Drehung */
  function gazeAt(who, t) {
    const inw = who === "A" ? 1 : -1, i = lineAt(t), l = LINES[i];
    const pw = popW(t);
    let gx = inw * .85, gy = 0.1, turn = inw * .8;
    if (l.who === who && (l.gesture === "cheer" || i === LINES.length - 1)) { gx = 0; gy = 0; turn = 0; }   // Frage an die Zuschauer: in die Kamera
    if (l.gesture === "tap") { gy = .9; gx = inw * .4; }
    return { gx: lerp(gx, inw * .45, pw), gy: lerp(gy, -1, pw), turn: lerp(turn, inw * .35, pw) };
  }
  function charFrame(who, t) {
    const el = chars[who], X = POS[who].x, Y = POS[who].y, inw = who === "A" ? 1 : -1;
    const lean = smooth((x) => leanAt(who, x), t, 0.35);
    const breath = Math.sin(t * 2.1 + (who === "A" ? 0 : 1.3));
    el.querySelector(".lean").setAttribute("transform", "rotate(" + lean.toFixed(2) + " 0 300) translate(0," + (breath * 1.6).toFixed(2) + ")");
    const g = { gx: smooth((x) => gazeAt(who, x).gx, t, .3), gy: smooth((x) => gazeAt(who, x).gy, t, .3), turn: smooth((x) => gazeAt(who, x).turn, t, .4) };
    const mc = mouthCue(who, t), m = mc.m;
    // Sprechen/Zuhoeren als weiche Gewichte (0..1), sonst springt die Kopfhaltung beim Sprecherwechsel
    const spk = smooth((x) => speakingAt(who, x), t, .3);
    // Kopf: beim Sprechen lebhaft, beim Zuhoeren gelegentlich nicken
    const other = who === "A" ? "B" : "A";
    const listen = smooth((x) => speakingAt(other, x), t, .4);
    const nod = listen * Math.max(0, Math.sin(t * 4.2 + (who === "A" ? 0 : 2))) * Math.max(0, Math.sin(t * 0.9));
    // Betonung: Kopf nickt mit den offenen Silben mit. Schnell (0,08 s) minus langsam (0,25 s)
    // geglaettete Mundoeffnung = kleiner Impuls bei neuen Silben, aber ohne Sprung von Bild zu Bild.
    const openOf = (x) => OPEN[mouthAt(who, x)] || 0;
    const open = smooth(openOf, t, .08), openS = smooth(openOf, t, .25);
    const accent = open - openS;
    const idleTilt = idleNoise(t * .13 + (who === "A" ? 3 : 7)) * 2.2;
    const rot = lerp(inw * 1.5 + Math.sin(t * 0.8) * 1.2, Math.sin(t * 2.3) * 1.8 + inw * 2, spk) + accent * 3 + idleTilt;
    const hy = breath * 2.5 + nod * 9 + openS * 6 - accent * 3 + g.gy * 6;
    el.querySelector(".head").setAttribute("transform", "rotate(" + rot.toFixed(2) + " 0 -30) translate(" + (g.turn * 6).toFixed(1) + "," + hy.toFixed(1) + ")");
    el.querySelector(".feat").setAttribute("transform", "translate(" + (g.turn * 16).toFixed(1) + "," + (g.gy * 6).toFixed(1) + ")");
    const fh = el.querySelector(".fronthair");
    if (fh) fh.setAttribute("transform", "translate(" + (g.turn * 7).toFixed(1) + ",0)");
    const ears = el.querySelector(".ears");
    if (ears) ears.setAttribute("transform", "translate(" + (-g.turn * 5).toFixed(1) + ",0)");
    // Augenbrauen: Staunen am Zeilenanfang (Fragen), sonst mit der Stimme
    const i = lineAt(t), l = LINES[i], lt = t - l.start;
    const surprise = l.who === who && (l.gesture === "wait" || l.gesture === "ask" || l.gesture === "cheer") ? clamp(lt / .15) * clamp((1.4 - lt) / .4) : 0;
    const think = smooth((x) => { const j = lineAt(x); return LINES[j].who === who && LINES[j].gesture === "think" ? 1 : 0; }, t, .3);
    const pwB = smooth(popW, t, .25);
    const by = -surprise * 12 - open * 4 - pwB * 5;
    el.querySelector(".brows").setAttribute("transform", "translate(0," + by.toFixed(1) + ") rotate(" + (inw * -4 * think).toFixed(2) + " 0 -200)");
    const s = blinkAt(who, t) * (1 + surprise * .12);
    eyes[who].forEach((e) => {
      const cx = +e.dataset.cx, cy = +e.dataset.cy;
      e.setAttribute("transform", "translate(" + cx + "," + cy + ") scale(1," + s.toFixed(3) + ") translate(" + -cx + "," + -cy + ")");
      e.querySelector(".iris").setAttribute("transform", "translate(" + (g.gx * 8).toFixed(1) + "," + (g.gy * 7).toFixed(1) + ")");
    });
    // Mundform: neue Form blendet in MOUTH_XF ueber die alte (statt hart umzuschalten)
    const since = t - mc.from, prevM = since < MOUTH_XF ? mouthAt(who, mc.from - 0.001) : m;
    const xf = clamp(since / MOUTH_XF);
    mouthEls[who].forEach((mm) => {
      const k = mm.dataset.m;
      const op = k === m ? (prevM === m ? 1 : .5 + .5 * xf) : k === prevM ? .5 * (1 - xf) : 0;
      mm.style.display = op > 0.01 ? "" : "none";
      mm.style.opacity = op >= 1 ? "" : op.toFixed(2);
    });
    // Schultern (mit dem Oberkoerper gedreht) -> Arme
    const rad = lean * Math.PI / 180, sw = who === "A" ? 122 : 136;
    const sh = (sx) => { const lx = sx, ly = 70 - 300; return { x: X + lx * Math.cos(rad) - ly * Math.sin(rad), y: Y + 300 + lx * Math.sin(rad) + ly * Math.cos(rad) + breath * 1.6 }; };
    // Hand folgt dem Ziel mit leichter Verzoegerung (Nachschwingen statt Robotergriff)
    const tgt = (k, x) => ({ x: smooth((y) => handTargets(who, y)[k].x, x, .2), y: smooth((y) => handTargets(who, y)[k].y, x, .2) });
    const [tin, tout] = [tgt(0, t), tgt(1, t)];
    // Ellbogenseite ueber 0,25 s glaetten (Schulter dafuer ohne Neigung/Atmen, das aendert die Seite nicht)
    const S0 = [{ x: X + inw * sw, y: Y + 70 }, { x: X - inw * sw, y: Y + 70 }];
    const elbowSide = (k) => smooth((x) => ik(S0[k], tgt(k, x), 128, 138, X).pref, t, .25);
    const poses = handPoses(who, t);
    return armSvg(who, sh(inw * sw), tin, X, poses[0], elbowSide(0)) + armSvg(who, sh(-inw * sw), tout, X, poses[1], elbowSide(1));
  }

  // --- Karten auf dem Tisch ---
  const tcs = [...document.querySelectorAll(".tc")];
  function tableFrame(t) {
    const i = lineAt(t), l = LINES[i], lt = t - l.start;
    tcs.forEach((el, k) => {
      const pl = PLAYS.find((p) => p.card === k);
      const sl = SLOTS[k];
      if (!pl || t < pl.at - 0.36) { el.setAttribute("opacity", "0"); return; }
      const p = clamp((t - (pl.at - 0.36)) / 0.36), e = easeOut(p);
      const fx = POS.B.x - 190, fy = 1140;
      const x = lerp(fx, sl.x, e), y = lerp(fy, sl.y, e) - Math.sin(Math.PI * p) * 90;
      const r = lerp(-25, sl.r, e), sc = lerp(1.2, 1, e) * (p >= 1 ? 1 + .06 * Math.exp(-(t - pl.at) * 12) : 1);
      const glowOn = l.glow && l.glow.includes(k) && l.pop == null;
      const lift = glowOn ? clamp(lt / .2) * clamp((l.dur - lt) / .2) : 0;
      // Karte "hebt ab" (sie fliegt gross nach oben) und liegt wieder da, wenn sie zurueckgeflogen ist
      const popped = l.pop === k ? clamp((lt - .05) / .12) * clamp((l.dur - lt) / .2) : 0;
      el.setAttribute("opacity", String(clamp(p * 5) * (1 - popped * .85)));
      el.setAttribute("transform", "translate(" + x.toFixed(1) + "," + (y - lift * 14).toFixed(1) + ") rotate(" + r.toFixed(2) + ") scale(" + (sc * (1 + lift * .14)).toFixed(3) + ")");
      el.querySelector(".glow").setAttribute("opacity", String(lift));
    });
  }

  // --- Ueberschriften ---
  const headEls = [...document.querySelectorAll(".hd")];
  const loopLine = LINES.find((l) => l.glow && l.glow.length), resLine = LINES.find((l) => l.head === "result");
  const LOOP_A = loopLine ? loopLine.start : 0, LOOP_Z = resLine ? resLine.start + .35 : TOTAL;
  function headsFrame(t) {
    const i = lineAt(t), l = LINES[i];
    let hi = -1;
    if (l.pop == null) for (let k = i; k >= 0; k--) { if (LINES[k].pop != null) break; if (LINES[k].head) { hi = k; break; } }
    // die vorige Ueberschrift blendet in 0,12 s aus, waehrend die neue aufpoppt (statt hartem Schnitt)
    let prev = -1;
    if (hi > 0 && t - LINES[hi].start < .12) for (let k = hi - 1; k >= 0; k--) { if (LINES[k].pop != null) break; if (LINES[k].head) { prev = k; break; } }
    headEls.forEach((el) => {
      const k = +el.dataset.h;
      if (k === prev) { el.style.opacity = String(1 - clamp((t - LINES[hi].start) / .12)); el.style.transform = "scale(1)"; return; }
      if (k !== hi) { el.style.opacity = "0"; return; }
      const lt = t - LINES[k].start;
      // vor einer grossen Karte ausblenden (0,2 s bis Zeilenende), auch wenn die Ueberschrift zu einer frueheren Zeile gehoert
      const nextPop = LINES[i + 1] && LINES[i + 1].pop != null;
      const out = nextPop ? clamp((LINES[i].start + LINES[i].dur - t) / .2) : 1;
      el.style.opacity = String(clamp(lt / .12) * out);
      const sc = .7 + .3 * easeOutBack(clamp(lt / .4));
      el.style.transform = "scale(" + sc.toFixed(3) + ")";
      const inf = el.querySelector(".inf");
      if (inf) { const d = lt - .35; inf.style.opacity = d < 0 ? "0" : "1"; inf.style.transform = d < 0 ? "scale(2.5)" : "scale(" + (1 + 1.2 * Math.exp(-d * 9)).toFixed(3) + ") rotate(" + (Math.sin(t * 1.3) * 3).toFixed(2) + "deg)"; }
      const ctr = el.querySelector(".ctr");
      if (ctr) { const p = clamp((t - LOOP_A) / Math.max(1, LOOP_Z - LOOP_A)); const v = String(Math.floor(Math.pow(p, 2.2) * 40) + 1); if (ctr.textContent !== v) ctr.textContent = v; }
      const burst = el.querySelector(".burst");
      if (burst) { const d = lt - .35; burst.style.opacity = d < 0 ? "0" : String(.55 * Math.exp(-d * 2.2)); burst.style.transform = "scale(" + (.4 + 1.2 * easeOut(clamp(d / .6))) + ") rotate(" + d * 25 + "deg)"; }
    });
  }

  // --- Untertitel ---
  const subEl = document.getElementById("sub"), subTxt = subEl.querySelector(".txt"), tailEl = subEl.querySelector(".tail");
  const chunked = LINES.map((l) => {
    // gleich lange Stuecke (hoechstens ~50 Zeichen = 2 Zeilen), bevorzugt nach Satzzeichen
    const words = l.cap.split(/\\s+/).filter(Boolean), chunks = [];
    const len = words.join(" ").length, nCh = Math.max(1, Math.ceil(len / 50)), target = len / nCh;
    let cur = [];
    words.forEach((w, k) => {
      cur.push(w);
      const cl = cur.join(" ").length, left = words.slice(k + 1).join(" ").length;
      if (left > 0 && chunks.length < nCh - 1 && (cl >= target - 4 || (/[.,?!]$/.test(w) && cl >= target * .6 && left <= 50))) { chunks.push(cur); cur = []; }
    });
    if (cur.length) chunks.push(cur);
    const totalC = words.reduce((n, w) => n + w.length + 1, 0) || 1;
    const span = l.voice > 0 ? l.voice : l.dur - .3;
    let at = l.start + .1;
    return chunks.map((ws) => ws.map((w) => { const a = at; at += span * (w.length + 1) / totalC; return { w, a, z: at }; }));
  });
  let lastSub = "";
  function subFrame(t) {
    const i = lineAt(t), l = LINES[i], lt = t - l.start;
    const ch = chunked[i];
    let c = ch.findIndex((ws) => t < ws[ws.length - 1].z);
    if (c < 0) c = ch.length - 1;
    const ws = ch[c] || [];
    const html = ws.map((x) => '<span class="w' + (t >= x.a ? " on" : "") + (t >= x.a && t < x.z ? " now" : "") + '">' + x.w.replace(/[<&]/g, "") + "</span>").join(" ");
    if (html !== lastSub) { subTxt.innerHTML = html; lastSub = html; }
    const col = l.who === "A" ? PAL.A.shirtDark : PAL.B.shirtDark;
    subEl.style.setProperty("--sp", col);
    subEl.style.borderColor = OUT;
    subEl.style.opacity = "1";
    // kleiner Hupfer, wenn die andere Figur zu sprechen beginnt
    const turnStart = i > 0 && LINES[i - 1].who !== l.who ? lt : 9;
    const pop = i === 0 ? .9 + .1 * easeOutBack(clamp(lt / .25)) : 1 - .06 * Math.exp(-turnStart * 14) * (turnStart < .5 ? 1 : 0);
    subEl.style.transform = "scale(" + pop.toFixed(3) + ")";
    // Spitze zeigt auf die sprechende Figur (Bildschirmkoordinaten)
    const sp = camPoint(POS[l.who].x, 1000, t);
    tailEl.style.left = Math.max(30, Math.min(908, sp.x - 56 - 30)) + "px";
    subEl.style.boxShadow = "0 14px 0 rgba(0,0,0,.28), inset 0 -10px 0 " + (l.who === "A" ? PAL.A.shirt : PAL.B.shirt) + "55";
  }

  // --- Kamera ---
  const camEl = document.getElementById("cam");
  function camState(t) {
    const pw = smooth(popW, t, .3);
    const i = lineAt(t);
    const bias = smooth((x) => (LINES[lineAt(x)].who === "A" ? 22 : -22), t, .5) * (1 - pw);
    const s = (1 - .3 * pw) * (1 + .012 * Math.sin(t * .37));
    let sx = Math.sin(t * .9) * 4 + bias, sy = Math.cos(t * .7) * 3;
    // Aufprall beim Ergebnis
    LINES.forEach((l) => { if (l.head === "result") { const d = t - l.start - .35; if (d > 0 && d < .5) { const a = 22 * Math.exp(-d * 9); sx += Math.sin(d * SHAKE_X) * a; sy += Math.sin(d * SHAKE_Y) * a * .7; } } });
    // Hook: kurzer Push-in
    let punch = 1 + .05 * (1 - easeOut(clamp(t / .5)));
    // Schluesselmomente: langsamer Push-in beim Ergebnis und bei der Schlussfrage
    const l = LINES[i], lt = t - l.start;
    if (l.head === "result") punch *= 1 + .035 * easeInOut(clamp((lt - .3) / 1.2));
    if (i === LINES.length - 1) punch *= 1 + .03 * easeInOut(clamp(lt / Math.max(1, l.dur)));
    return { s: s * punch, sx, sy };
  }
  function camPoint(x, y, t) { const c = camState(t); return { x: 540 + (x - 540) * c.s + c.sx, y: 1500 + (y - 1500) * c.s + c.sy }; }

  const popSecs = [...document.querySelectorAll(".pop")];
  window.renderAt = (t) => {
    const c = camState(t);
    camEl.style.transform = "translate(" + c.sx.toFixed(1) + "px," + c.sy.toFixed(1) + "px) scale(" + c.s.toFixed(4) + ")";
    armsEl.innerHTML = charFrame("A", t) + charFrame("B", t);
    tableFrame(t);
    headsFrame(t);
    popSecs.forEach((sec) => {
      const l = LINES[+sec.dataset.line], lt = t - l.start;
      if (lt < 0 || lt > l.dur) { sec.style.opacity = "0"; return; }
      // Karte kommt vom Tisch hoch und fliegt am Ende dorthin zurueck (statt ein-/auszublenden)
      const sl = SLOTS[+sec.dataset.card], sp = camPoint(sl.x, sl.y, t);
      const qIn = 1 - easeOut(clamp(lt / .32)), qOut = easeInOut(clamp((lt - (l.dur - .4)) / .4));
      const q = Math.max(qIn, qOut);
      sec.style.transformOrigin = "540px 800px";
      sec.style.transform = "translate(" + f1((sp.x - 540) * q) + "px," + f1((sp.y - 682) * q) + "px) scale(" + (1 - .84 * q).toFixed(3) + ") rotate(" + f1(sl.r * q) + "deg)";
      sec.style.opacity = String(1 - Math.pow(qOut, 4));
      if (sec.classList.contains("stopx")) stopFrame(sec, lt); else pieceFrame(sec, lt, l.dur);
    });
    ambientFrame(t);
    subFrame(t);
  };

  // --- How to stop it: Markierung rastet auf der Karte ein (Ruck + rote Toenung), Antworten gleiten rein ---
  function stopFrame(sec, lt) {
    const L = STOP.LOCK, p = clamp((lt - (L - .28)) / .28), e = easeOut(p), d = lt - L;
    const mk = sec.querySelector(".xh, .sbadge");
    const pulse = d > 0 ? 1 + .04 * Math.sin(d * 6) : 1;
    mk.style.opacity = String(p);
    mk.style.transform = "scale(" + (lerp(2.4, 1, e) * pulse).toFixed(3) + ") rotate(" + ((1 - e) * 90).toFixed(1) + "deg)";
    const shake = d > 0 ? Math.sin(d * SHAKE_X) * 12 * Math.exp(-d * 8) : 0;
    sec.querySelector(".scw").style.transform = "translateX(" + shake.toFixed(1) + "px) rotate(" + (-2 + shake * .15).toFixed(2) + "deg)";
    sec.querySelector(".red").style.opacity = d > 0 ? (.18 + .4 * Math.exp(-d * 4)).toFixed(3) : "0";
    sec.querySelector(".schip").style.transform = "translateX(-50%) scale(" + (1 + .25 * (1 - easeOut(clamp(lt / .35)))).toFixed(3) + ")";
    sec.querySelectorAll(".srow").forEach((r, k) => {
      const q = easeOut(clamp((lt - (STOP.ROW + k * STOP.ROW_GAP)) / .3));
      r.style.opacity = String(q);
      r.style.transform = "translateX(" + ((1 - q) * 90).toFixed(1) + "px)";
    });
  }

  // --- Stimmung: Lampe flackert kaum merklich, Staub schwebt im Lichtkegel ---
  const lampEl = document.getElementById("lampglow"), dustEl = document.getElementById("dust");
  const DUST = Array.from({ length: 16 }, (_, k) => ({ x: 200 + hsh(k) * 680, y0: hsh(k + 50) * 520, sp: 9 + hsh(k + 9) * 14, r: 2 + hsh(k + 3) * 2.6, ph: hsh(k + 7) * 6 }));
  function ambientFrame(t) {
    lampEl.setAttribute("opacity", (.93 + .05 * Math.sin(t * 1.7) + .02 * Math.sin(t * 11.3) * Math.sin(t * 2.9)).toFixed(3));
    dustEl.innerHTML = DUST.map((d) => {
      const y = 1000 - ((d.y0 + t * d.sp) % 520), x = d.x + Math.sin(t * .4 + d.ph) * 24;
      const a = Math.sin(Math.PI * ((1000 - y) / 520)) * .5;
      return '<circle cx="' + f1(x) + '" cy="' + f1(y) + '" r="' + d.r.toFixed(1) + '" fill="#ffe2b0" opacity="' + a.toFixed(2) + '"/>';
    }).join("");
  }
  window.assetsReady = async () => { await detailReady(); };
</script></body></html>`;
}
