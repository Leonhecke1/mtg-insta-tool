import * as fs from "fs";
import * as path from "path";
import { config } from "../config";
import { cardImages, scryfall } from "../news/news";
import seedJson from "./seed.json";

/**
 * Commander Spellbook (commanderspellbook.com): oeffentliche, kostenlose API mit
 * allen bekannten Combos. Liefert Karten, Schritte, Ergebnis, Voraussetzungen,
 * Preis und Bracket. Kartenbilder und Oracle-Text kommen von Scryfall.
 */

const UA = "mtg-insta-tool/0.1 (+https://github.com/)";
const API = "https://backend.commanderspellbook.com";

export interface ComboCard {
  name: string;
  shortName: string;
  image?: string;
  art?: string;
  /** Oracle-Text; bei doppelseitigen/Split-Karten alle Seiten zeilenweise verbunden */
  oracle: string;
  typeLine: string;
  colors: string[];
  /** Faehigkeiten aus dem Kartentext, die fuer die Combo zaehlen (Oracle-Reihenfolge) */
  keyAbilities?: string[];
  /** keyAbilities zeilenweise verbunden (aeltere gespeicherte Combos haben nur das) */
  keyText?: string;
  /** Wo die Karte zu Beginn der Combo sein muss, als Text: ["on the battlefield"], ["in hand", "in the graveyard"] */
  zones?: string[];
  /** Zusatz-Zustand von Spellbook, z. B. "without summoning sickness", "exiled by Isochron Scepter" */
  state?: string;
  /** Karte muss der Commander sein */
  mustBeCommander?: boolean;
  /** Anzahl Exemplare (fast immer 1) */
  quantity?: number;
}

/**
 * Frei waehlbare Zusatzkarte ("template" bei Spellbook), z. B. "Persist Creature" oder
 * "Permanent Castable for {C}". Zaehlt als eigenes Combo-Teil: 2 Karten + 1 Vorlage = 3 Teile.
 */
export interface ComboRequirement {
  /** Name der Vorlage, wie Spellbook ihn fuehrt ("Persist Creature") */
  template: string;
  quantity: number;
  /** Zonen als Text, siehe ComboCard.zones */
  zones: string[];
  state?: string;
  mustBeCommander?: boolean;
  /** Scryfall-Suche, die passende Karten findet (zum Nachschlagen) */
  scryfallQuery?: string;
}

export interface Combo {
  id: string;
  url: string;
  cards: ComboCard[];
  /** Frei waehlbare Zusatzkarten (aeltere Daten: fehlt oder leer) */
  requires: ComboRequirement[];
  results: string[];
  steps: string[];
  /** Spellbooks easy-/notablePrerequisites, zeilenweise */
  prerequisites: string[];
  /** Benoetigtes Mana laut Spellbook ("{U}{U}{B}"), leer = keins/unbekannt */
  manaNeeded?: string;
  priceEur: number | null;
  bracketTag?: string;
  identity: string;
  popularity: number;
}

/** "https://commanderspellbook.com/combo/880-6529-6664/" oder "880-6529-6664" -> ID */
export function comboIdFrom(input: string): string | null {
  const m = input.trim().match(/(?:combo\/)?(\d+(?:-\d+)*(?:--\d+)?)\/?\s*$/);
  return m ? m[1] : null;
}

/** Fehler, bei dem der lokale Vorrat (seed.json) einspringen darf */
class SpellbookUnavailable extends Error {}

async function spellbook<T = any>(pathAndQuery: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${pathAndQuery}`, { headers: { "User-Agent": UA, Accept: "application/json" } });
  } catch (err) {
    throw new SpellbookUnavailable(`Commander Spellbook nicht erreichbar: ${err instanceof Error ? err.message : err}`);
  }
  const text = await res.text();
  let body: any = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* HTML-Fehlerseite */
  }
  if (res.status === 404) throw new Error("Combo auf Commander Spellbook nicht gefunden");
  if (!res.ok) {
    const why = body?.detail ?? text.replace(/<[^>]+>/g, " ").replace(/s+/g, " ").trim().slice(0, 160);
    console.warn(`[combo] Commander Spellbook ${res.status} fuer ${pathAndQuery.slice(0, 80)}: ${why}`);
    // 403/429/5xx: z. B. Sperre fuer Server-IPs -> lokaler Vorrat
    throw new SpellbookUnavailable(`Commander Spellbook ${res.status}${why ? `: ${why}` : ""}`);
  }
  return body as T;
}

/**
 * Lokaler Vorrat: ~500 beliebte Combos (2-3 Karten, Commander-legal, <= 40 EUR),
 * gleiches Format wie die API. Springt ein, wenn Spellbook den Server blockt.
 * Neu erzeugen: siehe README ("Combo-Vorrat aktualisieren").
 */
const SEED: any[] = seedJson as any[];

/** Karten, die automatisch gewaehlte Combos nicht enthalten duerfen */
const EXCLUDED_CARDS = ["Sol Ring"];

const shortName = (n: string) => n.split(" // ")[0].split(",")[0].trim();
const stripReminder = (t: string) => t.replace(/\([^)]*\)/g, "").replace(/[ \t]+/g, " ").trim();

// Woerter, die in fast jedem Kartentext stehen und nichts ueber den Zusammenhang sagen
const GENERIC = new Set(
  ("this that your with when whenever then each other target card control under player opponent creature permanent from into onto have more than " +
    "the and you for its may can are was not all one any own has his her get put out way")
    .split(" ")
);

// --- Faehigkeiten erkennen (keyAbilities) ---

/**
 * Grober Wortstamm: "lands"/"land", "creating"/"creates"/"create" -> "creat",
 * "untapping"/"untapped" -> "untap", "copies"/"copy" -> "copy", "dies"/"die" -> "di"
 */
function stemWord(w: string): string {
  let x = w.toLowerCase();
  x = x.length > 4 && x.endsWith("ies") ? x.slice(0, -3) + "y" : x.replace(/(ing|ed|es|s)$/, "");
  return x.replace(/e$/, "").replace(/([bdgklmnprt])\1$/, "$1");
}
const GENERIC2 = new Set([...GENERIC, "cardname", "artifact", "enchantment", "instead", "also", "there", "those", "them", "they", "it", "turn", "end", "step"]);
/** Woerter (ab 3 Buchstaben, ohne Allerweltswoerter) als Stamm + Manasymbole ("{C}" -> "{c}") */
function wordSet(s: string): Set<string> {
  const t = s.toLowerCase();
  const words = (t.match(/[a-z]{3,}/g) ?? []).filter((w) => !GENERIC2.has(w)).map(stemWord);
  const syms = t.match(/\{[^}]+\}/g) ?? [];
  return new Set([...words, ...syms]);
}
/** Verben, die einen Effekt ausmachen. Steht keines davon in den Schritten, ist die Faehigkeit wohl die falsche. */
const EFFECT_VERBS = new Set(
  ("add create draw untap return exile sacrifice destroy deal gain lose copy mill search discard cast scry surveil proliferate " +
    "double transform attach reveal shuffle win prevent regenerate populate investigate explore connive flicker fight phase " +
    "tutor amass venture manifest blink earthbend").split(" ").map(stemWord)
);
/** Trenner zwischen den Seiten doppelseitiger/Split-Karten in ComboCard.oracle */
const FACE_SEP = /\n\/\/\n/;
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Alle Schreibweisen eines Kartennamens: voller Name, Seiten bei DFC/Split, Kurzname vor dem Komma */
function nameVariants(name: string): string[] {
  const faces = name.split(" // ").map((x) => x.trim());
  const out = [name, ...faces, ...faces.map((f) => f.split(",")[0].trim())].filter((x) => x.length >= 3);
  return [...new Set(out)].sort((a, b) => b.length - a.length);
}
/** Kartennamen im Text durch " " ersetzen, damit "Sol Ring" nicht als Wortueberlappung zaehlt */
function scrubNames(text: string, names: string[]): string {
  return names.reduce((t, n) => t.replace(new RegExp(`(?<![A-Za-z])${escRe(n)}(?:'s)?(?![A-Za-z])`, "gi"), " cardname "), text);
}

type AbilityKind = "activated" | "triggered" | "spell" | "static" | "keyword";
interface ParsedAbility {
  /** Ausgabe-Text (ohne Erinnerungstext; Schluesselwoerter mit Erinnerungstext) */
  text: string;
  kind: AbilityKind;
  /** Teil, der den Effekt beschreibt (bei aktivierten: nach dem Doppelpunkt) */
  effect: string;
  /** Schluesselwoerter einer reinen Schluesselwort-Zeile ("persist", "haste") */
  keywords?: string[];
}

const ABILITY_WORD = /^[A-Z][A-Za-z' ]+ — (?=[A-Z])/;
const KEYWORD_LINE = /^[A-Za-z][A-Za-z -]*(?: \{[^}]+\}+| \d+)?(?:, [A-Za-z][A-Za-z -]*(?: \{[^}]+\}+| \d+)?)*$/;
const ACTIVATED = /^((?:[+−-]?\d+|[+−-]X)|[^.:"]*?(?:\{[^}]+\}|\b(?:tap|untap|sacrifice|discard|exile|pay|remove|exert|return|collect|put)\b)[^.:"]*?):\s*(.+)$/i;

/** Oracle-Text in Faehigkeiten zerlegen (ganze Zeilen; Modi "•" haengen an der Zeile davor) */
function parseAbilities(oracle: string, typeLine: string): ParsedAbility[] {
  const isSpell = /\b(Instant|Sorcery)\b/.test(typeLine) && !/\b(Creature|Artifact|Enchantment|Land|Planeswalker|Battle)\b/.test(typeLine.split("//")[0]);
  const lines = oracle
    .split(/\n/)
    .map((x) => x.trim())
    .filter(Boolean)
    .reduce<string[]>((acc, x) => (/^•/.test(x) && acc.length ? [...acc.slice(0, -1), `${acc[acc.length - 1]} ${x}`] : [...acc, x]), []);
  const out: ParsedAbility[] = [];
  for (const raw of lines) {
    const line = stripReminder(raw);
    if (!line) continue;
    // reine Schluesselwort-Zeile ("Flying, haste", "Persist", "Bestow {1}{G}"): nur relevant, wenn ein Schritt sie nennt
    if (KEYWORD_LINE.test(line) && line.split(" ").length <= 6) {
      const reminder = raw.match(/\(([^)]+)\)/)?.[1];
      const keywords = line.split(/,\s*/).map((k) => k.replace(/\s*(\{[^}]+\})+$|\s+\d+$/, "").trim().toLowerCase());
      out.push({ text: reminder && !line.includes(",") ? `${line} — ${reminder}` : line, kind: "keyword", effect: reminder ?? "", keywords });
      continue;
    }
    if (line.length <= 12) continue;
    const body = line.replace(ABILITY_WORD, "");
    if (/^(when|whenever|at)\b/i.test(body)) out.push({ text: line, kind: "triggered", effect: body });
    else {
      const m = body.match(ACTIVATED);
      if (m) out.push({ text: line, kind: "activated", effect: m[2] });
      else out.push({ text: line, kind: isSpell ? "spell" : "static", effect: body });
    }
  }
  return out;
}

/** Rolle der Karte in einem Schritt: Was tut die Karte dort? */
function stepRoles(step: string, names: string[], isSpell: boolean): Set<AbilityKind | "object"> {
  const roles = new Set<AbilityKind | "object">();
  const N = `(?:${names.map(escRe).join("|")})`;
  if (!new RegExp(`(?<![A-Za-z])${N}(?![A-Za-z])`, "i").test(step)) return roles;
  const t = (re: string) => new RegExp(re, "i").test(step);
  if (
    t(`\\bactivat\\w*\\s+(?:the\\s+|one of\\s+)?${N}`) ||
    t(`\\b(?:using|via)\\s+${N}`) ||
    t(`\\b(?:sacrific|discard|tap|untap|pay|remov|exil)\\w*\\b[^.]*?\\b(?:to|for|into)\\s+${N}(?!'s)(?![A-Za-z])`) ||
    t(`\\btap\\w*\\s+${N}\\s+(?:for\\b|to add|,?\\s*adding)`) ||
    t(`${N}'s\\s+(?:[+−-]\\d+|[+−-]X|first|second|mana|activated|loyalty)\\b`)
  )
    roles.add("activated");
  if (
    t(`${N}(?:'s?)?\\s+(?:[\\w-]+\\s+){0,3}?trigger`) ||
    t(`\\btrigger\\w*\\s+${N}`) ||
    t(`${N}\\s+(?:enters|dies|leaves|attacks|is put into|becomes|is dealt)`) ||
    t(`${N}'s\\s+(?:enters|etb|death|dies|landfall|attack)`)
  )
    roles.add("triggered");
  if (t(`\\b(?:cast|casts|casting|resolv\\w*|cop\\w+)\\s+(?:a\\s+)?(?:copy of\\s+|copies of\\s+)?${N}`) || t(`${N}\\s+resolves`)) {
    if (isSpell) roles.add("spell");
  }
  // "Resolve the Carrion Feeder ability": aktiviert oder ausgeloest, nicht statisch
  if (t(`${N}(?:'s)?\\s+abilit`)) roles.add("activated").add("triggered");
  if (t(`\\b(?:due to|because of|thanks to|by means of|replaced by)\\s+${N}`) || t(`${N}(?:'s)?\\s+(?:effect|replacement|static)`) || t(`^${N}\\s+(?!triggers?\\b|enters\\b|is\\b|was\\b|has\\b|will\\b)[a-z]+s\\b`))
    roles.add("static");
  if (!roles.size) roles.add("object");
  return roles;
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth"];
const ROMAN = ["I", "II", "III", "IV", "V", "VI"];
/**
 * Ausdruecklich genannte Faehigkeit: "Celes's second ability", "Grand Architect's first activated
 * ability", "Jace's first loyalty ability", "its third chapter ability" -> Index in abilities
 */
function ordinalTargets(steps: string[], names: string[], abilities: ParsedAbility[], otherNames: string[] = []): Set<number> {
  const out = new Set<number>();
  const N = `(?:${names.map(escRe).join("|")})`;
  const re = new RegExp(`(?:${N}'s?|\\bits)\\s+(first|second|third|fourth|fifth|sixth|last)\\s+(?:(activated|triggered|static|loyalty|mana|chapter)\\s+)?abilit`, "gi");
  const mentions = new RegExp(`(?<![A-Za-z])${N}(?![A-Za-z])`, "i");
  const anyName = new RegExp(`(?<![A-Za-z])(?:${[...names, ...otherNames].map(escRe).join("|")})(?![A-Za-z])`, "gi");
  for (const s of steps) {
    if (!mentions.test(s)) continue;
    for (const m of s.matchAll(re)) {
      // "its second ability": nur, wenn davor zuletzt DIESE Karte genannt wurde
      if (/^its\b/i.test(m[0])) {
        const before = [...s.slice(0, m.index).matchAll(anyName)].pop();
        if (!before || !mentions.test(before[0])) continue;
      }
      const which = m[1].toLowerCase();
      // "Activate Walking Ballista's second ability": gezaehlt werden die aktivierten Faehigkeiten
      const qual = (m[2] ?? (/\bactivat\w*\s+(?:the\s+)?$/i.test(s.slice(Math.max(0, (m.index ?? 0) - 16), m.index)) ? "activated" : "")).toLowerCase();
      const pool = abilities
        .map((a, i) => ({ a, i }))
        .filter(({ a }) =>
          qual === "chapter"
            ? /^[IVX]+(?:, [IVX]+)* —/.test(a.text)
            : qual === "loyalty"
              ? /^([+−-]?\d+|[+−-]X):/.test(a.text)
              : qual === "activated" || qual === "mana"
                ? a.kind === "activated" && (qual !== "mana" || /\badd\b/i.test(a.effect))
                : qual === "triggered"
                  ? a.kind === "triggered"
                  : qual === "static"
                    ? a.kind === "static"
                    : a.kind !== "keyword"
        );
      if (qual === "chapter" && which !== "last") {
        const roman = ROMAN[ORDINALS.indexOf(which)];
        const hit = pool.find(({ a }) => a.text.split(" —")[0].split(", ").includes(roman));
        if (hit) out.add(hit.i);
        continue;
      }
      const hit = which === "last" ? pool[pool.length - 1] : pool[ORDINALS.indexOf(which)];
      if (hit) out.add(hit.i);
    }
  }
  return out;
}

/** Spielmechaniken, deren Nennung in einem Schritt fast sicher auf die richtige Faehigkeit zeigt */
const MECHANICS = new Set(
  ("undying persist haste flash escape buyback dredge flashback unearth retrace convoke storm cascade landfall lifelink deathtouch " +
    "trample flying vigilance indestructible hexproof prowess soulbond evolve proliferate affinity improvise delve emerge exploit " +
    "fabricate modular sunburst riot surveil connive blitz dash ninjutsu madness overload replicate rebound suspend kicker entwine " +
    "echo cycling foretell disturb encore embalm eternalize aftermath equip reconfigure crew station toxic infect wither magecraft " +
    "constellation alliance heroic revolt morbid threshold metalcraft ferocious raid celebration bargain")
    .split(" ")
    .map(stemWord)
);

/**
 * Faehigkeiten (ganze Zeilen, Oracle-Reihenfolge), die fuer die Combo zaehlen.
 *
 * Vorgehen:
 *  1. Oracle-Text in Faehigkeiten zerlegen und einordnen: aktiviert ("{2}, {T}: ..."),
 *     ausgeloest ("When/Whenever/At ..."), Spruch (Spontanzauber/Hexerei), statisch,
 *     Schluesselwort-Zeile. DFC/Split: alle Seiten, Namen aller Seiten zaehlen.
 *  2. Jeden Combo-Schritt danach einordnen, was DIESE Karte dort tut: "Activate X ..." ->
 *     aktiviert, "X triggers ..." / "X enters, causing ..." -> ausgeloest, "Cast X" bei
 *     Spontanzaubern -> Spruch, "due to X" -> statisch; nur erwaehnt -> Objekt.
 *  3. Punkte: Woerter aus Schritten, in denen die Karte handelt, zaehlen 3x, aus Schritten,
 *     in denen sie nur vorkommt, 1x, Text der anderen Karten nur 0,5x (max. 2 Punkte).
 *     Passt die Art zur Rolle (+4). Hat die Faehigkeit Effekt-Verben ("create", "untap",
 *     "draw" ...), von denen keines in irgendeinem Schritt steht: -3.
 *     Kartennamen (auch "CARDNAME"-Bezuege) werden vorher entfernt, sonst zaehlt
 *     "Sol Ring" als Ueberlappung.
 *  4. Behalten: alles ab 45 % des Besten (mind. 2,5 Punkte), plus Faehigkeiten, deren Art
 *     zur Rolle passt und die Schritt-Woerter teilen. Hoechstens 3, mindestens 1.
 *
 * Der Text der anderen Karten bleibt als schwaches Signal, weil Spellbook implizite Effekte
 * oft nicht nennt (Peregrin Took: Ersatzeffekt "plus an additional Food token").
 *
 * @param typeLine optional; ohne ihn werden Spontanzauber/Hexereien nicht als "Spruch" erkannt
 */
export function keyAbilities(oracle: string, steps: string[], cardName: string, otherOracles: string[], typeLine = "", otherNames: string[] = []): string[] {
  const own = nameVariants(cardName);
  const isSpell = /\b(Instant|Sorcery)\b/.test(typeLine) && !/\b(Creature|Artifact|Enchantment|Land|Planeswalker|Battle)\b/.test(typeLine.split("//")[0]);
  const allNames = [...own, ...otherNames.flatMap(nameVariants)].sort((a, b) => b.length - a.length);
  // DFC/Split ("Revival // Revenge"): nennen die Schritte nur eine Seite, zaehlt nur deren Text
  const faceNames = cardName.split(" // ").map((x) => x.trim());
  const faceTexts = oracle.split(FACE_SEP);
  if (faceNames.length > 1 && faceTexts.length === faceNames.length) {
    const named = faceNames.map((f) => steps.some((s) => new RegExp(`(?<![A-Za-z])${escRe(f.split(",")[0].trim())}(?![A-Za-z])`, "i").test(s)));
    if (named.some(Boolean) && !named.every(Boolean)) oracle = faceTexts.filter((_, i) => named[i]).join("\n");
  }
  const abilities = parseAbilities(oracle.split(FACE_SEP).join("\n"), typeLine);
  if (!abilities.length) return [];
  const explicit = ordinalTargets(steps, own, abilities, otherNames.flatMap(nameVariants));
  const explicitKinds = new Set([...explicit].map((i) => abilities[i].kind));

  const roles = new Set<AbilityKind>();
  const actor: string[] = [];
  const object: string[] = [];
  for (const s of steps) {
    const r = stepRoles(s, own, isSpell);
    if (!r.size) continue;
    if (r.has("object")) object.push(s);
    else {
      actor.push(s);
      r.forEach((k) => k !== "object" && roles.add(k as AbilityKind));
    }
  }
  const mentioned = actor.length + object.length > 0;
  const clean = (s: string) => scrubNames(s, allNames);
  const actorWords = wordSet(clean(actor.join(" ")));
  const objectWords = wordSet(clean((mentioned ? object : steps).join(" ")));
  const allStepWords = wordSet(clean(steps.join(" ")));
  const otherWords = wordSet(clean(otherOracles.map(stripReminder).join(" ")));

  const scored = abilities.map((a, i) => {
    if (a.kind === "keyword") {
      // Schluesselwort nur, wenn ein Schritt es nennt ("persist returns it", "with haste")
      const hit = (a.keywords ?? []).some((k) => k.length >= 4 && allStepWords.has(stemWord(k)));
      return { a, i, score: hit ? 6 : -99, strong: hit };
    }
    // Verneinte Verben ("Creatures don't untap", "can't block") und "untap step" sagen nichts ueber den Effekt
    const negated = (s: string) => scrubNames(s, own).replace(/\b(?:don't|doesn't|can't|cannot|isn't|aren't)\s+\w+/gi, " ").replace(/\buntap steps?\b/gi, " ");
    const w = [...wordSet(negated(a.text))];
    const actorHits = w.filter((x) => actorWords.has(x)).length;
    const objectHits = w.filter((x) => objectWords.has(x) && !actorWords.has(x)).length;
    const otherHits = w.filter((x) => otherWords.has(x)).length;
    // "undying", "buyback", "landfall" ... im Schritt: sehr starkes Signal
    const mechanicHits = w.filter((x) => MECHANICS.has(x) && allStepWords.has(x)).length;
    // Art passt zur Rolle: zaehlt nur mit Wort-Treffern oder wenn es die einzige Faehigkeit dieser Art ist
    const sameKind = abilities.filter((b) => b.kind === a.kind).length;
    // Nennt ein Schritt die Faehigkeit ausdruecklich ("second ability"), bekommt nur diese den Rollen-Bonus
    const kindMatch = roles.has(a.kind) && !explicit.size && (actorHits + objectHits > 0 || sameKind === 1);
    const verbs = [...wordSet(negated(a.effect))].filter((x) => EFFECT_VERBS.has(x));
    const missing = verbs.filter((v) => !allStepWords.has(v)).length;
    const verbMiss = verbs.length > 0 && missing === verbs.length;
    const named = explicit.has(i);
    const score =
      3 * actorHits +
      objectHits +
      Math.min(2, 0.5 * otherHits) +
      3 * mechanicHits +
      (kindMatch ? 4 : 0) +
      (named ? 10 : 0) -
      // gleiche Art wie eine ausdruecklich genannte, aber nicht selbst genannt (Jace: +1 genannt -> -8 nicht)
      (!named && explicitKinds.has(a.kind) ? 6 : 0) -
      1.5 * missing -
      (verbMiss ? 3 : 0);
    return { a, i, score, strong: named || (kindMatch && actorHits > 0 && !verbMiss && !explicit.size) };
  });
  const best = Math.max(...scored.map((s) => s.score));
  let keep = scored.filter((s) => s.strong || (s.score >= 2.5 && s.score >= best * 0.45));
  if (!keep.length) keep = scored.filter((s) => s.score === best && s.score > -99).slice(0, 1);
  // Schluesselwort-Zeile, deren Wort eine andere behaltene Faehigkeit selbst vergibt
  // (Kiki-Jiki: "Haste" vs. "... That token has haste."): der Schritt meint die andere
  const others = keep.filter((s) => s.a.kind !== "keyword");
  if (others.length)
    keep = keep.filter(
      (s) => s.a.kind !== "keyword" || explicit.has(s.i) || !(s.a.keywords ?? []).every((k) => others.some((o) => new RegExp(`\\b${escRe(k)}\\b`, "i").test(o.a.text)))
    );
  // nur deutlich schwaechere Zweitfaehigkeiten weglassen (so wenig markieren wie noetig)
  const top = Math.max(...keep.map((s) => s.score));
  keep = keep.filter((s) => s.strong || s.score >= top * 0.6 || keep.length === 1);
  return keep
    .sort((x, y) => y.score - x.score)
    .slice(0, 3)
    .sort((x, y) => x.i - y.i)
    .map((s) => s.a.text);
}

// --- Voraussetzungen (Zonen, Vorlagen, Teile-Anzahl) ---

const ZONE_TEXT: Record<string, string> = {
  B: "on the battlefield",
  H: "in hand",
  G: "in the graveyard",
  L: "in the library",
  E: "in exile",
  C: "in the command zone",
};
const STATE_KEYS = ["battlefieldCardState", "exileCardState", "graveyardCardState", "libraryCardState"];

/** Zone/Zustand/Menge einer Karte oder Vorlage aus API bzw. Seed (fehlende Felder -> leer) */
function placementOf(x: any): { zones: string[]; state?: string; mustBeCommander?: boolean; quantity: number } {
  const zones = (Array.isArray(x?.zoneLocations) ? x.zoneLocations : []).map((z: string) => ZONE_TEXT[z]).filter(Boolean);
  const state = STATE_KEYS.map((k) => String(x?.[k] ?? "").trim()).filter(Boolean).join(", ") || undefined;
  return { zones, state, mustBeCommander: x?.mustBeCommander ? true : undefined, quantity: Number(x?.quantity) || 1 };
}

/**
 * Frei waehlbare Zusatzkarten. Aeltere Seed-Eintraege ohne "requires": aus der ID ableiten
 * ("513-5034--46": alles nach "--" sind Vorlagen-IDs).
 */
function requirementsOf(v: any): ComboRequirement[] {
  if (Array.isArray(v.requires)) {
    return v.requires
      .filter((r: any) => r?.template?.name)
      .map((r: any) => ({ template: String(r.template.name).trim(), ...placementOf(r), scryfallQuery: r.template.scryfallQuery || undefined }));
  }
  const tail = String(v.id ?? "").split("--")[1];
  return tail ? tail.split("-").filter(Boolean).map(() => ({ template: "extra card (see Commander Spellbook)", quantity: 1, zones: [] })) : [];
}

const JOINABLE_STATE = /^(with|without|attached|as|naming|copying|exiled|not|tapped|untapped|face)\b/i;

/**
 * Wo eine Karte/Vorlage liegen muss, als Text:
 *  "on the battlefield", "in hand or on the battlefield", "as your commander",
 *  "exiled by Isochron Scepter", "on the battlefield without summoning sickness".
 * Leerer String, wenn Spellbook nichts angibt (aeltere Daten).
 */
export function comboPlacementText(p: { zones?: string[]; state?: string; mustBeCommander?: boolean }): string {
  const zones = p.zones ?? [];
  const state = (p.state ?? "").trim();
  if (/^exiled\b/i.test(state)) return state;
  let s = p.mustBeCommander ? (zones.length === 1 && zones[0] === ZONE_TEXT.B ? `as your commander ${ZONE_TEXT.B}` : "as your commander") : zones.join(" or ");
  if (state) s = `${s} ${JOINABLE_STATE.test(state) ? state : `(${state})`}`;
  return s.trim();
}

/** Eine Vorlage als Text: "any Persist Creature on the battlefield", "2× Mana Dork in hand" */
export function comboRequirementText(r: ComboRequirement): string {
  const where = comboPlacementText(r);
  return `${r.quantity > 1 ? `${r.quantity}× ${r.template}` : `any ${r.template}`}${where ? ` ${where}` : ""}`;
}

/**
 * Anzahl der Combo-Teile. Ehrlich gezaehlt: benannte Karten PLUS frei waehlbare Zusatzkarten.
 *   Hullbreaker Horror + Sol Ring + "Permanent Castable for {C}" -> { cards: 2, flexible: 1, total: 3 }
 */
export function comboPieceCount(c: Pick<Combo, "cards"> & { requires?: ComboRequirement[] }): { cards: number; flexible: number; total: number } {
  const cards = c.cards.reduce((n, x) => n + (x.quantity ?? 1), 0);
  const flexible = (c.requires ?? []).reduce((n, r) => n + (r.quantity || 1), 0);
  return { cards, flexible, total: cards + flexible };
}

/** "2-card combo" bzw. "3-card combo (2 named + 1 of your choice)" */
export function comboCountLabel(c: Pick<Combo, "cards"> & { requires?: ComboRequirement[] }): string {
  const { cards, flexible, total } = comboPieceCount(c);
  return flexible ? `${total}-card combo (${cards} named + ${flexible} of your choice)` : `${total}-card combo`;
}

/** Karten, deren Ausgangslage erwaehnenswert ist (nicht einfach "auf dem Feld"/"auf der Hand") */
function unusualPlacement(card: ComboCard): string {
  const p = comboPlacementText(card);
  if (!p || (!card.state && !card.mustBeCommander && (p === ZONE_TEXT.B || p === ZONE_TEXT.H))) return "";
  return `${card.shortName} ${p}`;
}

const capFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Text auf hoechstens max Zeichen kuerzen, aber nie mitten im Wort und moeglichst an einer
 * Satzgrenze: zuerst ganze Saetze, dann Nebensatz-Grenzen (", " "; " " (" " — "), sonst
 * Wortgrenze; nie mit "and", "an", "the", "plus" ... enden.
 *   "You have a number of cards in hand that is above your maximum hand size, one of which must be a land card"
 *   -> (60) "You have a number of cards in hand that is above your maximum hand size"
 */
export function shortenAtClause(s: string, max: number): string {
  const t = s.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const at = (re: RegExp) => {
    let best = -1;
    for (const m of cut.matchAll(re)) if ((m.index ?? 0) <= max) best = m.index ?? best;
    return best;
  };
  let end = at(/[.!?](?=\s)/g);
  if (end < max * 0.4) end = at(/,\s|;\s|\s\(|\s[—–-]\s/g);
  let out = end >= max * 0.4 ? t.slice(0, end) : cut.replace(/\s+\S*$/, "");
  while (/\s(a|an|the|and|or|plus|with|for|of|to|from|into|onto|your|that|which|who|is|are|in|on|at|as|by|if|then|its|their)$/i.test(out)) out = out.replace(/\s+\S+$/, "");
  return out.replace(/[,;:\s]+$/, "");
}

/**
 * Alles, was die Combo ausser den benannten Karten braucht, als kurze Anzeige-Zeilen
 * (Englisch, ohne Punkt am Ende), in dieser Reihenfolge:
 *  1. frei waehlbare Zusatzkarten:  "Any Persist Creature on the battlefield"
 *  2. besondere Ausgangslagen:      "Kiki-Jiki in the library", "Krenko as your commander on the battlefield",
 *                                   "Dramatic Reversal exiled by Isochron Scepter"
 *  3. Spellbook-Voraussetzungen:    "You control another Zombie"
 *  4. optional Mana:                "Mana: {U}{U}{B}"  (nur mit { mana: true })
 * Leeres Array = die Combo braucht nichts weiter. Fuer Caption und Reel-Anzeige.
 */
export function comboRequirementLines(c: Combo, opts: { max?: number; mana?: boolean; maxLen?: number } = {}): string[] {
  const lines = [
    ...(c.requires ?? []).map((r) => capFirst(comboRequirementText(r))),
    ...c.cards.map(unusualPlacement).filter(Boolean),
    ...(c.prerequisites ?? []),
    ...(opts.mana && c.manaNeeded ? [`Mana: ${c.manaNeeded}`] : []),
  ].map((l) => {
    const t = l.trim().replace(/\.$/, "");
    return opts.maxLen ? shortenAtClause(t, opts.maxLen) : t;
  });
  const seen = new Set<string>();
  return lines.filter((l) => l && !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase())).slice(0, opts.max ?? 6);
}

/** Vorlagen, die als "vage" gelten (fuer die automatische Auswahl gemieden) */
function vagueRequirements(v: any): boolean {
  const req = requirementsOf(v);
  const flexible = req.reduce((n, r) => n + r.quantity, 0);
  const prereq = `${v.easyPrerequisites ?? ""}\n${v.notablePrerequisites ?? ""}`.trim();
  return (
    flexible > 1 ||
    req.some((r) => r.template.length > 45 || /see Commander Spellbook/.test(r.template)) ||
    prereq.length > 220 ||
    prereq.split("\n").filter(Boolean).length > 3
  );
}

/** Spellbook-Variante (API oder Seed) + Kartendaten -> Combo. Exportiert fuer scripts/test-key-abilities.ts */
export function toCombo(v: any, cards: ComboCard[]): Combo {
  const steps = String(v.description ?? "")
    .split("\n")
    .map((l: string) => l.trim())
    .filter(Boolean);
  const prereq = [v.easyPrerequisites, v.notablePrerequisites]
    .flatMap((p: string | undefined) => String(p ?? "").split("\n"))
    .map((l) => l.trim())
    .filter(Boolean);
  // Zone/Zustand je Karte aus "uses" (fehlt bei aelteren Seeds -> bleibt leer)
  const uses: any[] = Array.isArray(v.uses) ? v.uses : [];
  return {
    id: v.id,
    url: `https://commanderspellbook.com/combo/${v.id}/`,
    cards: cards.map((c) => {
      const others = cards.filter((o) => o !== c);
      const abilities = keyAbilities(c.oracle, steps, c.name, others.map((o) => o.oracle), c.typeLine, others.map((o) => o.name));
      const u = uses.find((x) => x?.card?.name === c.name);
      const p = u ? placementOf(u) : null;
      return {
        ...c,
        keyAbilities: abilities,
        keyText: abilities.join("\n") || undefined,
        ...(p ? { zones: p.zones, state: p.state, mustBeCommander: p.mustBeCommander, quantity: p.quantity } : {}),
      };
    }),
    requires: requirementsOf(v),
    results: (v.produces ?? []).map((p: any) => p.feature?.name).filter(Boolean),
    steps,
    prerequisites: prereq,
    manaNeeded: String(v.manaNeeded ?? "").trim() || undefined,
    priceEur: v.prices?.cardmarket ? Number(v.prices.cardmarket) : null,
    bracketTag: v.bracketTag,
    identity: v.identity ?? "",
    popularity: v.popularity ?? 0,
  };
}

/** Scryfall-Kartenobjekt -> ComboCard (DFC/Split: Oracle aller Seiten zeilenweise) */
export function scryfallToComboCard(name: string, c: any): ComboCard {
  // Split-Karten haben oben einen leeren oracle_text, der Text steht in den Seiten
  const oracleText: string = c?.oracle_text || (c?.card_faces?.map((f: any) => f.oracle_text ?? "").join("\n//\n") ?? "");
  return {
    name,
    shortName: shortName(name),
    ...(c ? cardImages(c) : {}),
    oracle: oracleText,
    typeLine: c?.type_line ?? c?.card_faces?.map((f: any) => f.type_line).join(" // ") ?? "",
    colors: c?.color_identity ?? [],
  };
}

/** Kartendaten (Bild, Oracle) gesammelt in EINER Scryfall-Anfrage */
export async function loadComboCards(names: string[]): Promise<ComboCard[]> {
  const r: any = await scryfall("https://api.scryfall.com/cards/collection", {
    method: "POST",
    // Scryfall findet "Revival // Revenge" nicht ueber den vollen Namen, nur ueber die Vorderseite
    body: { identifiers: names.map((name) => ({ name: name.split(" // ")[0] })) },
  });
  const byName = new Map<string, any>((r.data ?? []).map((c: any) => [c.name, c]));
  return names.map((name) =>
    scryfallToComboCard(name, byName.get(name) ?? [...byName.values()].find((x: any) => x.name.startsWith(name.split(" // ")[0])))
  );
}

export async function fetchCombo(idOrUrl: string): Promise<Combo> {
  const id = comboIdFrom(idOrUrl);
  if (!id) throw new Error("Bitte einen Commander-Spellbook-Link oder eine Combo-ID angeben");
  let v: any;
  try {
    v = await spellbook(`/variants/${encodeURIComponent(id)}/`);
  } catch (err) {
    if (!(err instanceof SpellbookUnavailable)) throw err;
    v = SEED.find((x) => x.id === id);
    if (!v) throw new Error(`${err.message}. Diese Combo ist nicht im lokalen Vorrat, Feld leer lassen für eine automatische Combo.`);
    console.warn(`[combo] ${id} aus dem lokalen Vorrat`);
  }
  const names: string[] = (v.uses ?? []).map((u: any) => u.card?.name).filter(Boolean);
  return toCombo(v, await loadComboCards(names));
}

// --- automatische Auswahl ---

const postedFile = () => path.join(config.dataDir, "combos-posted.json");
function posted(): string[] {
  try {
    return JSON.parse(fs.readFileSync(postedFile(), "utf8"));
  } catch {
    return [];
  }
}
export function markComboUsed(id: string): void {
  const list = [...new Set([...posted(), id])];
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(postedFile(), JSON.stringify(list));
}

/**
 * Beliebte, gut erklaerbare Combo, die noch nicht verwendet wurde:
 * 2-3 Karten, Commander-legal, bezahlbar. Kartennamen-Paare werden nicht
 * doppelt genommen (Spellbook hat viele Varianten derselben Combo).
 * Bevorzugt Combos ohne frei waehlbare Zusatzkarte ("Any Persist Creature"); mit genau
 * einer nur als Ausweichloesung, vage Voraussetzungen (2+ Zusatzkarten, lange
 * Bedingungen) nie.
 */
export async function pickCombo(maxPriceEur: number): Promise<Combo> {
  const used = new Set(posted());
  const q = `cards<=3 legal:commander price<=${Math.round(maxPriceEur)}`;
  const pages: (() => Promise<any[]>)[] = [0, 50, 100, 150].map((offset) => async () =>
    (await spellbook<any>(`/variants/?q=${encodeURIComponent(q)}&ordering=-popularity&limit=50&offset=${offset}`)).results ?? []
  );
  // Fallback: lokaler Vorrat, nach Beliebtheit sortiert und im Budget
  const fromSeed = async () =>
    SEED.filter((v) => v.prices?.cardmarket == null || Number(v.prices.cardmarket) <= maxPriceEur).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));
  let usingSeed = false;
  for (let i = 0; i < pages.length; i++) {
    let results: any[];
    try {
      results = usingSeed ? [] : await pages[i]();
    } catch (err) {
      if (!(err instanceof SpellbookUnavailable)) throw err;
      console.warn(`[combo] ${err.message} -> lokaler Vorrat`);
      usingSeed = true;
      results = await fromSeed();
      i = pages.length; // nach dem Vorrat nicht weiter blaettern
    }
    // Combos ohne frei waehlbare Zusatzkarte zuerst; mit genau einer (nicht vagen) nur,
    // wenn auf der ganzen Seite keine ohne zu finden ist
    let withTemplate: any = null;
    for (const v of results) {
      const names = (v.uses ?? []).map((u: any) => u.card?.name).sort().join("+");
      if (used.has(v.id) || used.has(names)) continue;
      // Sol Ring gehoert fuer floating.mana verboten, also auch nicht in Combos
      if (EXCLUDED_CARDS.some((x) => names.split("+").includes(x))) continue;
      // Max. Bracket 3: keine "Ruthless"- (R, cEDH) und "Powerful"-Combos (P) automatisch
      if (["R", "P"].includes(v.bracketTag)) continue;
      if (!(v.description ?? "").trim() || !(v.produces ?? []).length) continue;
      // vage Voraussetzungen (mehrere Zusatzkarten, lange Bedingungen) gar nicht automatisch
      if (vagueRequirements(v)) continue;
      if (requirementsOf(v).length) {
        withTemplate ??= v;
        continue;
      }
      used.add(names);
      return toCombo(v, await loadComboCards((v.uses ?? []).map((u: any) => u.card?.name)));
    }
    if (withTemplate) {
      return toCombo(withTemplate, await loadComboCards((withTemplate.uses ?? []).map((u: any) => u.card?.name)));
    }
  }
  throw new Error("Keine passende neue Combo gefunden");
}

/** Auch Kartennamen-Kombination merken, damit Varianten nicht wiederkommen */
export function markComboPosted(c: Combo): void {
  markComboUsed(c.id);
  markComboUsed(c.cards.map((x) => x.name).sort().join("+"));
}
