import * as fs from "fs";
import * as path from "path";
import { config } from "../config";
import { Combo, ComboCard, comboPieceCount as pieceCount, comboRequirementLines as requirementLines } from "../combos/spellbook";
import { scryfall } from "../news/news";
import { escapeHtml } from "./components";
import { FONT_STACK, MANA_CIRCLE_COLORS } from "./theme";
import { ColorCode } from "../types";
import { manaToWords, speakable, synthesizeVoices } from "./reel";
import { Cue } from "./sound";
import { activatedEffect, asYouClause, end, lcFirst, startsWithVerb } from "../skills/narration";
import { LAND, STYLE_HTML, STYLE_JS, styleCss } from "./reelStyle";
import { loadManaFontCss } from "./manaFont";
import { comboScript, NUM, renderComboVideo, resultShort, timeBeats, trimClause } from "./comboReel";
import { abilityGist, abilityHtml, bgHtml, CardInfo, cardImg, cardInfo, cardsJson, DETAIL_JS, detailCss, HL_AT, manaHtml, PANEL_AT, progHtml, srcJson, ZOOM_AT, ZOOM_DUR, HL_DUR } from "./detailKit";

/**
 * Combo-Reel im "detail"-Stil (Test, Einstellung comboReelStyle = "detail").
 * Geht tiefer in die Karten als der klassische Stil:
 *
 *   HOOK (Ergebnis gross + Karten schlagen ein, < 1,5 s)
 *   -> je Karte: ganze Karte, dann Kamerafahrt in den Textkasten, die relevante
 *      Faehigkeit wird Zeile fuer Zeile wie mit Textmarker markiert, darunter gross
 *      neu gesetzt (Kosten als Mana-Symbole)
 *   -> DU BRAUCHST AUSSERDEM (Voraussetzungen, falls vorhanden)
 *   -> THE LOOP: alle Karten im Kreis, Schritt fuer Schritt, Zaehler laufen hoch
 *   -> RESULT (Zaehler springen auf unendlich) -> Frage + Preis
 *
 * Die Zeilen der Faehigkeit werden im Kartenbild gesucht (Canvas-Pixelanalyse im
 * Browser: Textkasten = heller Bereich, Textzeilen = dunkle Pixelreihen, Absaetze
 * per Zeilenabstand oder Zeichenzahl). Klappt das nicht (z. B. dunkler Textkasten),
 * zoomt die Kamera nur auf den ganzen Textkasten, ohne Markierung.
 */

const W = 1080;
const H = 1920;
const FONT = FONT_STACK.replace(/"/g, "'");

// --- Voraussetzungen / Anzahl Teile (aus spellbook.ts) -----------------------
const comboRequirementLines = (c: Combo): string[] => requirementLines(c, { max: 4 });
/** benannte Karten + frei waehlbare Teile (Vorlagen), siehe spellbook.ts */
const comboPieceCount = (c: Combo): number => pieceCount(c).total;
/** Chip im Hook: "3-CARD COMBO" bzw. "2-CARD COMBO + SETUP", wenn noch etwas liegen muss */
const comboChip = (c: Combo): string => `${comboPieceCount(c)}-CARD COMBO${requirementLines(c).length ? " + SETUP" : ""}`;

const INF_AT = 1.3; // Ergebnis: Zaehler springen auf unendlich
const SLAM_AT = [0.0, 0.3, 0.6]; // Hook: Karten schlagen ein

type Kind = "hook" | "piece" | "needs" | "step" | "result" | "cta";
interface DBeat {
  kind: Kind;
  base: number;
  say: string;
  card?: number;
  step?: number;
  text?: string;
}
type TBeat = DBeat & { start: number; dur: number; voiceSec: number };

/** die gezeigten (markierten) Faehigkeiten einer Combo-Karte */
const shown = (k: ComboCard) => (k.keyAbilities ?? (k.keyText ?? "").split("\n")).map((a) => a.trim()).filter(Boolean).slice(0, 2);

/** Ergebnisse nach Griffigkeit: Sieg, Schaden, Mana, Tokens, Karten ... ("near-infinite" zaehlt weniger) */
const RANK = [/win the game/i, /damage/i, /\bmana\b/i, /tokens?\b/i, /card draw/i, /mill/i, /lifegain|lifeloss/i];
const score = (r: string) => {
  const k = RANK.findIndex((re) => re.test(r));
  return (k < 0 ? RANK.length : k) * 100 + (/^near-/i.test(r) ? 1000 : 0) + r.length;
};
const byRank = (rs: string[]) => [...rs].sort((a, b) => score(a) - score(b));

/** Ergebnis als Zaehler-Beschriftung: "Infinite colorless mana" -> "colorless mana" */
function counterLabels(c: Combo): string[] {
  return byRank(c.results.filter((r) => /^infinite\s/i.test(r)))
    .map((r) => r.replace(/^infinite\s+/i, ""))
    .filter((r) => r.length <= 22)
    .slice(0, 2);
}

/** Das Ergebnis fuer Hook und Aufloesung: das griffigste, sonst das erste von Spellbook */
function hookResult(c: Combo): string {
  return byRank(c.results.filter((r) => r.length <= 40))[0] ?? resultShort(c).replace(/…$/, "");
}


/**
 * Schritt zum Vorlesen: nur die Handlung bis zum ersten Komma; ist das noch lang,
 * ohne das "by ..."-Ende ("Activate Scepter by paying {2} and tapping it" -> "Activate Scepter").
 */
function stepGist(s: string): string {
  let t = s.trim().replace(/\.$/, "");
  if (t.length > 55) {
    // "When X dies, Y triggers, ..." nicht nach dem Nebensatz abschneiden
    const at = /^(when|whenever|if|as)\b/i.test(t) ? t.indexOf(", ", t.indexOf(", ") + 2) : t.indexOf(", ");
    if (at > 20) t = t.slice(0, at);
  }
  if (t.length > 55) {
    const by = t.indexOf(" by ");
    if (by > 20) t = t.slice(0, by);
  }
  return t.length > 70 ? trimClause(t, 65) : t;
}

/**
 * Sprechtext des Detail-Stils. Bewusst knapp (Ziel ~20-35 s MIT Stimme, Kokoro spricht
 * ~13 Zeichen/s): der volle Kartentext und die vollen Schritte stehen im Bild,
 * gesprochen wird nur der Kern.
 */
export function detailScript(c: Combo): DBeat[] {
  const classic = comboScript(c).beats;
  const n = comboPieceCount(c);
  const res = hookResult(c);
  const infinite = /^(near-)?infinite/i.test(res);
  const lower = lcFirst(res);
  const beats: DBeat[] = [{ kind: "hook", base: 2.2, say: infinite ? `${NUM[n] ?? n} cards, ${lower}.` : `${NUM[n] ?? n} cards that ${trimClause(lower, 60)}.` }];
  // Karten: "Dramatic Reversal untaps ...", "Isochron Scepter: pay {2} and tap it, ..."
  // Beide Faehigkeiten nur, wenn es kurz bleibt, sonst die aktivierte (traegt meist den Loop)
  c.cards.forEach((k, i) => {
    const abil = shown(k);
    const said = (a: string) => {
      const g = end(abilityGist(a, k));
      return /^It /.test(g) ? `${k.shortName} ${g.slice(3)}` : `${k.shortName}: ${lcFirst(g)}`;
    };
    let say = abil.length ? said(abil[0]) : `${k.shortName}.`;
    if (abil.length > 1) {
      const both = `${say} ${end(abilityGist(abil[1], k))}`;
      const act = abil.findIndex((a) => activatedEffect(a));
      say = both.length <= 110 ? both : said(abil[act >= 0 ? act : 0]);
    }
    beats.push({ kind: "piece", card: i, base: 4.2, say });
  });
  const needs = comboRequirementLines(c);
  if (needs.length) {
    // nicht mitten im Manasymbol kuerzen ("at least {3}" -> "at least")
    const t = needs[0].length <= 80 ? needs[0] : trimClause(needs[0], 70);
    beats.push({ kind: "needs", base: 2.2 + Math.min(needs.length, 4) * 0.45, say: /^you\b/i.test(t) ? `Make sure ${lcFirst(t)}.` : `You also need: ${lcFirst(t)}.` });
  }
  const shorten = (s: string) => c.cards.reduce((t, k) => t.split(k.name).join(k.shortName), s);
  const steps = c.steps.slice(0, 5).filter((s) => !/^repeat\.?$/i.test(s.trim())).slice(0, 3);
  classic
    .filter((b) => b.kind === "step")
    .forEach((b) => {
      const s = shorten(steps[b.step!] ?? "");
      const lead = ["First", "Then", "Then"][b.step!] ?? "Then";
      beats.push({ kind: "step", step: b.step, card: b.card, base: 2.6, say: end(`${lead} ${asYouClause(stepGist(s))}`), text: trimClause(s, 150) });
    });
  const repeat = c.steps.some((s) => /^repeat/i.test(s.trim()));
  beats.push({
    kind: "result",
    base: 2.8,
    say: startsWithVerb(lower) ? `${repeat ? "Repeat it to" : "That lets you"} ${lower}.` : `${repeat ? "Repeat it for" : "That gives you"} ${lower}.`,
  });
  beats.push({ kind: "cta", base: 2.6, say: "Would you play this?" });
  return beats;
}

/** Laufende Zaehler (Loop-Durchgaenge) ab Beginn des Loops; gleiche Formel im Browser */
function loopCount(p: number): number {
  return Math.floor(Math.pow(Math.max(0, Math.min(1, p)), 2.2) * 40) + 1;
}

function detailCues(beats: TBeat[], ncards: number): { cues: Cue[]; impacts: [number, number][]; resolveAt: number } {
  const cues: Cue[] = [];
  const impacts: [number, number][] = [];
  let resolveAt = beats[beats.length - 1].start;
  const firstStep = beats.find((b) => b.kind === "step");
  const result = beats.find((b) => b.kind === "result");
  beats.forEach((b, i) => {
    const cont = b.kind === "step" && i > 0 && beats[i - 1].kind === "step";
    if (i > 0 && !cont) cues.push({ at: b.start - 0.22, kind: "whoosh" });
    switch (b.kind) {
      case "hook":
        cues.push({ at: b.start + 0.02, kind: "sparkle", gain: 0.6 });
        for (let k = 0; k < ncards; k++) {
          const at = b.start + (SLAM_AT[k] ?? 0.6) + 0.18;
          cues.push({ at, kind: "thud", gain: 0.9 });
          impacts.push([at, 0.3]);
        }
        break;
      case "piece":
        cues.push({ at: b.start + 0.2, kind: "thud", gain: 0.8 });
        impacts.push([b.start + 0.2, 0.18]);
        cues.push({ at: b.start + ZOOM_AT, kind: "whoosh", gain: 0.6 });
        cues.push({ at: b.start + HL_AT + 0.05, kind: "pop", gain: 0.7 });
        break;
      case "needs":
        for (let k = 0; k < 4; k++) cues.push({ at: b.start + 0.45 + k * 0.45, kind: "pop", gain: 0.55 });
        break;
      case "step":
        cues.push({ at: b.start + 0.05 + LAND, kind: "pop", gain: 0.6 });
        break;
      case "result": {
        const hit = b.start + INF_AT;
        cues.push({ at: hit - 1.4, kind: "riser", dur: 1.4 });
        cues.push({ at: hit, kind: "impact" }, { at: hit + 0.05, kind: "sparkle" });
        impacts.push([hit, 1]);
        resolveAt = hit;
        break;
      }
      case "cta":
        cues.push({ at: b.start + 0.3, kind: "sparkle", gain: 0.7 }, { at: b.start + 0.9, kind: "chime" });
        break;
    }
  });
  // Ticks, wenn der Loop-Zaehler weiterzaehlt (hoechstens alle 0,09 s)
  if (firstStep && result) {
    const a = firstStep.start, z = result.start + INF_AT;
    let last = -1, lastAt = -1;
    for (let t = a; t < z; t += 1 / 30) {
      const v = loopCount((t - a) / (z - a));
      if (v !== last && t - lastAt >= 0.09) {
        cues.push({ at: t, kind: "tick", gain: 0.45 });
        last = v;
        lastAt = t;
      }
    }
  }
  return { cues, impacts, resolveAt };
}

// --- HTML-Bausteine (gemeinsame in detailKit.ts) -----------------------------

/** Kartennamen im Text hervorheben (nach manaHtml, also auf escaptem Text) */
function markNames(html: string, c: Combo): string {
  return c.cards.reduce((t, k) => t.split(escapeHtml(k.shortName)).join(`<b class="nm">${escapeHtml(k.shortName)}</b>`), html);
}

function sceneHtml(b: TBeat, idx: number, beats: TBeat[], c: Combo, accent: string): string {
  const cont = b.kind === "step" && idx > 0 && beats[idx - 1].kind === "step";
  const attrs = `class="beat k-${b.kind}" data-kind="${b.kind}" data-start="${b.start}" data-dur="${b.dur}"${b.card != null ? ` data-card="${b.card}"` : ""}${cont ? ' data-cont="1"' : ""}`;
  const n = c.cards.length;
  const counters = () => {
    const labels = counterLabels(c);
    return `<div class="ctrs">${[...(labels.length ? [] : [`<div class="ctr"><span class="cl">LOOPS</span><span class="cn" data-ctr="1">1</span></div>`]), ...labels.map((l) => `<div class="ctr"><span class="cl">${escapeHtml(l.toUpperCase())}</span><span class="cn" data-ctr="1">1</span></div>`)].join("")}</div>`;
  };
  switch (b.kind) {
    case "hook": {
      const res = hookResult(c);
      const m = res.match(/^((?:near-)?infinite)\s+(.*)$/i);
      const big = m ? `<span class="acc">${escapeHtml(m[1].toUpperCase())}</span><br>${escapeHtml(m[2].toUpperCase())}` : escapeHtml(res.toUpperCase());
      const w = n === 2 ? 500 : 410;
      const dx = n === 2 ? [-235, 235] : [-310, 0, 310];
      const rot = n === 2 ? [-6, 6] : [-9, 0, 9];
      return `<section ${attrs}>
        <div class="chip slam" data-d="-0.12">${comboChip(c)}</div>
        <div class="payoff fit slam" data-d="-0.1" data-max="150" data-min="70"><div>${big}</div></div>
        <div class="hfan">${c.cards
          .map((_, i) => `<div class="hc slam hard" data-d="${SLAM_AT[i] ?? 0.6}" style="--x:${dx[i] ?? 0}px;--r:${rot[i] ?? 0}deg;width:${w}px;margin-left:${-w / 2}px">${cardImg(i, "")}</div>`)
          .join("")}</div>
      </section>`;
    }
    case "piece": {
      const k = c.cards[b.card!];
      const abil = shown(k);
      return `<section ${attrs}>
        <div class="chip anim" data-d="0" data-y="-30">PIECE ${b.card! + 1}/${n}</div>
        <div class="cname fit1 anim" data-d="0.05" data-y="-20" data-max="62" data-min="34">${escapeHtml(k.name)}</div>
        <div class="lens"><div class="cwrap">${cardImg(b.card!, "lensimg")}<div class="spot"></div></div></div>
        <div class="panel fit anim" data-d="${PANEL_AT}" data-y="50" data-max="66" data-min="28">${abil.map(abilityHtml).join("") || `<div class="ab"><div class="eff">${escapeHtml(k.typeLine)}</div></div>`}</div>
      </section>`;
    }
    case "needs": {
      const needs = comboRequirementLines(c);
      const w = n === 2 ? 300 : 250;
      return `<section ${attrs}>
        <div class="chip anim" data-d="0" data-y="-30">YOU ALSO NEED</div>
        <div class="nfan">${c.cards
          .map((_, i) => `<div class="nc anim" data-d="${0.05 + i * 0.08}" data-s="0.7" style="--x:${(i - (n - 1) / 2) * (w + 30)}px;width:${w}px;margin-left:${-w / 2}px">${cardImg(i, "")}</div>`)
          .join("")}<div class="plus anim" data-d="0.3" data-s="0.4">+</div></div>
        <div class="needs">${needs
          .map((x, i) => `<div class="need anim" data-d="${0.45 + i * 0.45}" data-x="-80"><span class="ck">✓</span><span class="nt fit" data-max="50" data-min="30">${manaHtml(x)}</span></div>`)
          .join("")}</div>
      </section>`;
    }
    case "step": {
      const total = beats.filter((x) => x.kind === "step").length;
      const w = n === 2 ? 340 : 270;
      const xs = n === 2 ? [290, 790] : [190, 540, 890];
      return `<section ${attrs}>
        <div class="chip ${cont ? "" : "anim"}" data-d="0" data-y="-30">THE LOOP · STEP ${b.step! + 1}/${total}</div>
        ${counters()}
        <div class="ring">
          <svg class="loop" viewBox="0 0 1080 520" width="1080" height="600" preserveAspectRatio="none">
            <defs><marker id="ah${idx}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${accent}"/></marker></defs>
            <path class="lp" d="M 540 30 A 480 230 0 1 1 539.9 30" fill="none" stroke="${accent}" stroke-opacity=".55" stroke-width="8" stroke-dasharray="26 22"/>
            <path d="M 470 31 L 610 31" stroke="${accent}" stroke-width="8" marker-end="url(#ah${idx})"/>
            <path d="M 610 489 L 470 489" stroke="${accent}" stroke-width="8" marker-end="url(#ah${idx})"/>
            <circle class="dot" r="16" fill="#FFD84A"/>
          </svg>
          ${c.cards
            .map((_, i) => `<div class="rc${b.card == null || b.card === i ? " on" : ""}" style="left:${xs[i] - w / 2}px;width:${w}px">${cardImg(i, "")}</div>`)
            .join("")}
        </div>
        <div class="spanel anim" data-d="0.05" data-y="40"><span class="badge">${b.step! + 1}</span><div class="st fit" data-max="62" data-min="30"><div>${markNames(manaHtml(b.text ?? ""), c)}</div></div></div>
      </section>`;
    }
    case "result":
      return `<section ${attrs}>
        <div class="chip anim" data-d="0" data-y="-30">RESULT</div>
        ${counters()}
        <div class="burst" data-at="${INF_AT}"></div>
        <div class="infbig" data-at="${INF_AT}">∞</div>
        <div class="res anim" data-d="${INF_AT + 0.1}" data-s="0.8">${byRank(c.results.filter((r) => r.length <= 40))
          .slice(0, 3)
          .map((r) => `<div>${escapeHtml(r)}</div>`)
          .join("")}</div>
      </section>`;
    case "cta": {
      const price = c.priceEur != null ? `<div class="pill anim" data-d="0.75" data-s="0.5">Whole combo ≈ €${c.priceEur.toFixed(2)}</div>` : "";
      return `<section ${attrs}>
        <div class="cfan">${c.cards
          .map((_, i) => `<div class="fc anim" data-d="${i * 0.1}" data-s="0.7" style="--x:${(i - (n - 1) / 2) * 250}px;--r:${(i - (n - 1) / 2) * 7}deg">${cardImg(i, "")}</div>`)
          .join("")}</div>
        <h1 class="big anim" data-d="0.2" data-y="40">Would you run this?</h1>
        ${price}
        <div class="sub anim" data-d="1.0" data-y="20">Tell me in the comments · full combo in the first comment</div>
      </section>`;
    }
  }
}

function pageHtml(c: Combo, beats: TBeat[], total: number, impacts: [number, number][], infos: CardInfo[]): string {
  const colors = c.identity.split("").filter((x) => "WUBRG".includes(x)) as ColorCode[];
  const accent = colors.length ? MANA_CIRCLE_COLORS[colors[0]] : "#F8E7B9";
  const hi = "#FFD84A";
  // Hintergrund je Szene: Kunst der gezeigten Karte, sonst der ersten
  const bgOf = (b: TBeat) => c.cards[b.card ?? 0]?.art ?? c.cards[0]?.art ?? "";
  const bgs = [...new Set(beats.map(bgOf))];
  const firstStep = beats.find((b) => b.kind === "step");
  const result = beats.find((b) => b.kind === "result")!;
  const loopA = firstStep ? firstStep.start : result.start;
  const loopZ = result.start + INF_AT;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  ${loadManaFontCss()}
  * { box-sizing: border-box; }
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: #111; color: #fff; font-family: ${FONT}; }
  ${styleCss(accent)}
  ${detailCss(accent, hi)}
  /* Voraussetzungen */
  .nfan { position: absolute; left: 0; right: 0; top: 235px; height: 420px; }
  .nc { position: absolute; left: 50%; top: 0; transform: translateX(var(--x)); }
  .plus { position: absolute; right: 60px; top: 130px; font-size: 140px; font-weight: 900; color: ${hi}; }
  .needs { position: absolute; left: 70px; right: 70px; top: 730px; height: 700px; display: flex; flex-direction: column; justify-content: flex-start; gap: 24px; }
  .need { display: flex; align-items: center; gap: 26px; background: rgba(8,8,14,.72); border-radius: 22px; padding: 22px 28px; border: 3px solid rgba(255,255,255,.12); }
  .need .ck { flex: none; width: 74px; height: 74px; border-radius: 50%; background: ${hi}; color: #111; font-size: 50px; font-weight: 900; display: flex; align-items: center; justify-content: center; }
  .need .nt { display: block; max-height: 190px; overflow: hidden; font-weight: 800; line-height: 1.18; }
  /* Loop */
  .ctrs { position: absolute; left: 40px; right: 40px; top: 215px; display: flex; justify-content: center; gap: 18px; }
  .ctr { display: flex; flex-direction: column; align-items: center; min-width: 260px; padding: 10px 26px; border-radius: 18px; background: rgba(8,8,14,.75); border: 3px solid ${accent}; }
  .ctr .cl { font-size: 26px; font-weight: 900; letter-spacing: 2px; color: rgba(255,255,255,.8); white-space: nowrap; }
  .ctr .cn { font-size: 64px; line-height: 1; font-weight: 900; color: ${hi}; font-variant-numeric: tabular-nums; }
  .ring { position: absolute; left: 0; top: 380px; width: 1080px; height: 600px; }
  .loop { position: absolute; left: 0; top: 0; overflow: visible; }
  .rc { position: absolute; top: 60px; opacity: .42; filter: saturate(.6); transition: none; }
  .rc.on { opacity: 1; filter: none; }
  .rc.on .card { box-shadow: 0 0 0 6px ${hi}, 0 0 60px ${hi}99, 0 40px 100px rgba(0,0,0,.6); }
  .spanel { position: absolute; left: 70px; right: 70px; top: 1030px; height: 380px; display: flex; gap: 24px; align-items: center; background: rgba(8,8,14,.75); border-radius: 26px; padding: 24px 30px; border: 3px solid rgba(255,255,255,.12); }
  .badge { flex: none; width: 96px; height: 96px; border-radius: 50%; background: ${hi}; color: #111; font-size: 60px; font-weight: 900; display: flex; align-items: center; justify-content: center; }
  .st { flex: 1; height: 100%; display: flex; align-items: center; font-weight: 800; line-height: 1.18; overflow: hidden; }
  .nm { color: ${hi}; }
  /* Ergebnis */
  .infbig { position: absolute; left: 0; right: 0; top: 400px; text-align: center; font-size: 380px; line-height: 1; font-weight: 900; color: ${hi}; -webkit-text-stroke: 6px #000; paint-order: stroke fill; opacity: 0; }
  .res { position: absolute; left: 60px; right: 60px; top: 900px; display: grid; gap: 22px; text-align: center; }
  .res div { font-size: 64px; line-height: 1.08; font-weight: 900; text-shadow: 0 8px 40px rgba(0,0,0,.7); }
  .res div:first-child { color: ${hi}; font-size: 80px; }
  /* CTA */
  .cfan { position: absolute; left: 0; right: 0; top: 260px; height: 600px; }
  .fc { position: absolute; left: 50%; top: 0; width: 380px; margin-left: -190px; }
  .big { position: absolute; left: 60px; right: 60px; top: 900px; margin: 0; text-align: center; font-size: 100px; line-height: 1.05; font-weight: 900; text-shadow: 0 8px 40px rgba(0,0,0,.7); }
  .pill { position: absolute; left: 0; right: 0; top: 1150px; margin: 0 auto; width: fit-content; font-size: 58px; font-weight: 900; color: #1F1D18; background: ${hi}; padding: 18px 44px; border-radius: 999px; }
  .sub { position: absolute; left: 80px; right: 80px; top: 1300px; text-align: center; font-size: 40px; font-weight: 700; color: rgba(255,255,255,.88); }
</style></head><body>
  ${bgHtml(bgs)}
  <div id="shade"></div>
  <div id="stage">
    ${beats.map((b, i) => sceneHtml(b, i, beats, c, accent)).join("\n")}
  </div>
  ${STYLE_HTML}
  ${progHtml(beats.map((b) => b.start), total)}
<script>
  const TOTAL = ${total};
  const BEATS = ${JSON.stringify(beats.map((b) => ({ start: b.start, dur: b.dur, cap: manaToWords(b.say), voice: b.voiceSec })))};
  const IMPACTS = ${JSON.stringify(impacts)};
  const BG_OF = ${JSON.stringify(beats.map((b) => bgs.indexOf(bgOf(b))))};
  const CARDS = ${cardsJson(infos)};
  const SRC = ${srcJson(infos)};
  const LOOP_A = ${loopA}, LOOP_Z = ${loopZ};
  const ZOOM_AT = ${ZOOM_AT}, ZOOM_DUR = ${ZOOM_DUR}, HL_AT = ${HL_AT}, HL_DUR = ${HL_DUR}, INF_AT = ${INF_AT};
  ${STYLE_JS}
  ${DETAIL_JS}
  const loopCount = (p) => Math.floor(Math.pow(Math.max(0, Math.min(1, p)), 2.2) * 40) + 1;

  function stepFrame(sec, t, lt) {
    const path = sec.querySelector(".lp"), dot = sec.querySelector(".dot");
    if (path && dot) {
      // Punkt kreist im Uhrzeigersinn, immer schneller
      const len = path.getTotalLength(), p = clamp((t - LOOP_A) / Math.max(1, LOOP_Z - LOOP_A));
      const laps = (t - LOOP_A) * (0.35 + 1.4 * p * p);
      const pt = path.getPointAtLength(((laps % 1) + 1) % 1 * len);
      dot.setAttribute("cx", pt.x); dot.setAttribute("cy", pt.y);
      path.style.strokeDashoffset = String(-(t - LOOP_A) * (60 + 260 * p));
    }
    sec.querySelectorAll(".rc").forEach((el, k) => {
      const on = el.classList.contains("on");
      const pop = on ? 1 + .1 * easeOutBack(clamp((lt - .05) / .4)) : .92;
      const bob = Math.sin(t * 2 + k) * 6;
      el.style.transform = "translateY(" + bob + "px) scale(" + pop + ")";
    });
  }

  function counterFrame(sec, t, lt) {
    const p = (t - LOOP_A) / Math.max(1, LOOP_Z - LOOP_A);
    const inf = t >= LOOP_Z;
    sec.querySelectorAll("[data-ctr]").forEach((el) => {
      const txt = inf ? "∞" : String(loopCount(p));
      if (el.textContent !== txt) el.textContent = txt;
      el.style.transform = inf ? "scale(" + (1 + .25 * Math.exp(-(t - LOOP_Z) * 6)) + ")" : "none";
    });
  }

  window.renderAt = (t) => {
    bgFrame(t);
    const shown = styleFrame(t, true);
    if (!shown) return;
    const { sec, lt, dur } = shown;
    animEls(sec, lt);
    const kind = sec.dataset.kind;
    if (kind === "piece") pieceFrame(sec, lt, dur);
    if (kind === "step") stepFrame(sec, t, lt);
    if (kind === "step" || kind === "result") counterFrame(sec, t, lt);
    if (kind === "result") {
      const el = sec.querySelector(".infbig"), d = lt - INF_AT;
      el.style.opacity = d < 0 ? "0" : "1";
      el.style.transform = d < 0 ? "scale(3)" : "scale(" + (1 + 1.6 * Math.exp(-d * 9)) + ") rotate(" + (Math.sin(t * 1.3) * 3) + "deg)";
    }
  };
  window.assetsReady = detailReady;
</script></body></html>`;
}


/** Skript, Stimmen, Zeitachse, Ton-Cues und Seite (auch fuer Vorschau-Bilder ohne Video nutzbar) */
export async function prepareDetailReel(c: Combo, onProgress: (step: string, p?: number) => void = () => undefined) {
  const dir = path.join(config.outDir, "combos", c.id.replace(/[^\w-]/g, "_"));
  fs.mkdirSync(dir, { recursive: true });
  const script = detailScript(c);
  onProgress("Combo-Reel: Kartenbilder laden", 0.02);
  const infos: CardInfo[] = [];
  for (const k of c.cards) infos.push(await cardInfo(k, shown(k)));

  const voices = await synthesizeVoices(
    script.map((b) => speakable(b.say)),
    dir,
    "voice-",
    (s, p) => onProgress(`Combo-Reel: ${s}`, p)
  );
  const { beats, total } = timeBeats(script, voices);
  const { cues, impacts, resolveAt } = detailCues(beats, c.cards.length);
  const html = pageHtml(c, beats, total, impacts, infos);
  return { dir, beats, total, voices, cues, resolveAt, html };
}

export async function buildDetailComboReel(
  c: Combo,
  onProgress: (step: string, p?: number) => void = () => undefined
): Promise<{ video: string; cover: string | null }> {
  const { dir, beats, total, voices, cues, resolveAt, html } = await prepareDetailReel(c, onProgress);
  // Titelbild: Hook mit Ergebnis und eingeschlagenen Karten
  const piece = beats.find((b) => b.kind === "piece");
  return renderComboVideo({
    dir,
    video: path.join(dir, "reel-detail.mp4"),
    html,
    total,
    voices,
    starts: beats.map((b) => b.start),
    cues,
    resolveAt,
    coverAt: Math.min(1.3, piece ? piece.start - 0.3 : 1.3),
    onProgress,
  });
}
