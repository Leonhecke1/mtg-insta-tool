import { Combo, comboPieceCount, comboRequirementLines } from "../../combos/spellbook";
import { Deck, EnrichedCard } from "../../types";
import { analyzeDeck, cardRole, engineClaim, shortName } from "../../llm/fallback";
import { end, lcFirst } from "../../skills/narration";
import { NUM, trimClause } from "../comboReel";
import { abilityGist } from "../detailKit";
import { comboWeaknessLine, CounterplayItem, pickCounterplay } from "../../combos/counterplay";
import { ComboWin, comboWinTail } from "../../combos/finisher";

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
  kind: "hook" | "needs" | "loop" | "result" | "cta" | "deck" | "plan" | "stop";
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
  /** "How to stop it": Zielkarte (pop) mit Fadenkreuz/Symbol + bis zu 2 Antworten */
  stop?: StopInfo;
  /** "+ WIN CON": die Zeile zeigt die Siegkarte (pop = deren Index in TableScript.cards), sie zaehlt nicht als Combo-Teil */
  finisher?: FinisherInfo;
}

/** Siegkarte (finisher.ts) im Tisch-Reel */
export interface FinisherInfo {
  /** Index in TableScript.cards */
  card: number;
  name: string;
  /** sprechbarer Grund, z. B. "every creature death drains each opponent for 1" */
  how: string;
  /** Ergebnis der Combo, das sie ausnutzt ("Infinite death triggers") */
  uses: string;
}

export interface StopRow {
  kind: CounterplayItem["kind"];
  answer: string;
  when?: string;
  sub?: string;
}
export interface StopInfo {
  /** Art der besten Antwort: removal -> Fadenkreuz, sonst Symbol */
  kind: CounterplayItem["kind"];
  /** Fadenkreuz nur, wenn die beste Antwort genau diese Karte entfernt */
  crosshair: boolean;
  rows: StopRow[];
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
  // "using the the Spiritdancer" (Kurzname nach "the"), "was dealt dealt" (Tippfehler bei Spellbook)
  t = t.replace(/\b(the|a|an|to|of|is|dealt)\s+\1\b/gi, "$1");
  // gesprochener Schritt: lieber etwas laenger als den entscheidenden Nebensatz abschneiden
  if (t.length > 134) t = trimClause(t, 130);
  // "{C}{C}" klingt vorgelesen wie "colorless colorless" -> "two colorless mana"
  t = t.replace(/(?:\{C\}){2,}/g, (m) => `${(NUM[m.length / 3] ?? String(m.length / 3)).toLowerCase()} colorless mana`);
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

/** Siegkarte als TableCard (Faehigkeit fuer den Textmarker aus finisher.ts), null ohne Karte */
export function finisherTableCard(win: ComboWin | undefined): TableCard | null {
  if (!win?.card || win.info.kind !== "finisher") return null;
  const k = win.card;
  return { name: k.name, shortName: k.shortName, image: k.image ?? null, oracle: k.oracle, abilities: win.abilities };
}

/**
 * Wiederverwendbarer Beat "Und wie gewinne ich damit?" (auch fuer das 3D-Tisch-Reel):
 *   A fragt, B legt die Siegkarte auf den Tisch, sie klappt gross auf (Faehigkeit markiert).
 * cardIndex = Index der Siegkarte in TableScript.cards (siehe finisherTableCard).
 */
export function finisherLines(c: Pick<Combo, "id">, win: ComboWin, cardIndex: number): TableLine[] {
  if (win.info.kind !== "finisher" || !win.card) return [];
  const f = win.info.finisher;
  const k = win.card;
  const name = k.name.includes(",") ? k.shortName : k.name;
  const finisher: FinisherInfo = { card: cardIndex, name: k.name, how: f.how, uses: f.uses };
  return [
    { who: "A", say: pick(["Okay, but how do I actually win with that?", "Cool, but how does that actually win?", "Sure, but how do I win with it?"], c.id + "w"), gesture: "think" },
    { who: "B", say: `Add ${name}. ${cap(f.how)}.`, pop: cardIndex, play: [cardIndex], gesture: "present", finisher },
  ];
}

/**
 * Combo-Dialog:
 *   A Hook ("Wait, three cards give you infinite mana?") - B spielt dabei alle Karten aus
 *   [B Voraussetzung]  -> B erklaert den Loop Schritt fuer Schritt, jede handelnde Karte klappt
 *   einmal gross auf (Faehigkeit markiert)  -> A fragt nach, B loest auf
 *   -> [A "how do I win?", B legt die Siegkarte (finisher.ts), nur wenn win mitgegeben wird]
 *   -> [A "how do I stop it?", B Konterspiel]  -> A: Preis + Frage
 * Ohne win (z. B. 3D-Tisch-Reel, das es noch nicht laedt) bleibt alles wie vorher.
 */
export function comboDialogue(c: Combo, win?: ComboWin): TableScript {
  const { total: n } = comboPieceCount(c);
  const names = c.cards.map((k) => k.name);
  const nick = nicknames(names);
  const results = bestResults(c);
  const res = results[0];
  const lower = lcFirst(res);
  const infinite = /^(near-)?infinite/i.test(res);
  const num = (NUM[n] ?? String(n)).toLowerCase();
  const lines: TableLine[] = [];

  // Ergebnis "Lock" bzw. als Verb ("Draw the game", "Exile your library"): "you get lock" / "you get draw the game" waere falsch
  const lock = /^lock$/i.test(res);
  const verb = !infinite && /^(win|draw|lose|exile|prevent|put|mill|deal|destroy|return|create|copy|take|cast|untap|sacrifice|gain)\b/i.test(res);
  const hookSay = /win the game/i.test(res)
    ? `Wait, ${num} cards and you just win?`
    : infinite
      ? `Wait, ${num} cards give you ${lower}?`
      : lock
        ? `Wait, ${num} cards lock out the whole table?`
        : `Wait, ${num} cards and you ${verb ? "" : "get "}${trimClause(lower, 40)}?`;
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
    : lock
      ? "Then the whole table is locked."
      : `Then you ${/^win/i.test(res) || verb ? lower : `get ${lower}`}.`;
  // Konterspiel (counterplay.ts): A fragt nach der Schwachstelle, B zeigt die Zielkarte.
  // Dafuer faellt A's Rueckfrage vor dem Ergebnis weg (Laenge ~35 s), B sagt es direkt.
  const stops = pickCounterplay(c, 2);
  if (!stops.length) lines.push({ who: "A", say: infinite ? pick(["So it just never stops?", "Wait, it loops forever?"], c.id + "r") : "And that's it?", gesture: "ask" });
  const resLead = stops.length ? (infinite ? "And it never stops." : "And that's it.") : infinite ? "Never." : "That's it.";
  // Wie gewinnt man? Siegkarte als eigener Beat, sonst ein kurzer Nachsatz ("That's game.")
  const finCard = finisherTableCard(win);
  const tail = !win || finCard ? "" : win.info.kind === "finisher" ? `To win, add ${win.info.finisher.card}.` : comboWinTail(win.info, res);
  lines.push({ who: "B", say: `${resLead} ${resSay}${tail ? ` ${tail}` : ""}`, gesture: "present", headline: { kind: "result", chip: "RESULT", big: infinite ? "∞" : "", lines: results.slice(0, 3) } });
  const cards = comboCards(c);
  if (win && finCard) {
    cards.push(finCard);
    lines.push(...finisherLines(c, win, cards.length - 1));
  }
  if (stops.length) {
    const top = stops[0];
    const target = stops.find((x) => x.card != null)?.card;
    const rows: StopRow[] = stops.map((it) => ({
      kind: it.kind,
      answer: it.answer,
      when: it.when && /^(in response|before combat|before it starts)$/.test(it.when) ? it.when : undefined,
      sub: [it.why ?? it.hint, it.examples?.length ? `e.g. ${it.examples.slice(0, 2).join(", ")}` : ""].filter(Boolean).join(" · ") || undefined,
    }));
    const stopQ = finCard ? ["And how do I stop it?", "Fair. And how do I stop it?", "And if it's used against me?"] : ["Okay, but how do I stop it?", "Cool. And how do I stop it?", "Okay, so how do I shut it down?"];
    lines.push({ who: "A", say: pick(stopQ, c.id + "s"), gesture: "think", headline: { kind: "stop", chip: "HOW TO STOP IT", big: "HOW DO I\nSTOP IT?" } });
    lines.push({
      who: "B",
      say: comboWeaknessLine(c, { short: true }),
      gesture: "point",
      ...(target != null
        ? { pop: target, stop: { kind: top.kind, crosshair: top.kind === "removal" && top.card === target, rows } }
        : { headline: { kind: "stop" as const, chip: "HOW TO STOP IT", lines: rows.map((r) => r.answer + (r.when ? ` ${r.when}` : "")) } }),
    });
  }

  const price = c.priceEur;
  lines.push({
    who: "A",
    say: price != null ? `All that for ${euros(price)}? Would you run it?` : "Okay, I'm stealing this. Would you run it?",
    gesture: "cheer",
    headline: { kind: "cta", chip: price != null ? `WHOLE COMBO ≈ €${price.toFixed(2)}` : "", big: "Would you\nrun this?" },
  });
  return { lines: fitBudget(lines), cards, colors: c.identity.split("").filter((x) => "WUBRG".includes(x)), priceEur: price };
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

const stripRem = (s: string) => s.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();

/**
 * Faehigkeit eines Partners/Backgrounds, die man erklaeren sollte (Idee aus partnerAbility()
 * in deckReelDetail.ts): keine Partner-/Background-Zeile, keine reinen Keywords, ausgeloeste
 * oder aktivierte Faehigkeiten zuerst.
 */
function partnerAbility(card: EnrichedCard): string | null {
  const lines = (card.oracleText ?? "")
    .split(" // ")[0]
    .split("\n")
    .map(stripRem)
    .filter((l) => l.length > 12)
    .filter((l) => !/^(Partner|Choose a Background|Friends forever|Doctor's companion|This spell can't be countered)\b/i.test(l))
    .filter((l) => !/^[A-Za-z ]+(, [A-Za-z ]+)*$/.test(l) || l.split(" ").length > 4);
  return lines.find((l) => /^(When|Whenever|At the beginning)|:/.test(l)) ?? lines[0] ?? null;
}

/** Ein kurzer Satz zur Faehigkeit ("Gilanra: tap it to add green ..."), hoechstens ~95 Zeichen */
function gistSay(ability: string, c: EnrichedCard): string {
  const nm = shortName(c.name);
  // Background: `Commander creatures you own have "When this creature enters ..."` -> die verliehene Faehigkeit erklaeren
  ability = ability.replace(/^Commander creatures you own have "(.+)"\.?$/s, (_, x: string) => x.replace(/\b(this creature|it)\b/i, "your commander"));
  const g = end(abilityGist(stripRem(ability), { name: c.name, shortName: nm }));
  let s = /^It /.test(g) ? `${nm} ${g.slice(3)}` : `${nm}: ${lcFirst(g)}`;
  // Kartentext nennt oft nur den Namensanfang ("Vial Smasher deals ...")
  const two = nm.split(/\s+/).slice(0, 2).join(" ");
  if (two !== nm) s = s.replace(new RegExp(`(?<=.)\\b${two}\\b(?! the)`, "g"), "it");
  s = s.replace(/ or (a|any) planeswalker (that player|they) controls?/g, "");
  // nur der erste Satz und der ist sehr kurz ("tap it to add {G}") -> zweiten Satz dazu, der traegt oft den Witz
  const sentences = stripRem(ability).split(/(?<=[.!?])\s+/);
  if (s.length < 50 && sentences.length > 1) {
    const second = end(sentences[1].split(c.name).join("it").split(nm).join("it").replace(/\bthis mana\b/g, "that mana"));
    if (s.length + second.length <= 125) s = `${s} ${second}`;
  }
  if (s.length > 125) s = end(trimClause(s, 92));
  // nach dem Kuerzen kein einzelnes Anfuehrungszeichen stehen lassen
  if ((s.match(/"/g) ?? []).length % 2) s = s.replace(/"/g, "");
  return s;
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

  // Karten: Commander + Partner/Background (beide mit eigener markierter Faehigkeit), dann Schluesselkarten.
  // Der Commander, dessen Text die Engine traegt, kommt zuerst (engineClaim, wie im Detail-Stil).
  const claim = engineClaim(deck);
  // Background nie als Hauptfigur vorstellen, wenn es einen Kreatur-Commander gibt (Satz/Zeile des Claims gelten dann nicht)
  const isBg = (c: EnrichedCard) => /\bBackground\b/.test(c.typeLine ?? "");
  let cmd = deck.commanders.find((c) => c.name === claim.commander) ?? deck.commanders[0];
  if (isBg(cmd)) cmd = deck.commanders.find((c) => !isBg(c)) ?? cmd;
  const claimOk = cmd.name === claim.commander;
  const cmdPara = (claimOk && claim.line && realParas(cmd).find((p) => stripRem(p).startsWith(stripRem(claim.line!).slice(0, 24)))) || partnerAbility(cmd) || realParas(cmd)[0];
  cards.push(deckCard(cmd, cmdPara ? [cmdPara] : []));
  const partner = deck.commanders.find((c) => c !== cmd) ?? null;
  const partnerPara = partner ? partnerAbility(partner) : null;
  if (partner) cards.push(deckCard(partner, partnerPara ? [realParas(partner).find((p) => stripRem(p).startsWith(partnerPara.slice(0, 24))) ?? partnerPara] : []));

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
      // "only 642 euros?" klingt falsch: Preis-Hook nur fuer guenstige Decks
      ...(price <= 150 ? [{ say: `Hold on. This whole deck is only ${price} euros?`, big: `€${price}\nTHE WHOLE DECK`, price: true }] : []),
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

  // B stellt beide Commander vor; jeder klappt mit seiner Faehigkeit auf, gesprochen wird nur der Kern
  const cmdShort = shortName(cmd.name);
  const names = [cmdShort, ...(partner ? [shortName(partner.name)] : [])];
  const cmdGist = (claimOk ? claim.commanderSay : undefined) ?? (cmdPara ? gistSay(cmdPara, cmd) : null);
  lines.push({ who: "B", say: `Meet ${names.join(" and ")}. ${cmdGist ?? `${cmdShort} runs the show.`}`, pop: 0, gesture: "point" });
  if (partner) {
    const pShort = shortName(partner.name);
    const g = partnerPara ? gistSay(partnerPara, partner) : null;
    lines.push({ who: "B", say: g ? (g.startsWith(pShort) ? g : `And ${g}`) : `And ${pShort} rides along as the partner.`, pop: 1, gesture: "present" });
  }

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
  // Deck-Reel <= ~30 s: zu lang -> zweite Schluesselkarte weglassen (Commander bleiben immer drin)
  const DECK_BUDGET = 470;
  let out = lines;
  const lastKey = () => out.map((l, i) => (l.pop != null && l.pop >= (partner ? 2 : 1) ? i : -1)).filter((i) => i >= 0);
  while (spoken(out) > DECK_BUDGET && lastKey().length > 1) {
    const drop = lastKey().pop()!;
    out = out.filter((_, i) => i !== drop);
  }
  // weggelassene Schluesselkarten auch nicht auf den Tisch legen
  const nCmd = partner ? 2 : 1;
  while (cards.length > nCmd && !out.some((l) => l.pop === cards.length - 1)) cards.pop();
  out[0] = { ...out[0], play: cards.map((_, i) => i) };
  return { lines: fitBudget(out), cards, colors: deck.colorIdentity, priceEur: a.priceEur };
}
