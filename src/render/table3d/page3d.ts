import { escapeHtml } from "../components";
import { FONT_STACK, MANA_CIRCLE_COLORS } from "../theme";
import { ColorCode } from "../../types";
import { manaToWords } from "../reel";
import { CardInfo } from "../detailKit";
import { Headline, StopInfo, StopRow, TableScript } from "../table/dialogue";
import { MouthCue } from "../table/voices";
import { Shot } from "./camera";
import { DEAL_FLIGHT, POP3, STOP3, TimedLine3 } from "./timing";

/**
 * Seite des 3D-Tisch-Reels. Die Szene (three.js, assets/table3d/js/*.js) rendert in ein
 * WebGL-Canvas (RENDER_W x RENDER_H, per CSS auf 1080x1920 skaliert); Ueberschriften,
 * Sprechblase und "How to stop it"-Zeilen sind HTML darueber (gestochen scharf in 1080p,
 * gleiche Bildsprache wie das 2D-Tisch-Reel). Alles ist eine reine Funktion der Zeit:
 * window.renderAt(t), vorher einmal await window.assetsReady().
 *
 * Die Seite wird von einem lokalen HTTP-Server ausgeliefert (server3d.ts), weil three.js
 * als ES-Modul geladen wird: "/" = diese Seite, "/a/..." = assets/table3d, "/card/i" = Kartenbild i.
 */

export const RENDER_W = 720;
export const RENDER_H = 1280;

const FONT = FONT_STACK.replace(/"/g, "'");
const OUTLINE = "#2a1a22";
/** Sprecherfarben (Kleidung der Figuren): A = Waldlaeuferin (gruen/gold), B = Magier (manablau) */
export const SPEAKER = { A: { main: "#3E9B57", dark: "#1F6B3A" }, B: { main: "#3A6FD0", dark: "#1F4A9A" } };

const KIND_ICON: Record<StopRow["kind"], string> = {
  removal: `<circle cx="50" cy="50" r="30" fill="none" stroke-width="9"/><circle cx="50" cy="50" r="6"/><path d="M50 6v22M50 72v22M6 50h22M72 50h22" stroke-width="9"/>`,
  graveyard: `<path d="M26 88V44a24 24 0 0 1 48 0v44z" fill="none" stroke-width="8"/><path d="M38 52h24M50 40v26" stroke-width="7"/><path d="M14 88h72" stroke-width="8"/>`,
  counter: `<circle cx="50" cy="50" r="36" fill="none" stroke-width="10"/><path d="M25 75L75 25" stroke-width="10"/>`,
  stax: `<rect x="22" y="46" width="56" height="42" rx="8"/><path d="M34 46V34a16 16 0 0 1 32 0v12" fill="none" stroke-width="9"/>`,
  timing: `<path d="M50 8l34 12v24c0 22-15 38-34 48C31 82 16 66 16 44V20z" fill="none" stroke-width="8"/><path d="M50 30v24M50 66v4" stroke-width="9"/>`,
  lifegain: `<path d="M50 84L18 52a18 18 0 0 1 32-24 18 18 0 0 1 32 24z" fill="none" stroke-width="8"/><path d="M20 80L80 20" stroke-width="9"/>`,
  other: `<circle cx="50" cy="50" r="36" fill="none" stroke-width="9"/><path d="M50 28v28M50 66v6" stroke-width="10"/>`,
};
const kindSvg = (k: StopRow["kind"]) =>
  `<svg viewBox="0 0 100 100" fill="currentColor" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${KIND_ICON[k] ?? KIND_ICON.other}</svg>`;

function headlineHtml(h: Headline, i: number): string {
  const chip = h.chip ? `<div class="hchip">${escapeHtml(h.chip)}</div>` : "";
  if (h.kind === "loop") return `<div class="hd k-loop" data-h="${i}">${chip}<div class="lbig"><span class="lbl2">LOOPS</span><span class="ctr">1</span></div></div>`;
  if (h.kind === "result")
    return `<div class="hd k-result" data-h="${i}"><div class="burst"></div>${h.big ? `<div class="inf">∞</div>` : `<div class="hchip">RESULT</div>`}<div class="hlines">${(h.lines ?? [])
      .slice(0, 2)
      .map((l) => `<div class="hl1"><span class="fit1" data-max="48" data-min="28">${escapeHtml(l)}</span></div>`)
      .join("")}</div></div>`;
  const big = h.big ? `<div class="hbig fit" data-max="116" data-min="48"><div>${escapeHtml(h.big).replace(/\n/g, "<br>")}</div></div>` : "";
  const lines = h.lines?.length
    ? `<div class="hlines">${h.lines
        .map((l) => `<div class="hl1"><span class="ck">${h.kind === "plan" ? "›" : "✓"}</span><span class="fit1" data-max="44" data-min="26">${escapeHtml(l)}</span></div>`)
        .join("")}</div>`
    : "";
  return `<div class="hd k-${h.kind}" data-h="${i}">${chip}${big}${lines}</div>`;
}

function stopHtml(i: number, st: StopInfo): string {
  const rows = st.rows
    .map(
      (r, k) =>
        `<div class="srow${k === 0 ? " best" : ""}" data-k="${k}"><span class="sk">${kindSvg(r.kind)}</span><span class="stx"><b>${escapeHtml(r.answer)}</b>${
          r.when ? `<i>${escapeHtml(r.when)}</i>` : ""
        }${r.sub ? `<small>${escapeHtml(r.sub)}</small>` : ""}</span></div>`
    )
    .join("");
  return `<section class="stopx" data-line="${i}"><div class="schip">HOW TO STOP IT</div><div class="srows">${rows}</div></section>`;
}

/** Untertitel: Woerter mit Sprechzeiten, in Stuecke von hoechstens ~2 Zeilen geteilt */
function captionChunks(l: TimedLine3): { w: string; a: number; z: number }[][] {
  const words = manaToWords(l.say).split(/\s+/).filter(Boolean);
  const len = words.join(" ").length;
  const nCh = Math.max(1, Math.ceil(len / 46));
  const target = len / nCh;
  const chunks: string[][] = [];
  let cur: string[] = [];
  words.forEach((w, k) => {
    cur.push(w);
    const cl = cur.join(" ").length;
    const left = words.slice(k + 1).join(" ").length;
    if (left > 0 && chunks.length < nCh - 1 && (cl >= target - 4 || (/[.,?!]$/.test(w) && cl >= target * 0.6 && left <= 46))) {
      chunks.push(cur);
      cur = [];
    }
  });
  if (cur.length) chunks.push(cur);
  const totalC = words.reduce((n, w) => n + w.length + 1, 0) || 1;
  const span = l.voice > 0 ? l.voice : l.dur - 0.3;
  let at = l.start + 0.1;
  return chunks.map((ws) =>
    ws.map((w) => {
      const a = at;
      at += (span * (w.length + 1)) / totalC;
      return { w, a: +a.toFixed(3), z: +at.toFixed(3) };
    })
  );
}

export interface Page3dInput {
  script: TableScript;
  lines: TimedLine3[];
  total: number;
  mouths: MouthCue[][];
  infos: CardInfo[];
  plays: { card: number; at: number }[];
  shots: Shot[];
}

export function table3dPageHtml(o: Page3dInput): string {
  const { script: s, lines, total, mouths, infos, plays, shots } = o;
  const colors = s.colors.filter((x) => "WUBRG".includes(x)) as ColorCode[];
  const accent = colors.length ? MANA_CIRCLE_COLORS[colors[0]] : "#F8E7B9";
  const hi = "#FFD84A";
  // Stimme startet 0,1 s nach Zeilenbeginn (wie beim Mischen in renderTable3dVideo)
  const mouthAbs = lines.map((l, i) => (mouths[i] ?? []).map((c) => [+(l.start + 0.1 + c.start).toFixed(3), +(l.start + 0.1 + c.end).toFixed(3), c.value]));
  const spec = {
    W: RENDER_W,
    H: RENDER_H,
    total,
    accent,
    hi,
    colors,
    speaker: SPEAKER,
    POP3,
    STOP3,
    DEAL_FLIGHT,
    lines: lines.map((l) => ({
      who: l.who,
      start: l.start,
      dur: l.dur,
      voice: l.voice,
      pop: l.pop ?? null,
      glow: l.glow ?? [],
      gesture: l.gesture ?? null,
      head: l.headline ? l.headline.kind : null,
      ask: /\?\s*$/.test(l.say),
      stop: l.stop ? { kind: l.stop.kind, crosshair: l.stop.crosshair, rows: l.stop.rows.length } : null,
      fin: !!l.finisher,
    })),
    // Siegkarten (+ WIN CON): liegen nicht in der Combo-Reihe, sondern quer davor
    finCards: [...new Set(lines.flatMap((l) => (l.finisher ? [l.finisher.card] : [])))],
    caps: lines.map(captionChunks),
    mouth: mouthAbs,
    plays,
    shots,
    // Kartenbild + Textmarker (OCR-Zeilen aus detailKit.cardInfo, Kartenbruchteile)
    cards: s.cards.map((c, i) => ({ name: c.name, src: `/card/${i}`, ok: !!infos[i]?.src, marks: infos[i]?.marks ?? [], box: infos[i]?.box ?? { y0: 0.62, y1: 0.92 }, dark: !!infos[i]?.dark, focus: infos[i]?.focus ?? null })),
  };
  const heads = lines.map((l) => l.headline ?? null);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1080px; height: 1920px; overflow: hidden; background: #120c18; color: #fff; font-family: ${FONT}; }
  canvas#gl { position: absolute; left: 0; top: 0; width: 1080px; height: 1920px; display: block; }
  #vig { position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse 85% 70% at 50% 48%, rgba(0,0,0,0) 58%, rgba(8,4,18,.5) 100%); }
  .hd { position: absolute; left: 50px; right: 50px; top: 150px; height: 340px; opacity: 0; display: flex; flex-direction: column; align-items: center; gap: 14px; transform-origin: 50% 30%; }
  .hchip { flex: none; white-space: nowrap; font-size: 36px; font-weight: 900; letter-spacing: 3px; padding: 10px 26px; border-radius: 14px; background: rgba(10,6,18,.72); border: 4px solid ${accent}; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
  .hbig { flex: 1; width: 100%; display: flex; align-items: center; justify-content: center; text-align: center; font-weight: 900; line-height: .98; letter-spacing: -1px;
          color: #fff; -webkit-text-stroke: 12px #1a1222; paint-order: stroke fill; text-shadow: 0 10px 40px rgba(0,0,0,.6); overflow: hidden; }
  .k-hook .hbig, .k-cta .hbig, .k-deck .hbig { color: ${hi}; }
  .k-stop .hbig { color: #FF6B5E; }
  .hlines { width: 100%; display: flex; flex-direction: column; gap: 12px; }
  .hl1 { display: flex; align-items: center; gap: 18px; padding: 12px 22px; border-radius: 18px; background: rgba(14,10,24,.8); border: 3px solid rgba(255,255,255,.16); box-shadow: 0 8px 24px rgba(0,0,0,.3); }
  .hl1 .ck { flex: none; width: 56px; height: 56px; border-radius: 50%; background: ${hi}; color: #111; font-size: 38px; font-weight: 900; display: flex; align-items: center; justify-content: center; }
  .hl1 .fit1 { display: block; flex: 1; height: 56px; line-height: 56px; white-space: nowrap; overflow: hidden; font-weight: 800; }
  .lbig { display: flex; align-items: baseline; gap: 24px; font-weight: 900; color: ${hi}; -webkit-text-stroke: 12px #1a1222; paint-order: stroke fill; }
  .lbig .lbl2 { font-size: 64px; color: #fff; letter-spacing: 4px; }
  .lbig .ctr { font-size: 170px; line-height: 1; font-variant-numeric: tabular-nums; min-width: 2ch; }
  .inf { font-size: 230px; line-height: .72; font-weight: 900; color: ${hi}; -webkit-text-stroke: 12px #1a1222; paint-order: stroke fill; text-shadow: 0 0 60px rgba(255,200,80,.55); }
  .k-result .hlines { gap: 8px; }
  .k-result .hl1 { justify-content: center; padding: 6px 22px; }
  .k-result .hl1 .fit1 { flex: none; max-width: 860px; height: 52px; line-height: 52px; color: ${hi}; }
  .burst { position: absolute; left: 50%; top: 120px; width: 1300px; height: 1300px; margin: -650px 0 0 -650px; border-radius: 50%; opacity: 0; z-index: -1;
           background: repeating-conic-gradient(from 0deg, ${hi}99 0deg 7deg, transparent 7deg 20deg);
           -webkit-mask: radial-gradient(circle, transparent 12%, #000 26%, transparent 62%); mask: radial-gradient(circle, transparent 12%, #000 26%, transparent 62%); }
  .finx { position: absolute; left: 0; right: 0; top: 0; height: 300px; opacity: 0; visibility: hidden; }
  .finx .fchip { position: absolute; left: 50%; top: 18px; transform: translateX(-50%); white-space: nowrap; font-size: 40px; font-weight: 900; letter-spacing: 3px; padding: 8px 28px;
                 border-radius: 14px; background: #FFD84A; color: #1a1222; border: 5px solid #1a1222; box-shadow: 0 8px 0 rgba(0,0,0,.3); }
  .finx .fnote { position: absolute; left: 50%; top: 100px; transform: translateX(-50%); white-space: nowrap; font-size: 28px; font-weight: 800; letter-spacing: 1px; padding: 6px 20px;
                 border-radius: 999px; background: rgba(16,10,26,.82); color: #FFE9A8; }
  .stopx { position: absolute; left: 54px; right: 54px; top: 0; height: 1920px; opacity: 0; }
  .stopx .schip { position: absolute; left: 50%; top: 150px; transform: translateX(-50%); white-space: nowrap; font-size: 40px; font-weight: 900; letter-spacing: 3px; padding: 10px 28px;
                  border-radius: 14px; background: #E2463A; color: #fff; border: 5px solid #1a1222; box-shadow: 0 8px 0 rgba(0,0,0,.3); }
  .stopx .srows { position: absolute; left: 0; right: 0; top: 965px; display: flex; flex-direction: column; gap: 12px; }
  .stopx .srow { display: flex; align-items: center; gap: 20px; padding: 14px 22px; border-radius: 22px; background: rgba(16,10,26,.88); border: 4px solid rgba(255,255,255,.14); opacity: 0;
                 box-shadow: 0 10px 30px rgba(0,0,0,.4); }
  .stopx .srow.best { border-color: #FF6B5E; }
  .stopx .sk { flex: none; width: 76px; height: 76px; padding: 12px; border-radius: 50%; background: #E2463A; color: #fff; }
  .stopx .sk svg { width: 100%; height: 100%; display: block; }
  .stopx .srow:not(.best) .sk { background: #5b5270; }
  .stopx .stx { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .stopx .stx b { font-size: 38px; line-height: 1.08; font-weight: 900; }
  .stopx .stx i { font-style: normal; font-size: 26px; font-weight: 900; letter-spacing: 2px; text-transform: uppercase; color: #FFB4AC; }
  .stopx .stx small { font-size: 26px; line-height: 1.18; font-weight: 700; color: #d8d0e6; }
  #sub { position: absolute; left: 56px; right: 56px; top: 1400px; min-height: 120px; padding: 22px 34px; border-radius: 34px; background: #FFFDF6;
         border: 6px solid ${OUTLINE}; box-shadow: 0 14px 0 rgba(0,0,0,.28); color: #241a1a; font-size: 52px; line-height: 1.16; font-weight: 900; text-align: center; opacity: 0; transform-origin: 50% 0; }
  #sub .tail { position: absolute; top: -40px; left: 400px; width: 60px; height: 44px; }
  #sub .w { color: #b9b0a6; }
  #sub .w.on { color: #241a1a; }
  #sub .w.now { color: var(--sp); }
  #hidden { position: absolute; left: -9999px; top: 0; width: 10px; height: 10px; overflow: hidden; }
</style></head><body>
  <div id="vig"></div>
  <div id="heads">${heads.map((h, i) => (h ? headlineHtml(h, i) : "")).join("")}</div>
  <div id="fins">${lines.map((l, i) => (l.finisher ? `<section class="finx" data-line="${i}"><div class="fchip">+ WIN CON</div><div class="fnote">extra card · not part of the combo</div></section>` : "")).join("")}</div>
  <div id="stops">${lines.map((l, i) => (l.stop && l.pop != null ? stopHtml(i, l.stop) : "")).join("")}</div>
  <div id="sub"><svg class="tail" viewBox="0 0 60 44"><path d="M6,44 L30,4 L54,44" fill="#FFFDF6" stroke="${OUTLINE}" stroke-width="6" stroke-linejoin="round"/></svg><div class="txt"></div></div>

<script>
  /** Schrift verkleinern, bis der Text in sein Feld passt (wie detailKit) */
  window.fitAllText = () => document.querySelectorAll(".fit, .fit1").forEach((el) => {
    let fs = +el.dataset.max; const min = +el.dataset.min || 24;
    el.style.fontSize = fs + "px";
    const over = () => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    while (fs > min && over()) { fs -= 2; el.style.fontSize = fs + "px"; }
    // passt eine Zeile (lange Voraussetzung, Plan-Schritt) auch in Mindestgroesse nicht: zweizeilig statt abgeschnitten
    if (over() && el.classList.contains("fit1")) {
      el.style.whiteSpace = "normal"; el.style.lineHeight = "1.08"; el.style.height = "auto"; el.style.overflow = "visible";
      fs = +el.dataset.max; el.style.fontSize = fs + "px";
      const two = () => el.scrollHeight > fs * 1.08 * 2 + 2 || el.scrollWidth > el.clientWidth + 1;
      while (fs > min && two()) { fs -= 2; el.style.fontSize = fs + "px"; }
    }
  });
  window.SPEC = ${JSON.stringify(spec)};
</script>
<script type="importmap">{"imports":{"three":"/a/vendor/three.module.js","three/fxaa":"/a/vendor/FXAAShader.js"}}</script>
<script type="module" src="/a/js/main.js"></script>
</body></html>`;
}
