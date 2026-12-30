import { Combo, comboPieceCount, comboRequirementLines } from "../../combos/spellbook";
import { Deck, EnrichedCard } from "../../types";
import { analyzeDeck, cardRole, shortName } from "../../llm/fallback";
import { end, lcFirst } from "../../skills/narration";
import { NUM, trimClause } from "../comboReel";

/**
 * Drehbuch fuer das Tisch-Reel: zwei Figuren am Spieltisch.
 *   A = "die Neugierige" (fragt, staunt, stellt am Ende die Frage an die Zuschauer)
 *   B = "der Erklaerer"  (spielt die Karten aus und erklaert)
 * Alles aus Vorlagen und vorhandenen Daten (Commander Spellbook bzw. Deck-Analyse),
 * keine KI. Ziel 20-35 s mit Stimme: Kokoro spricht ~13-14 Zeichen pro Sekunde,
 * also insgesamt hoechstens ~420 Zeichen.
 */

export type Speaker = "A" | "B";

/** Ueberschrift im oberen Bildteil, solange keine Karte gross gezeigt wird */
export interface Headline {
  kind: "hook" | "needs" | "loop" | "result" | "cta" | "deck" | "plan";
  chip?: string;
  big?: string;
  lines?: string[];
}

export interface TableLine {
  who: Speaker;
  /** Sprech- und Untertiteltext (Mana-Symbole wie {C} erlaubt) */
  say: string;
  /** Karte, die waehrend der Zeile gross aufklappt (Faehigkeit markiert) */
  pop?: number;
  /** Karten, die zu Beginn der Zeile auf den Tisch gespielt werden */
  play?: number[];
  /** Karten auf dem Tisch, die waehrend der Zeile nacheinander aufleuchten (Loop-Schritte) */
  glow?: number[];
  headline?: Headline;
  gesture?: "wait" | "point" | "tap" | "think" | "cheer" | "ask" | "present";
}

/** Eine Karte im Reel: Bild + welche Faehigkeiten markiert werden */
export interface TableCard {
  name: string;
  shortName: string;
  image: string | null;
  oracle: string;
  /** Faehigkeiten (Oracle-Absaetze), die beim Aufklappen markiert werden */
  abilities: string[];
}

export interface TableScript {
  lines: TableLine[];
  cards: TableCard[];
  /** Akzentfarbe (Mana-Farbe) */
  colors: string[];
  /** Preis-Anzeige im Schluss */
  priceEur: number | null;
}

const RANK = [/win the game/i, /damage/i, /\bmana\b/i, /tokens?\b/i, /card draw/i, /mill/i, /lifegain|lifeloss/i];
const score = (r: string) => {
  const k = RANK.findIndex((re) => re.test(r));
  return (k < 0 ? RANK.length : k) * 100 + (/^near-/i.test(r) ? 1000 : 0) + r.length;
};
const byRank = (rs: string[]) => [...rs].sort((a, b) => score(a) - score(b));

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return Math.abs(h);
}
const pick = <T>(arr: T[], seed: string): T => arr[hash(seed) % arr.length];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const euros = (n: number) => (n < 10 ? `${n.toFixed(2).replace(/\.00$/, "")} euros` : `${Math.round(n)} euros`);

/**
 * Kurzname zum Sprechen nach der ersten Nennung: "Reassembling Skeleton" -> "the Skeleton",
 * "Ashnod's Altar" -> "the Altar". Nur wenn das letzte Wort eindeutig ist.
 */
function nicknames(names: string[]): Map<string, string> {
  const last = names.map((n) => n.split(/\s+/).pop()!.replace(/[^\w'-]/g, ""));
  const out = new Map<string, string>();
  names.forEach((n, i) => {
    const w = last[i];
    const unique = last.filter((x) => x.toLowerCase() === w.toLowerCase()).length === 1;
    // Eigennamen ("Kiki-Jiki", "Krenko") ohne "the"; Possessiv-Namen ("Ashnod's Altar") mit
    const proper = !/\s/.test(n) || /^[A-Z][a-z]+-[A-Z]/.test(n);
    out.set(n, proper || !unique || w.length < 4 ? n : `the ${w}`);
  });
  return out;
}

/** Karte, die in einem Schritt "handelt": "X triggers" > "Activate X" > erste Nennung */
function actorOf(step: string, names: string[]): number {
  const trig = names.findIndex((n) => new RegExp(`${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}('s ability)? triggers`, "i").test(step));
  if (trig >= 0) return trig;
  let best = -1;
  let at = Infinity;
  names.forEach((n, i) => {
    const k = step.indexOf(n);
    if (k >= 0 && k < at) [best, at] = [i, k];
  });
  return best;
}

/** Schritt sprechbar kuerzen: Namen nach erster Nennung als Kurzname, Fuellsel raus */
function compactStep(s: string, nick: Map<string, string>, mentioned: Set<string>): string {
  let t = s.trim().replace(/\.$/, "");
  t = t.replace(/ by tapping and sacrificing it/i, "").replace(/ by tapping it/i, "");
  // Namen ersetzen (laengste zuerst)
  for (const n of [...nick.keys()].sort((a, b) => b.length - a.length)) {
    let first = !mentioned.has(n);
    t = t.split(n).reduce((acc, part, i) => {
      if (i === 0) return part;
      const use = first ? n : nick.get(n)!;
      first = false;
      mentioned.add(n);
      // "the X" am Satzanfang gross
      return acc + (acc === "" && use.startsWith("the ") ? cap(use) : use) + part;
    });
  }
  if (t.length > 84) t = trimClause(t, 80);
  return end(t);
}

/** Das griffigste Ergebnis (Sieg, Schaden, Mana ...), kurz genug fuer die Ueberschrift */
function bestResults(c: Combo): string[] {
  // Abkuerzungen (ETB/LTB) klingen vorgelesen schlecht -> nach hinten
  const acr = (r: string) => (/\b(ETB|LTB)\b/.test(r) ? 1 : 0);
  const rs = byRank(c.results.filter((r) => r.length <= 40)).sort((a, b) => acr(a) - acr(b));
  return rs.length ? rs : [trimClause(c.results[0] ?? "Something wild", 40)];
}

export function comboCards(c: Combo): TableCard[] {
  return c.cards.map((k) => ({
    name: k.name,
    shortName: k.shortName,
    image: k.image ?? null,
    oracle: k.oracle,
    abilities: (k.keyAbilities ?? (k.keyText ?? "").split("\n")).map((a) => a.trim()).filter(Boolean).slice(0, 2),
  }));
}

/**
 * Combo-Dialog:
 *   A Hook ("Wait, three cards give you infinite mana?") - B spielt dabei alle Karten aus
 *   [B Voraussetzung]  -> B erklaert den Loop Schritt fuer Schritt, jede handelnde Karte klappt
 *   einmal gross auf (Faehigkeit markiert)  -> A fragt nach, B loest auf  -> A: Preis + Frage
 */
export function comboDialogue(c: Combo): TableScript {
  const { total: n } = comboPieceCount(c);
  const names = c.cards.map((k) => k.name);
  const nick = nicknames(names);
  const results = bestResults(c);
  const res = results[0];
  const lower = lcFirst(res);
  const infinite = /^(near-)?infinite/i.test(res);
  const num = (NUM[n] ?? String(n)).toLowerCase();
  const lines: TableLine[] = [];

  const hookSay = /win the game/i.test(res)
    ? `Wait, ${num} cards and you just win?`
    : infinite
      ? `Wait, ${num} cards give you ${lower}?`
      : `Wait, ${num} cards and you get ${trimClause(lower, 40)}?`;
  const m = res.match(/^((?:near-)?infinite)\s+(.*)$/i);
  lines.push({
    who: "A",
    say: hookSay,
    play: c.cards.map((_, i) => i),
    gesture: "wait",
    headline: { kind: "hook", chip: `${n}-CARD COMBO${comboRequirementLines(c).length ? " + SETUP" : ""}`, big: m ? `${m[1].toUpperCase()}\n${m[2].toUpperCase()}` : res.toUpperCase() },
  });

  // Voraussetzung (nur die erste wird gesprochen, die Ueberschrift zeigt bis zu 3)
  const needs = comboRequirementLines(c, { max: 3 });
  const mentioned = new Set<string>();
  if (needs.length) {
    let t = needs[0].length <= 70 ? needs[0] : trimClause(needs[0], 64);
    const card = names.find((x) => t.startsWith(x));
    let say: string;
    if (card) {
      mentioned.add(card);
      say = `Yep. Start with ${t}.`;
    } else if (/^any\b/i.test(t)) say = `Yep. Plus ${lcFirst(t)}.`;
    else if (/^you\b/i.test(t)) say = `Yep. Just make sure ${lcFirst(t)}.`;
    else say = `Yep. You also need ${lcFirst(t)}.`;
    t = say;
    lines.push({ who: "B", say: t, headline: { kind: "needs", chip: "YOU ALSO NEED", lines: needs }, gesture: "present" });
  }

  // Loop: hoechstens 4 Schritte, "Repeat" am Ende wird zur Aufloesung
  const steps = c.steps.filter((s) => !/^repeat\.?$/i.test(s.trim())).slice(0, 4);
  const popped = new Set<number>();
  steps.forEach((s, i) => {
    const actor = actorOf(s, names);
    const say = compactStep(s, nick, mentioned);
    const line: TableLine = { who: "B", say: i === 0 && !needs.length ? `Watch. ${say}` : say, glow: actor >= 0 ? [actor] : [], gesture: "point" };
    if (actor >= 0 && !popped.has(actor)) {
      line.pop = actor;
      popped.add(actor);
    } else {
      line.gesture = "tap";
      line.headline = { kind: "loop", chip: "THE LOOP", big: "LOOP" };
    }
    lines.push(line);
    // nach dem zweiten Schritt fragt A kurz nach (Gespraech statt Vortrag)
    if (i === 1 && steps.length >= 3) lines.push({ who: "A", say: pick(["Okay. Then what?", "And then?", "Okay, keep going."], c.id), gesture: "think", headline: { kind: "loop", chip: "THE LOOP", big: "LOOP" } });
  });
  // Karten, die in keinem Schritt aufgeklappt wurden, zeigt B in der Aufloesung nicht mehr -
  // sie liegen aber vom Hook an auf dem Tisch.

  
  const resSay = infinite
    ? `${cap(lower)}${results[1] && /^infinite/i.test(results[1]) ? `, and ${lcFirst(results[1])}` : ""}.`
    : `Then you ${/^win/i.test(res) ? lower : `get ${lower}`}.`;
  lines.push({ who: "A", say: infinite ? pick(["So it just never stops?", "Wait, it loops forever?"], c.id + "r") : "And that's it?", gesture: "ask" });
  lines.push({ who: "B", say: infinite ? `Never. ${resSay}` : `That's it. ${resSay}`, gesture: "present", headline: { kind: "result", chip: "RESULT", big: infinite ? "∞" : "", lines: results.slice(0, 3) } });

  const price = c.priceEur;
  lines.push({
    who: "A",
    say: price != null ? `All that for ${euros(price)}? Would you run it?` : "Okay, I'm stealing this. Would you run it?",
    gesture: "cheer",
    headline: { kind: "cta", chip: price != null ? `WHOLE COMBO ≈ €${price.toFixed(2)}` : "", big: "Would you\nrun this?" },
  });
  return { lines: fitBudget(lines), cards: comboCards(c), colors: c.identity.split("").filter((x) => "WUBRG".includes(x)), priceEur: price };
}

/** Sprechtext insgesamt (Zeichen); ~14 Zeichen/s bei Kokoro mit TABLE_SPEED 1.1 */
const spoken = (lines: TableLine[]) => lines.reduce((n, l) => n + l.say.length + 8, 0);
const BUDGET = 540; // ~32-35 s mit Pausen und Kartenzoom (TABLE_SPEED 1.1)
/** Loop-Schritte fallen erst weg, wenn es deutlich zu lang wird (sonst fehlt ein Glied der Kette) */
const HARD = 640;

/**
 * Zu lang? Erst Fuellsel kuerzen ("Yep. ", "Watch. "), dann kurze Zwischenfragen von A
 * mitten im Loop streichen, zuletzt Loop-Schritte ohne eigene Karte (die nichts aufklappen).
 */
function fitBudget(lines: TableLine[]): TableLine[] {
  let out = lines.map((l) => ({ ...l }));
  if (spoken(out) > BUDGET) out.forEach((l) => (l.say = l.say.replace(/^(Yep|Watch)\. /, "")));
  const removable = (l: TableLine, i: number) => i > 0 && i < out.length - 3 && l.who === "A" && l.headline?.kind === "loop";
  while (spoken(out) > BUDGET && out.some(removable)) out = out.filter((l, i) => !(removable(l, i) && out.findIndex(removable) === i));
  const plainStep = (l: TableLine, i: number) => l.who === "B" && l.pop == null && l.headline?.kind === "loop" && i < out.length - 3;
  while (spoken(out) > HARD && out.some(plainStep)) {
    const k = out.findIndex(plainStep);
    out = out.filter((_, i) => i !== k);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Deck
// ---------------------------------------------------------------------------

const DECK_QUESTION: Record<string, string> = {
  tokens: "make an army every turn", counters: "grow this fast", graveyard: "keep coming back",
  aristocrats: "drain the whole table", spellslinger: "chain all those spells", artifacts: "turn junk into value",
  enchantress: "draw off every enchantment", landfall: "turn lands into attacks", blink: "get every trigger twice",
  lifegain: "turn life into damage", voltron: "kill with one creature", dragons: "fill the sky with dragons",
};

/** Oracle-Absaetze ohne Erinnerungstext; reine Keyword-Zeilen ("Flying, trample") fallen weg */
function realParas(c: EnrichedCard): string[] {
  return c.oracleText
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.replace(/\([^)]*\)/g, "").trim().length > 25);
}

/** Absatz, der zur Begruendung passt (gemeinsame Woerter), sonst der erste echte */
function paraFor(c: EnrichedCard, why: string): string[] {
  const ps = realParas(c);
  if (!ps.length) return [];
  const words = new Set(why.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const scoreP = (p: string) => (p.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => words.has(w)).length;
  return [[...ps].sort((a, b) => scoreP(b) - scoreP(a))[0]];
}

/** Faehigkeit kurz zum Sprechen: erster Satz, Name -> "it", hoechstens ~max Zeichen */
function abilitySay(ab: string, c: EnrichedCard, max: number): string {
  const nm = shortName(c.name);
  let t = ab.replace(/\([^)]*\)/g, "").replace(/^[A-Z][A-Za-z' ]{2,25} — /, "").trim();
  // Kartentext nennt oft nur den Anfang des Namens ("Vial Smasher" fuer "Vial Smasher the Fierce")
  const two = nm.split(/\s+/).slice(0, 2).join(" ");
  t = t.split(c.name).join("it").split(nm).join("it").split(two).join("it").replace(/\bthis creature\b/g, "it");
  // Fuellsel, das vorgelesen nur Zeit kostet
  t = t.replace(/ or (a|any) planeswalker (that player|they) controls?/g, "").replace(/([.!?]\s+)it\b/g, "$1It");
  // ganzer Text, wenn er kurz genug ist (zwei kurze Saetze gehoeren oft zusammen), sonst erster Satz
  const all = t.replace(/[.!?]$/, "");
  if (all.length <= max) return all;
  const first = t.split(/(?<=[.!?])\s+/)[0].replace(/[.!?]$/, "");
  if (first.length < max * 0.6) return trimClause(all, max - 4);
  return first.length <= max ? first : trimClause(first, max - 4);
}

function deckCard(c: EnrichedCard, abilities: string[]): TableCard {
  return { name: c.name, shortName: shortName(c.name), image: c.imageNormal, oracle: c.oracleText, abilities };
}

/**
 * Deck-Dialog:
 *   A Hook (Preis oder Archetyp-Frage)  -> B stellt den Commander vor (Karte klappt auf)
 *   -> A "what actually wins?"  -> B zwei Schluesselkarten mit Begruendung (je eine Karte gross)
 *   -> A Preis + Frage an die Zuschauer
 */
export function deckDialogue(deck: Deck): TableScript {
  const a = analyzeDeck(deck);
  const seed = deck.commanders.map((c) => c.name).join("|");
  const price = Math.round(a.priceEur);
  const cards: TableCard[] = [];
  const lines: TableLine[] = [];

  // Karten: Commander (1-2), dann bis zu 2 Schluesselkarten
  const cmd = deck.commanders[0];
  const cmdAb = a.abilities[0] ?? a.ability ?? "";
  const cmdPara = realParas(cmd).find((p) => cmdAb && p.replace(/\([^)]*\)/g, "").includes(cmdAb.slice(0, 20).split(shortName(cmd.name)).join("").trim().slice(0, 12))) ?? realParas(cmd)[0];
  cards.push(deckCard(cmd, cmdPara ? [cmdPara] : []));
  const partner = deck.commanders[1];
  if (partner) cards.push(deckCard(partner, realParas(partner).slice(0, 1)));

  // Begruendungen wie im normalen Reel (src/llm/engine.ts), gleiche Begruendung nicht doppelt
  const keys = a.keyCards.slice(0, 3);
  const whyOf = (c: EnrichedCard) => a.engineWhy[c.name] ?? cardRole(c);
  const picked: EnrichedCard[] = [];
  for (const k of keys) {
    if (picked.length >= 2) break;
    const w = whyOf(k);
    // zweimal "costs N mana, so ..." klingt gleich -> lieber eine andere Karte
    if (picked.some((p) => whyOf(p).split(",")[0].replace(/\d+/g, "") === w.split(",")[0].replace(/\d+/g, ""))) continue;
    picked.push(k);
  }
  const keyIdx = picked.map((k) => {
    cards.push(deckCard(k, paraFor(k, whyOf(k))));
    return cards.length - 1;
  });

  const question = (a.archetypeId && DECK_QUESTION[a.archetypeId]) || "win so many games";
  const hook = pick(
    [
      { say: `Wait, how does this deck ${question}?`, big: `HOW DOES IT\n${question.toUpperCase()}?`, price: false },
      { say: `Hold on. This whole deck is only ${price} euros?`, big: `€${price}\nTHE WHOLE DECK`, price: true },
    ],
    seed
  );
  lines.push({
    who: "A",
    say: hook.say,
    gesture: "wait",
    play: cards.map((_, i) => i),
    headline: { kind: "hook", chip: (`${a.combo} · ${a.style}`.length <= 32 ? `${a.combo} · ${a.style}` : `${a.combo} commander deck`).toUpperCase(), big: hook.big },
  });

  const names = deck.commanders.map((c) => shortName(c.name));
  const meet = `Meet ${names.join(" and ")}.`;
  const ab = cmdPara ? abilitySay(cmdPara, cmd, 140) : "";
  lines.push({ who: "B", say: ab ? `${meet} ${end(cap(ab))}` : `${meet} A ${a.combo} ${a.style} commander.`, pop: 0, gesture: "point" });

  if (keyIdx.length) {
    lines.push({ who: "A", say: pick(["Okay, but what actually wins?", "Cool. So what's the engine?", "And what makes it tick?"], seed), gesture: "think", headline: { kind: "plan", chip: "THE GAME PLAN", lines: a.steps.map((x) => x.replace(/\bbigspells\b/g, "big spells")) } });
    keyIdx.forEach((ci, i) => {
      const k = picked[i];
      let why = whyOf(k);
      if (why.length > 95) why = trimClause(why, 90);
      const nm = shortName(k.name.split(" // ")[0]);
      lines.push({ who: "B", say: `${i === 0 ? "" : "And "}${nm} ${why}.`, pop: ci, gesture: "point" });
    });
  }

  const priciest = a.priciest && a.priciest.priceEur >= 5 ? a.priciest : null;
  lines.push({
    who: "A",
    // Preis-Hook schon gefragt -> nicht wiederholen
    say: hook.price ? "Okay, I'm building this. What would you swap first?" : `All that for ${price} euros? What would you swap first?`,
    gesture: "cheer",
    headline: {
      kind: "cta",
      chip: priciest ? `PRICIEST: ${shortName(priciest.name.split(" // ")[0]).toUpperCase()} €${priciest.priceEur.toFixed(0)}` : "",
      big: `€${price}\nWhat would\nyou swap?`,
    },
  });
  return { lines: fitBudget(lines), cards, colors: deck.colorIdentity, priceEur: a.priceEur };
}
