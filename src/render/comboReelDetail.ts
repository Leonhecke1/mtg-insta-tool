import * as fs from "fs";
import * as path from "path";
import { config } from "../config";
import { Combo, ComboCard } from "../combos/spellbook";
import { scryfall } from "../news/news";
import { escapeHtml } from "./components";
import { FONT_STACK, MANA_CIRCLE_COLORS } from "./theme";
import { ColorCode } from "../types";
import { manaToWords, speakable, synthesizeVoices } from "./reel";
import { Cue } from "./sound";
import { activatedEffect, asWhichClause, asYouClause, end, lcFirst, startsWithVerb } from "../skills/narration";
import { LAND, STYLE_HTML, STYLE_JS, styleCss } from "./reelStyle";
import { loadManaFontCss } from "./manaFont";
import { comboScript, NUM, renderComboVideo, resultShort, spokenAbility, spokenCost, timeBeats, trimClause } from "./comboReel";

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

// --- Voraussetzungen / Anzahl Teile ------------------------------------------
// TODO(merge): Ein paralleler Branch fuegt in ../combos/spellbook.ts
// `comboRequirementLines(combo): string[]` und `comboPieceCount(combo): number` hinzu.
// Nach dem Merge diese beiden lokalen Fallbacks loeschen und stattdessen importieren:
//   import { comboRequirementLines, comboPieceCount } from "../combos/spellbook";
function comboRequirementLines(c: Combo): string[] {
  return c.prerequisites
    .map((p) => p.trim().replace(/\.$/, ""))
    .filter((p) => p.length > 0)
    .slice(0, 4);
}
function comboPieceCount(c: Combo): number {
  return c.cards.length;
}
// --- Ende Fallback -----------------------------------------------------------

// Zeitpunkte innerhalb der Kartenszene (Bild und Ton nutzen dieselben Werte)
const ZOOM_AT = 1.0; // Kamera faehrt in den Textkasten
const ZOOM_DUR = 0.8;
const HL_AT = 1.85; // Textmarker beginnt
const HL_DUR = 0.7;
const PANEL_AT = 1.75; // neu gesetzter Text erscheint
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

/** Zusatzinfos je Karte fuer die Markierung im Kartenbild */
interface CardInfo {
  src: string; // data:-URL (gleiche Herkunft, sonst darf Canvas die Pixel nicht lesen)
  paraLens: number[]; // Zeichen je Absatz im Regeltext (wie gedruckt, mit Erinnerungstext)
  flavorLens: number[];
  spans: [number, number][]; // je gezeigter Faehigkeit: erster/letzter Absatz
}

const strip = (t: string) => t.replace(/\([^)]*\)/g, "").replace(/[ \t]+/g, " ").trim();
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

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** erster Satz; Bedingungssaetze ("If ..., ...") ganz, andere sehr lange am Satzzeichen kuerzen */
const firstSentence = (s: string) => {
  const t = s.trim().split(/(?<=[.!?])\s+/)[0].replace(/[.!?]$/, "");
  if (/^(if|when|whenever|as long as)\b/i.test(t) && t.length <= 160) return t;
  return t.length > 115 ? trimClause(t, 110) : t;
};

/** Kurzfassung einer Faehigkeit zum Vorlesen (der volle Text steht im Bild) */
function abilityGist(a: string, k: ComboCard): string {
  // Kartenname im eigenen Text -> "it" ("When Isochron Scepter enters" -> "When it enters")
  const sp = spokenAbility(a).split(k.name).join("it").split(k.shortName).join("it").replace(/\bthis (artifact|creature|enchantment|permanent|card)\b/gi, "it");
  const act = activatedEffect(sp);
  if (act) {
    const cost = sp.slice(0, sp.length - act.length).replace(/:\s*$/, "").trim();
    const costSaid = spokenCost(cost);
    const eff = firstSentence(act.replace(/["”]/g, ""));
    if (costSaid && startsWithVerb(eff)) return `${cap(costSaid)} to ${lcFirst(eff)}`;
    return `${costSaid ? `${cap(costSaid)}, and` : "Activate it, and"} ${lcFirst(eff)}`;
  }
  const first = firstSentence(sp);
  const which = asWhichClause(first);
  return which ? `It ${which.replace(/^which /, "")}` : cap(first);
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

// --- HTML-Bausteine ----------------------------------------------------------

/** Text mit Mana-Symbolen ({T}, {2}, {W/U} ...) als mana-font-Icons */
function manaHtml(s: string): string {
  return escapeHtml(s).replace(/\{([^}]+)\}/g, (_m, sym: string) => {
    const k = sym.toUpperCase();
    const cls = k === "T" ? "tap" : k === "Q" ? "untap" : k === "∞" ? "infinity" : k.toLowerCase().replace(/\//g, "");
    return `<i class="ms ms-cost ms-shadow ms-${cls}"></i>`;
  });
}

/** Kartennamen im Text hervorheben (nach manaHtml, also auf escaptem Text) */
function markNames(html: string, c: Combo): string {
  return c.cards.reduce((t, k) => t.split(escapeHtml(k.shortName)).join(`<b class="nm">${escapeHtml(k.shortName)}</b>`), html);
}

/** Faehigkeit neu gesetzt: aktivierte mit Kosten-Zeile, ausgeloeste mit fettem Ausloeser */
function abilityHtml(a: string): string {
  const t = a.trim().replace(/\s*•\s*/g, "\n• ").replace(/^\n/, "");
  const lines = (s: string) => manaHtml(s).replace(/\n/g, "<br>");
  const act = activatedEffect(t.replace(/\n/g, " "));
  if (act && !/^[^:]*\b(when|whenever)\b/i.test(t.split(":")[0])) {
    const flat = t.replace(/\n/g, " ");
    const cost = flat.slice(0, flat.length - act.length).replace(/:\s*$/, "");
    const parts = cost.split(/,\s*/).map((p) => `<span class="cv">${manaHtml(p)}</span>`);
    return `<div class="ab"><div class="cost"><span class="lbl">COST</span>${parts.join('<span class="pl">+</span>')}</div><div class="eff">${lines(act.replace(/\s*•\s*/g, "\n• "))}</div></div>`;
  }
  const m = t.match(/^((?:[A-Z][a-z]+(?: [a-z]+)* — )?(?:When|Whenever|At the beginning of|As long as|If)\b[^,]*,)([\s\S]*)$/);
  if (m) return `<div class="ab"><div class="eff"><b class="trig">${lines(m[1])}</b>${lines(m[2])}</div></div>`;
  return `<div class="ab"><div class="eff">${lines(t)}</div></div>`;
}

function cardImg(i: number, cls: string): string {
  return `<img class="card ${cls}" data-card="${i}" alt="">`;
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
        <div class="chip slam" data-d="-0.12">${comboPieceCount(c)}-CARD COMBO</div>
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
  .bg { position: absolute; inset: -120px; background-position: center; background-size: cover; filter: blur(46px) saturate(1.3) brightness(.45); opacity: 0; }
  #shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(10,10,12,.55), rgba(10,10,12,.2) 40%, rgba(10,10,12,.8)); }
  ${styleCss(accent)}
  #cap { top: 1475px; font-size: 70px; }
  #prog { position: absolute; left: 81px; right: 81px; top: 104px; height: 8px; border-radius: 4px; background: rgba(255,255,255,.22); overflow: hidden; }
  #prog i { position: absolute; left: 0; top: 0; bottom: 0; width: 0; background: ${hi}; }
  #prog b { position: absolute; top: 0; bottom: 0; width: 3px; background: rgba(0,0,0,.6); }
  .anim, .slam { will-change: transform, opacity; }
  .chip { position: absolute; top: 120px; left: 0; right: 0; margin: 0 auto; width: fit-content; white-space: nowrap; font-size: 40px; font-weight: 900; letter-spacing: 3px;
          padding: 12px 30px; border-radius: 16px; background: rgba(0,0,0,.6); border: 4px solid ${accent}; color: #fff; }
  .card { display: block; width: 100%; border-radius: 4.6% / 3.4%; box-shadow: 0 40px 100px rgba(0,0,0,.6); }
  .acc { color: ${hi}; }
  /* Hook */
  .payoff { position: absolute; left: 50px; right: 50px; top: 215px; height: 430px; display: flex; align-items: center; justify-content: center; text-align: center;
            font-weight: 900; line-height: .98; letter-spacing: -1px; text-shadow: 0 10px 50px rgba(0,0,0,.8); -webkit-text-stroke: 3px rgba(0,0,0,.35); }
  .hfan { position: absolute; left: 0; right: 0; top: 700px; height: 700px; }
  .hc { position: absolute; left: 50%; top: 0; }
  /* Karte */
  .cname { position: absolute; left: 70px; right: 70px; top: 205px; height: 76px; text-align: center; font-weight: 900; white-space: nowrap; overflow: hidden; text-shadow: 0 6px 30px rgba(0,0,0,.8); }
  .lens { position: absolute; left: 90px; width: 900px; top: 300px; height: 1000px; overflow: hidden; border-radius: 30px; }
  .lens::after { content: ""; position: absolute; inset: 0; border-radius: 30px; border: 5px solid ${hi}; box-shadow: inset 0 0 40px rgba(0,0,0,.35); opacity: var(--frame, 0); }
  .cwrap { position: absolute; left: 0; top: 0; width: 680px; transform-origin: 0 0; }
  .cwrap .card { box-shadow: none; }
  .spot { position: absolute; display: none; border-radius: 6px; box-shadow: 0 0 0 4000px rgba(0,0,0,.5); opacity: 0; }
  .hl { position: absolute; border-radius: 3px; background: rgba(255,214,30,.62); mix-blend-mode: multiply; }
  .ul { position: absolute; height: 3px; border-radius: 2px; background: ${hi}; box-shadow: 0 0 10px ${hi}, 0 0 22px ${hi}; }
  .panel { position: absolute; left: 70px; right: 70px; top: 880px; height: 560px; display: flex; flex-direction: column; justify-content: flex-start; gap: 22px; overflow: hidden; }
  .ab { background: rgba(8,8,14,.72); border: 3px solid rgba(255,255,255,.12); border-left: 10px solid ${hi}; border-radius: 22px; padding: 22px 30px; line-height: 1.2; font-weight: 700; }
  .cost { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; margin-bottom: 12px; font-weight: 900; color: ${hi}; }
  .cost .pl { color: rgba(255,255,255,.6); }
  .cost .lbl { font-size: .55em; letter-spacing: 3px; color: #111; background: ${hi}; padding: 4px 12px; border-radius: 8px; }
  .trig { color: ${hi}; }
  .ms-cost { font-size: .82em; margin: 0 .05em; vertical-align: -0.06em; }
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
  ${bgs.map((u, i) => `<div class="bg" data-bg="${i}" style="background-image:url('${escapeHtml(u)}')"></div>`).join("")}
  <div id="shade"></div>
  <div id="stage">
    ${beats.map((b, i) => sceneHtml(b, i, beats, c, accent)).join("\n")}
  </div>
  ${STYLE_HTML}
  <div id="prog"><i></i>${beats.slice(1).map((b) => `<b style="left:${((b.start / total) * 100).toFixed(2)}%"></b>`).join("")}</div>
<script>
  const TOTAL = ${total};
  const BEATS = ${JSON.stringify(beats.map((b) => ({ start: b.start, dur: b.dur, cap: manaToWords(b.say), voice: b.voiceSec })))};
  const IMPACTS = ${JSON.stringify(impacts)};
  const BG_OF = ${JSON.stringify(beats.map((b) => bgs.indexOf(bgOf(b))))};
  const CARDS = ${JSON.stringify(infos.map((x) => ({ paraLens: x.paraLens, flavorLens: x.flavorLens, spans: x.spans })))};
  const SRC = ${JSON.stringify(infos.map((x) => x.src))};
  const LOOP_A = ${loopA}, LOOP_Z = ${loopZ};
  const ZOOM_AT = ${ZOOM_AT}, ZOOM_DUR = ${ZOOM_DUR}, HL_AT = ${HL_AT}, HL_DUR = ${HL_DUR}, INF_AT = ${INF_AT};
  document.querySelectorAll("img[data-card]").forEach((img) => { img.src = SRC[+img.dataset.card]; });
  ${STYLE_JS}
  const easeInOut = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const bgEls = [...document.querySelectorAll(".bg")];
  const progEl = document.querySelector("#prog i");
  const loopCount = (p) => Math.floor(Math.pow(Math.max(0, Math.min(1, p)), 2.2) * 40) + 1;
  const CW = 680;
  const GEO = [];

  /**
   * Textkasten und Textzeilen im Kartenbild finden, Absaetze zuordnen.
   * Ergebnis in Kartenbruchteilen (0..1): { ok, box, lines, marks: [[{x0,x1,y0,y1}]], focus }
   */
  function analyze(img, info) {
    const w = img.naturalWidth, h = img.naturalHeight;
    const out = { ar: h / w, ok: false, box: { y0: .615, y1: .915 }, marks: [] };
    if (!w || !h) return out;
    const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
    const g = cv.getContext("2d"); g.drawImage(img, 0, 0);
    let d;
    try { d = g.getImageData(0, 0, w, h).data; } catch (e) { return out; }
    const lum = (x, y) => { const i = (y * w + x) * 4; return .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2]; };
    const xa = Math.round(w * .12), xb = Math.round(w * .70);
    const rowP = (y) => { const v = []; for (let x = xa; x < xb; x += 3) v.push(lum(x, y)); v.sort((a, b) => a - b); return v[Math.floor(v.length * .7)]; };
    // Textkasten: von 77 % der Hoehe aus nach oben/unten, solange die Zeile hell ist
    let y = Math.round(h * .77);
    if (rowP(y) < 135) return out;
    const edge = (dir) => { let yy = y, bad = 0; while (yy > 0 && yy < h - 1) { yy += dir; if (rowP(yy) < 120) { if (++bad >= 3) return yy - dir * 3; } else bad = 0; } return yy; };
    const top = edge(-1), bot = edge(1);
    if (top / h < .5 || top / h > .72 || bot / h < .84 || bot / h > .97) return out;
    out.box = { y0: top / h, y1: bot / h };
    // Textzeilen: Reihen mit dunklen Pixeln (x 9..72 %, rechts unten sitzt der P/T-Kasten)
    // (Raender des Textkastens sind bei manchen Rahmen strukturiert/dunkel -> 11 % Abstand)
    const lx0 = Math.round(w * .11), lx1 = Math.round(w * .72), fx1 = Math.round(w * .895);
    const rows = [];
    for (let yy = top + 4; yy < bot - 3; yy++) {
      let n = 0, k = 0;
      for (let x = lx0; x < lx1; x += 2) { k++; if (lum(x, yy) < 105) n++; }
      rows.push({ y: yy, f: n / k });
    }
    const lines = [];
    let cur = null;
    for (const r of rows) {
      if (r.f > .006) { if (cur && r.y - cur.y1 <= 2) { cur.y1 = r.y; cur.fmax = Math.max(cur.fmax, r.f); } else { cur = { y0: r.y, y1: r.y, fmax: r.f }; lines.push(cur); } }
    }
    // Trennlinie vor dem Flavor-Text: sehr flach, fast durchgehend
    let divider = -1;
    const real = [];
    for (const l of lines) {
      const hgt = l.y1 - l.y0 + 1;
      if (hgt <= 4 && l.fmax > .5) { if (divider < 0) divider = real.length; continue; }
      if (hgt >= h * .008) real.push(l);
    }
    if (!real.length) return out;
    // rechte Kante je Zeile (fuer Markerlaenge)
    real.forEach((l) => {
      let xr = lx0;
      for (let yy = l.y0; yy <= l.y1; yy += 1) for (let x = fx1; x > xr; x -= 2) if (lum(x, yy) < 105) { xr = x; break; }
      l.x1 = Math.min(fx1, xr + 4);
      l.x0 = Math.round(w * .085);
    });
    const rules = divider >= 0 ? real.slice(0, divider) : real;
    const paras = info.paraLens.concat(divider >= 0 ? [] : info.flavorLens);
    const P = paras.length, L = rules.length;
    out.dbg = { P, L, divider, lines: real.map((l) => [l.y0, l.y1]) };
    if (!P || L < P) return out;
    // Absaetze: zuerst ueber groessere Zeilenabstaende ...
    let seg = null;
    if (P === 1) seg = [[0, L - 1]];
    else {
      const gaps = rules.slice(1).map((l, k) => ({ k, g: l.y0 - rules[k].y1 }));
      const sorted = [...gaps].sort((a, b) => b.g - a.g);
      const chosen = sorted.slice(0, P - 1), rest = sorted.slice(P - 1);
      const minC = Math.min(...chosen.map((x) => x.g)), maxR = rest.length ? Math.max(...rest.map((x) => x.g)) : 0;
      if (minC >= maxR * 1.25 + 1) {
        const cuts = chosen.map((x) => x.k).sort((a, b) => a - b);
        seg = []; let s0 = 0;
        cuts.forEach((k) => { seg.push([s0, k]); s0 = k + 1; });
        seg.push([s0, L - 1]);
      }
    }
    // ... sonst ueber die Zeichenzahl (Zeichen pro Zeile so waehlen, dass die Zeilenzahl passt)
    if (!seg) {
      let best = null;
      for (let cpl = 16; cpl <= 80; cpl++) {
        const cnt = paras.map((n) => Math.max(1, Math.ceil(n / cpl)));
        const sum = cnt.reduce((a, b) => a + b, 0);
        if (sum === L) { best = cnt; break; }
      }
      if (!best) return out;
      seg = []; let s0 = 0;
      best.forEach((n) => { seg.push([s0, s0 + n - 1]); s0 += n; });
    }
    out.marks = info.spans.map(([p0, p1]) => {
      if (p0 < 0 || p1 >= seg.length) return [];
      return rules.slice(seg[p0][0], seg[p1][1] + 1).map((l) => ({ x0: l.x0 / w, x1: l.x1 / w, y0: (l.y0 - 2) / h, y1: (l.y1 + 2) / h }));
    });
    out.ok = out.marks.some((m) => m.length);
    return out;
  }

  function layoutCard(i) {
    const img = document.querySelector('img[data-card="' + i + '"]');
    const geo = analyze(img, CARDS[i]);
    const CH = CW * geo.ar;
    const all = geo.marks.flat();
    // Ziel der Kamerafahrt: markierte Zeilen (oder ganzer Textkasten), Breite des Textkastens fuellt die Linse
    const y0 = all.length ? Math.min(...all.map((m) => m.y0)) : geo.box.y0;
    const y1 = all.length ? Math.max(...all.map((m) => m.y1)) : geo.box.y1;
    const fitW = 850 / (.9 * CW), fitH = 470 / ((y1 - y0) * CH);
    geo.zoom = Math.max(1.05, Math.min(fitW, fitH));
    geo.cx = .5;
    geo.cy = (y0 + y1) / 2;
    geo.span = { y0, y1 };
    GEO[i] = geo;
    // Marker in jede Kartenszene dieser Karte
    document.querySelectorAll('section.k-piece[data-card="' + i + '"] .cwrap').forEach((wrap) => {
      const spot = wrap.querySelector(".spot");
      if (all.length) {
        Object.assign(spot.style, { display: "block", left: .06 * CW + "px", width: .88 * CW + "px", top: (y0 * CH - 3) + "px", height: ((y1 - y0) * CH + 6) + "px" });
      }
      all.forEach((m, k) => {
        const el = document.createElement("div");
        el.className = "hl"; el.dataset.k = k;
        Object.assign(el.style, { left: m.x0 * CW + "px", width: (m.x1 - m.x0) * CW + "px", top: m.y0 * CH + "px", height: (m.y1 - m.y0) * CH + "px" });
        wrap.appendChild(el);
        const ul = document.createElement("div");
        ul.className = "ul"; ul.dataset.k = k;
        Object.assign(ul.style, { left: m.x0 * CW + "px", width: (m.x1 - m.x0) * CW + "px", top: (m.y1 * CH) + "px" });
        wrap.appendChild(ul);
      });
      wrap.dataset.n = all.length;
    });
  }

  /** Schrift verkleinern, bis der Text in sein Feld passt */
  function fitText() {
    document.querySelectorAll(".fit, .fit1").forEach((el) => {
      let fs = +el.dataset.max; const min = +el.dataset.min || 24;
      el.style.fontSize = fs + "px";
      const over = () => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      while (fs > min && over()) { fs -= 2; el.style.fontSize = fs + "px"; }
    });
  }

  function animEls(sec, lt) {
    sec.querySelectorAll(".anim").forEach((el) => {
      const d = +(el.dataset.d || 0), p = clamp((lt - d) / 0.5);
      const e = easeOutBack(p), o = easeOut(clamp((lt - d) / 0.3));
      const x = (+el.dataset.x || 0) * (1 - e), y = (+el.dataset.y || 0) * (1 - e);
      const s0 = el.dataset.s ? +el.dataset.s : 1, sc = s0 + (1 - s0) * e;
      const fx = el.style.getPropertyValue("--x") || "0px";
      el.style.opacity = String(o);
      el.style.transform = "translate(calc(" + fx + " + " + x + "px)," + y + "px) scale(" + sc + ")";
    });
    // Einschlag: gross und unscharf -> hart auf Endgroesse
    sec.querySelectorAll(".slam").forEach((el) => {
      const d = +(el.dataset.d || 0), p = clamp((lt - d) / 0.22);
      const e = easeIn(p), hard = el.classList.contains("hard");
      const sc = (hard ? 2.1 : 1.6) - (hard ? 1.1 : .6) * e;
      const fx = el.style.getPropertyValue("--x") || "0px", fr = parseFloat(el.style.getPropertyValue("--r")) || 0;
      el.style.opacity = String(clamp(p * 3));
      el.style.filter = p < 1 ? "blur(" + ((1 - p) * 8).toFixed(1) + "px)" : "none";
      el.style.transform = "translate(" + fx + ", " + (hard ? (1 - e) * -120 : 0) + "px) rotate(" + fr * e + "deg) scale(" + sc + ")";
    });
  }

  function pieceFrame(sec, lt, dur) {
    const i = +sec.dataset.card, geo = GEO[i];
    if (!geo) return;
    const lens = sec.querySelector(".lens"), wrap = sec.querySelector(".cwrap");
    const CH = CW * geo.ar;
    const z = easeInOut(clamp((lt - ZOOM_AT) / ZOOM_DUR));
    const hA = 1000, hB = 520;
    const lh = hA + (hB - hA) * z;
    // A: ganze Karte schlaegt ein, langsamer Push-in. B: Kamera auf die markierten Zeilen, Ken-Burns-Drift.
    const slam = easeOut(clamp(lt / 0.25));
    const sA = (1.25 - .25 * slam) * (1 + .04 * clamp(lt / ZOOM_AT)) * Math.min(1, (hA - 20) / CH);
    const after = clamp((lt - ZOOM_AT - ZOOM_DUR) / Math.max(1, dur - ZOOM_AT - ZOOM_DUR));
    const sB = geo.zoom * (1 + .05 * after);
    const s = sA * Math.pow(sB / sA, z);
    const fx = .5, fy = .5 + (geo.cy - .5) * z + (after - .5) * .012 * z;
    const ax = 450 + (after - .5) * 16 * z, ay = lh / 2;
    lens.style.height = lh + "px";
    lens.style.opacity = String(clamp(lt / 0.12));
    lens.style.setProperty("--frame", String(z));
    lens.style.top = (300 + 0 * z) + "px";
    wrap.style.transform = "translate(" + (ax - fx * CW * s) + "px," + (ay - fy * CH * s) + "px) scale(" + s + ")";
    // Textmarker: Zeile fuer Zeile von links nach rechts
    const n = +wrap.dataset.n || 0;
    const p = clamp((lt - HL_AT) / HL_DUR) * n;
    wrap.querySelectorAll(".hl, .ul").forEach((el) => {
      const q = clamp(p - +el.dataset.k);
      el.style.clipPath = "inset(-20% " + ((1 - easeOut(q)) * 100).toFixed(1) + "% -20% 0)";
    });
    const spot = wrap.querySelector(".spot");
    spot.style.opacity = String(clamp((lt - HL_AT + .2) / .5));
  }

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
    const cur = Math.max(0, BEATS.findIndex((b) => t >= b.start && t < b.start + b.dur));
    const bi = t >= TOTAL ? BEATS.length - 1 : cur;
    bgEls.forEach((el, k) => { el.style.opacity = k === BG_OF[bi] ? "1" : "0"; el.style.transform = "scale(" + (1.15 - .1 * t / TOTAL) + ")"; });
    progEl.style.width = (100 * Math.min(1, t / TOTAL)).toFixed(2) + "%";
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
  window.assetsReady = async () => {
    await Promise.all([...document.images].map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r; })));
    await document.fonts.ready;
    fitText();
    CARDS.forEach((_, i) => layoutCard(i));
    window.GEO = GEO;
  };
</script></body></html>`;
}

// --- Kartendaten laden -------------------------------------------------------

const UA = "mtg-insta-tool/0.1";

async function dataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "image/*" } });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? (url.includes(".png") ? "image/png" : "image/jpeg");
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * Bild in hoher Aufloesung (PNG, 745x1040 statt 488x680, sonst wird der Kartentext
 * beim Zoomen matschig) als data:-URL, dazu Flavor-Text derselben Druckversion
 * (steht im Textkasten und zaehlt fuer die Zeilenzuordnung).
 */
async function cardInfo(k: ComboCard): Promise<CardInfo> {
  const id = k.image?.match(/\/front\/[0-9a-f]\/[0-9a-f]\/([0-9a-f-]{36})/)?.[1];
  let flavor = "";
  let printed = k.oracle;
  if (id) {
    try {
      const sc: any = await scryfall(`https://api.scryfall.com/cards/${id}`);
      const face = sc.card_faces?.[0];
      flavor = sc.flavor_text ?? face?.flavor_text ?? "";
      printed = sc.oracle_text ?? face?.oracle_text ?? printed;
    } catch {
      /* ohne Flavor-Text weiter */
    }
  }
  const png = k.image?.replace("/normal/", "/png/").replace(/\.jpg(\?|$)/, ".png$1");
  const src = (png && (await dataUrl(png))) ?? (k.image && (await dataUrl(k.image))) ?? "";
  // Erinnerungstext steht meist mit auf der Karte -> zaehlt mit
  const paras = printed.split("\n").map((x) => x.trim()).filter(Boolean);
  const abilities = shown(k);
  const spans = abilities.map((a): [number, number] => {
    const parts = a.split(/\s*•\s*/).map((x) => strip(x).slice(0, 24)).filter((x) => x.length > 3);
    const idx = paras.map((p, i) => (parts.some((x) => strip(p).replace(/^•\s*/, "").startsWith(x)) ? i : -1)).filter((i) => i >= 0);
    return idx.length ? [Math.min(...idx), Math.max(...idx)] : [-1, -1];
  });
  return {
    src,
    paraLens: paras.map((p) => p.length),
    flavorLens: flavor ? flavor.split("\n").map((x) => x.trim().length).filter(Boolean) : [],
    spans,
  };
}

/** Skript, Stimmen, Zeitachse, Ton-Cues und Seite (auch fuer Vorschau-Bilder ohne Video nutzbar) */
export async function prepareDetailReel(c: Combo, onProgress: (step: string, p?: number) => void = () => undefined) {
  const dir = path.join(config.outDir, "combos", c.id.replace(/[^\w-]/g, "_"));
  fs.mkdirSync(dir, { recursive: true });
  const script = detailScript(c);
  onProgress("Combo-Reel: Kartenbilder laden", 0.02);
  const infos: CardInfo[] = [];
  for (const k of c.cards) infos.push(await cardInfo(k));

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
