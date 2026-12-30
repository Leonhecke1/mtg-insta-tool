import { Deck, EnrichedCard, GeneratedTexts } from "../types";
import { colorComboName } from "../render/theme";
import { commanderDisplayName, formatEur } from "../render/components";
import { isArtifactOrEnchantment, isCreature, isInstant, isLand, isSorcery, manaValue } from "../render/classify";
import { findEngine } from "./engine";

/**
 * Regelbasierte Deck-Texte ohne LLM (kostenlos). Liest Archetyp,
 * Schluesselkarten und Deck-Statistik aus Oracle-Texten und Typzeilen ab und
 * fuellt damit Vorlagen. Formulierungen werden pro Commander deterministisch
 * variiert, damit nicht jeder Post gleich klingt. Stilregeln (siehe
 * ~/.claude/instagram/voice.md): konkret, Karten beim Namen, keine
 * Gedankenstriche, keine Emojis.
 */

// ---------------------------------------------------------------------------
// Archetypen
// ---------------------------------------------------------------------------

interface Archetype {
  id: string;
  label: string; // fuer Fliesstext: "a tokens deck"
  hashtag: string;
  test: RegExp; // auf Oracle-Text
  engine: string; // was die Engine tut
  finish: string; // wie das Deck gewinnt
  flavors: string[];
}

const ARCHETYPES: Archetype[] = [
  {
    // Commander, die den Manawert eines Zaubers auszahlen (Vial Smasher, Gilanra, Zhulodok):
    // ohne diesen Archetyp landeten solche Decks wegen ein paar Graveyard-Karten bei "graveyard"
    id: "bigspells", label: "big spells", hashtag: "#bigspells",
    test: /equal to (?:that spell's|its|the spell's|that card's) mana value|mana value (?:5|6|7) or greater|\bcascade\b/i,
    engine: "casts huge spells and gets paid off for their mana value",
    finish: "one or two huge spells swing the game in a single turn",
    flavors: ["Go big or go home.", "The bigger the spell, the louder the table."],
  },
  {
    id: "tokens", label: "go-wide tokens", hashtag: "#tokens",
    test: /create[^.]*token/i,
    engine: "turns every spell into more bodies on the board",
    finish: "an anthem or a mass pump turns the wide board into lethal",
    flavors: ["One became many. Many became an army.", "Count the board. Then count it again."],
  },
  {
    id: "counters", label: "+1/+1 counters", hashtag: "#plusonecounters",
    test: /\+1\/\+1 counter/i,
    engine: "stacks +1/+1 counters every turn and doubles them up",
    finish: "a handful of oversized creatures swing through blockers",
    flavors: ["Small today. Unstoppable by turn eight.", "Every turn, a little bigger."],
  },
  {
    id: "graveyard", label: "graveyard value", hashtag: "#reanimator",
    test: /from (?:your|a) graveyard|mill/i,
    engine: "fills the graveyard and pulls the best threats back out",
    finish: "the same threats keep coming back until the table runs out of answers",
    flavors: ["Death is a resource.", "Nothing here stays buried."],
  },
  {
    id: "aristocrats", label: "aristocrats", hashtag: "#aristocrats",
    test: /sacrifice (?:a|another) creature|whenever (?:a|another) creature (?:you control )?dies/i,
    engine: "sacrifices its own creatures for value and drains on every death",
    finish: "death triggers drain the table one point at a time",
    flavors: ["Every loss is a payment.", "They die. You profit."],
  },
  {
    id: "spellslinger", label: "spellslinger", hashtag: "#spellslinger",
    test: /instant or sorcery|whenever you cast (?:a|your) (?:noncreature|instant)/i,
    engine: "chains instants and sorceries for triggers and card advantage",
    finish: "one big spell turn copies and recasts its way to lethal",
    flavors: ["Words are the sharpest weapon.", "One more spell. Always one more."],
  },
  {
    id: "artifacts", label: "artifacts", hashtag: "#artifacts",
    test: /artifact (?:you control|spell|enters)|whenever an artifact/i,
    engine: "makes artifacts cheap and turns each one into value",
    finish: "the artifact pile becomes an army or a damage engine",
    flavors: ["Gears turn. Engines roar.", "Built, not born."],
  },
  {
    id: "enchantress", label: "enchantress", hashtag: "#enchantress",
    test: /enchantment spell|whenever (?:you cast )?an enchantment/i,
    engine: "draws a card off every enchantment it plays",
    finish: "a fortress of enchantments locks the table out",
    flavors: ["Beauty is a defense.", "Layer upon layer of magic."],
  },
  {
    id: "landfall", label: "landfall", hashtag: "#landfall",
    test: /landfall|whenever a land (?:you control )?enters/i,
    engine: "plays extra lands every turn for repeated landfall triggers",
    finish: "the land drops turn into tokens, damage or huge attackers",
    flavors: ["The ground itself answers the call.", "Every land is a weapon."],
  },
  {
    id: "blink", label: "blink", hashtag: "#blink",
    test: /exile [^.]*, then return (?:it|that card|them) to the battlefield|return (?:it|that card) to the battlefield under/i,
    engine: "flickers its own creatures to reuse enter-the-battlefield effects",
    finish: "repeated ETB value buries the table in card advantage",
    flavors: ["Now you see it. Now you see it again.", "Gone for a moment, back for good."],
  },
  {
    id: "lifegain", label: "lifegain", hashtag: "#lifegain",
    test: /gain[s]? (?:\d+|x|that much) life|whenever you gain life/i,
    engine: "gains life constantly and converts every point into pressure",
    finish: "lifegain triggers turn into counters, drain or a giant threat",
    flavors: ["Life is the longest game.", "Every heartbeat counts."],
  },
  {
    id: "voltron", label: "voltron", hashtag: "#voltron",
    test: /equipped creature|enchanted creature gets|equip \{/i,
    engine: "suits up one creature with equipment and auras",
    finish: "one protected, oversized commander deals 21 commander damage",
    flavors: ["One champion is enough.", "Armor first. Questions later."],
  },
  {
    id: "dragons", label: "dragon tribal", hashtag: "#dragons",
    test: /\bdragons?\b/i,
    engine: "ramps into a flight of dragons as fast as possible",
    finish: "a sky full of dragons ends the game in two swings",
    flavors: ["The sky belongs to them.", "Fire from above."],
  },
];

/** Kurzer Siegschritt fuer die Gameplan-Slide (3. Schritt) */
const STEP_BY_ID: Record<string, string> = {
  bigspells: "Cast the huge spells",
  tokens: "Pump the army",
  counters: "Swing with giants",
  graveyard: "Recur the threats",
  aristocrats: "Drain the table",
  spellslinger: "Chain the big turn",
  artifacts: "Cash in the pile",
  enchantress: "Lock the table",
  landfall: "Trigger and attack",
  blink: "Out-value everyone",
  lifegain: "Convert life to damage",
  voltron: "21 commander damage",
  dragons: "Burn from the sky",
};

const STAPLES = new Set(
  [
    "Sol Ring", "Arcane Signet", "Command Tower", "Commander's Sphere", "Mind Stone",
    "Swords to Plowshares", "Path to Exile", "Cultivate", "Kodama's Reach", "Rampant Growth",
    "Lightning Greaves", "Swiftfoot Boots", "Exotic Orchard", "Reliquary Tower",
    "Counterspell", "Beast Within", "Chaos Warp", "Evolving Wilds", "Terramorphic Expanse",
  ].map((s) => s.toLowerCase())
);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return Math.abs(h);
}

function pick<T>(arr: T[], seed: string): T {
  return arr[hash(seed) % arr.length];
}

/**
 * Was eine Karte im Deck tut, als kurze Verbphrase fuer Sprechtext und
 * Bildunterschrift ("Toxrill wipes the board"). Reihenfolge = Prioritaet.
 */
const ROLES: [RegExp, string][] = [
  [/twice that many|double the number|create twice|that many plus one/i, "doubles everything you make"],
  [/(?:destroy|exile) all (?:other )?(?:creatures|nonland)|all creatures get -\d|each creature (?:you don't control )?gets -\d|deals? \d+ damage to each creature/i, "wipes the board"],
  [/extra turn/i, "takes extra turns"],
  [/each opponent loses \d+ life|each opponent loses life/i, "drains the table"],
  [/sacrifice (?:a|another) (?:creature|artifact|permanent):/i, "turns your pieces into value"],
  [/from your graveyard to the battlefield|return (?:target|up to \w+) creature cards? from your graveyard/i, "brings threats back from the graveyard"],
  [/creatures you control get \+\d|other \w+ (?:creatures )?you control get \+\d/i, "pumps the whole team"],
  [/cost \{\d+\} less|costs? \{\d+\} less|spells you cast cost/i, "makes your spells cheaper"],
  [/copy (?:target|that|it)|create a token that's a copy/i, "copies your best threats"],
  [/put (?:a|an additional|that many) \+1\/\+1 counters?|\+1\/\+1 counter on each/i, "spreads +1/+1 counters"],
  [/treasure token/i, "makes Treasure"],
  [/create[^.]*tokens?/i, "makes extra tokens"],
  [/investigate|clue/i, "makes clues"],
  [/mill|put the top [^.]* into your graveyard/i, "fills the graveyard"],
  [/untap (?:target|all|each|up to)/i, "untaps your engine"],
  [/hexproof|indestructible|protection from/i, "protects your key pieces"],
  [/draw (?:a|two|three|four|\w+) cards?|draws? cards? equal/i, "keeps the cards flowing"],
  [/add \{|search your library for (?:a|up to \w+) (?:basic )?land/i, "ramps you ahead"],
  [/(?:destroy|exile) target|deals? \d+ damage to (?:any|target)/i, "removes a problem"],
];

export function cardRole(c: EnrichedCard): string {
  const hit = ROLES.find(([re]) => re.test(c.oracleText));
  if (hit) return hit[1];
  if (isCreature(c)) return "adds pressure on the board";
  if (isInstant(c)) return "answers threats at instant speed";
  return "rounds out the engine";
}

/** Alle "echten" Faehigkeiten des Commanders (keine reinen Keyword-Zeilen), Name gekuerzt. */
function commanderAbilities(c: EnrichedCard): string[] {
  const short = shortName(c.name);
  return c.oracleText
    .split(/\n/)
    // Faehigkeitswoerter ("Landfall — ") weglassen, sonst entsteht "Landfall, Whenever ..."
    .map((l) => stripReminder(l).replace(/^[A-Z][A-Za-z' ]{2,25} — /, "").split(c.name).join(short).replace(/\.$/, ""))
    .filter((l) => l.length > 25);
}

/** "Hakbal of the Surging Soul" bleibt, "Ezrim, Agency Chief" -> "Ezrim" */
export function shortName(name: string): string {
  return name.split(",")[0].split(" // ")[0].trim();
}

function stripReminder(text: string): string {
  return text.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim();
}

/** Erste "interessante" Faehigkeit des Commanders (keine reinen Keywords). */
function commanderAbility(c: EnrichedCard): string | null {
  // Zeilenweise aufraeumen, damit Keyword-Zeilen ("Flying") nicht an die
  // eigentliche Faehigkeit geklebt werden
  const lines = c.oracleText
    .split(/\n/)
    .map((l) => stripReminder(l))
    .filter((l) => l.length > 30);
  const line = lines.find((l) => /^(whenever|at the beginning|when|each|you may|creatures|other)/i.test(l)) ?? lines[0];
  if (!line) return null;
  const text = line.replace(/\.$/, "");
  if (text.length <= 200) return text;
  // zu lang: bis zum letzten vollstaendigen Satz unter 200 Zeichen kuerzen
  const cut = text.slice(0, 200).lastIndexOf(". ");
  return cut > 60 ? text.slice(0, cut) : null;
}

const nonLand = (d: Deck) => d.mainboard.filter((c) => !isLand(c));

function countMatching(cards: EnrichedCard[], re: RegExp): number {
  return cards.filter((c) => re.test(c.oracleText)).reduce((n, c) => n + c.quantity, 0);
}

function detectArchetypes(deck: Deck): Archetype[] {
  // Der Commander bestimmt den Plan: eine passende Commander-Faehigkeit zaehlt
  // so viel wie 12 Karten, damit z. B. ein Landfall-Commander nicht wegen
  // vieler Token-Erzeuger im Deck als "Tokens" gilt
  const cards = nonLand(deck);
  const scored = ARCHETYPES.map((a) => {
    const cmd = deck.commanders.some((c) => a.test.test(c.oracleText)) ? 1 : 0;
    return { a, cmd, score: cmd * 12 + countMatching(cards, a.test) };
  })
    .filter((s) => s.score >= 6)
    // Archetypen, die der Commander selbst hat, immer zuerst
    .sort((x, y) => y.cmd - x.cmd || y.score - x.score);
  return scored.slice(0, 2).map((s) => s.a);
}

function tribe(deck: Deck): { name: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const c of deck.mainboard.filter(isCreature)) {
    const sub = c.typeLine.split("—")[1] ?? c.typeLine.split(" - ")[1];
    for (const t of (sub ?? "").trim().split(/\s+/).filter(Boolean)) {
      counts.set(t, (counts.get(t) ?? 0) + c.quantity);
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 12 ? { name: best[0], count: best[1] } : null;
}

/** Mechaniken, ueber die Commander und Karten zusammenspielen */
const SYNERGY_TERMS: RegExp[] = [
  /artifact/i, /enchantment/i, /token/i, /\+1\/\+1 counter/i, /-1\/-1 counter/i, /counter/i, /graveyard/i,
  /sacrifice/i, /dies/i, /creature spell/i, /instant|sorcery/i, /\bland/i, /draw/i, /gain[s]? life|lifelink/i,
  /attack/i, /equip|equipment/i, /aura/i, /clue|investigate/i, /food/i, /treasure/i, /exile/i, /blink|flicker|return it to the battlefield/i,
  /copy/i, /cast/i, /enters/i, /damage/i, /\bmill/i, /discard/i,
];

/**
 * Schluesselkarten: was am meisten mit dem Commander zusammenspielt.
 * Punkte fuer gemeinsame Mechaniken mit dem Commander-Text, fuer den
 * Archetyp und fuer eine erkannte Rolle; Preis nur als Gleichstand-Brecher.
 * Die drei Karten sollen moeglichst verschiedene Rollen haben.
 */
function keyCardObjs(deck: Deck, arch: Archetype | undefined, n: number): EnrichedCard[] {
  const commanderNames = new Set(deck.commanders.map((c) => c.name));
  const cmdText = deck.commanders.map((c) => c.oracleText).join("\n");
  const cmdTerms = SYNERGY_TERMS.filter((re) => re.test(cmdText));
  const tribeName = tribe(deck)?.name;

  const scored = nonLand(deck)
    .filter((c) => !STAPLES.has(c.name.toLowerCase()) && !commanderNames.has(c.name))
    .map((c) => {
      const shared = cmdTerms.filter((re) => re.test(c.oracleText)).length;
      const archetype = arch && arch.test.test(c.oracleText) ? 1 : 0;
      const tribal = tribeName && new RegExp(`\\b${tribeName}s?\\b`, "i").test(c.oracleText) ? 1 : 0;
      const hasRole = ROLES.some(([re]) => re.test(c.oracleText)) ? 1 : 0;
      const score = shared * 2 + archetype * 3 + tribal * 2 + hasRole + Math.min(1, (c.priceEur ?? 0) / 40);
      return { c, score, role: cardRole(c) };
    })
    .sort((a, b) => b.score - a.score);

  // Erst verschiedene Rollen, dann auffuellen
  const picked: typeof scored = [];
  for (const s of scored) {
    if (picked.length >= n) break;
    if (!picked.some((p) => p.role === s.role)) picked.push(s);
  }
  for (const s of scored) {
    if (picked.length >= n) break;
    if (!picked.includes(s)) picked.push(s);
  }
  return picked.map((p) => p.c);
}

function keyCards(deck: Deck, arch: Archetype | undefined, n: number): string[] {
  const engine = findEngine(deck, STAPLES, n, tribe(deck)?.name).map((p) => p.card.name);
  return [...engine, ...keyCardObjs(deck, arch, n).map((c) => c.name).filter((x) => !engine.includes(x))].slice(0, n);
}

interface Stats {
  ramp: number;
  draw: number;
  removal: number;
  wipes: number;
  creatures: number;
  spells: number;
}

function stats(deck: Deck): Stats {
  const cards = nonLand(deck);
  return {
    ramp: countMatching(cards, /add \{|search your library for (?:a|up to \w+) (?:basic )?land/i),
    draw: countMatching(cards, /draw (?:a|two|three|\w+) cards?/i),
    removal: countMatching(cards, /(?:destroy|exile) target|deals? \d+ damage to (?:any|target)/i),
    wipes: countMatching(
      cards,
      /(?:destroy|exile) all (?:other )?(?:creatures|nonland permanents|nonland, nontoken permanents|permanents|artifacts|enchantments)|all creatures get -\d|deals? \d+ damage to each creature|return all nonland permanents/i
    ),
    creatures: deck.mainboard.filter(isCreature).reduce((n, c) => n + c.quantity, 0),
    spells: deck.mainboard.filter((c) => isInstant(c) || isSorcery(c)).reduce((n, c) => n + c.quantity, 0),
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** ["a","b","c"] -> "a, b and c" */
function listJoin(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function hashtagify(s: string): string {
  return "#" + s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");
}

// ---------------------------------------------------------------------------
// Analyse fuer andere Formate (Reel)
// ---------------------------------------------------------------------------

export interface DeckAnalysis {
  name: string; // Kurzname(n) des Commanders
  combo: string; // "Simic"
  style: string; // "Merfolk tribal", "go-wide tokens"
  archetypeId: string | null;
  engine: string | null; // "turns every spell into more bodies on the board"
  finish: string | null;
  ability: string | null;
  /** Alle relevanten Faehigkeiten des (ersten) Commanders */
  abilities: string[];
  /** Engine-Karten: spielen nachweislich mit dem Commander zusammen (src/llm/engine.ts) */
  keyCards: EnrichedCard[];
  /** Warum die Karte zur Engine gehoert, je Kartenname (Verbphrase ohne Namen) */
  engineWhy: Record<string, string>;
  /** Mechanik je Engine-Karte ("tokens", "mv", "mv-cheat", "tribal-lord", "deck-graveyard" ...) */
  engineMech: Record<string, string>;
  /** Absatz im Oracle-Text, der die Karte zur Engine macht (fuer Markierungen im Reel) */
  engineLine: Record<string, string>;
  stats: Stats;
  priceEur: number;
  cardCount: number;
  /** Spielplan in 3 kurzen Schritten (wie auf der Gameplan-Slide) */
  steps: [string, string, string];
  /** Anzahl Nicht-Laender je Manawert: Index 0..6, Index 7 = 7+ */
  curve: number[];
  avgManaValue: number;
  counts: { creatures: number; spells: number; permanents: number; lands: number };
  priciest: { name: string; priceEur: number; image: string | null } | null;
}

export function analyzeDeck(deck: Deck): DeckAnalysis {
  const archs = detectArchetypes(deck);
  const main = archs[0];
  const second = archs[1];
  const tr = tribe(deck);
  const fullName = commanderDisplayName(deck.commanders);
  const st = stats(deck);
  const short = deck.commanders.map((c) => shortName(c.name)).join(" & ") || fullName;
  const engine = findEngine(deck, STAPLES, 3, tr?.name);

  const spells = nonLand(deck);
  const curve = new Array(8).fill(0);
  let mvSum = 0;
  let mvN = 0;
  for (const c of spells) {
    const mv = manaValue(c);
    curve[Math.min(7, mv)] += c.quantity;
    mvSum += mv * c.quantity;
    mvN += c.quantity;
  }
  const qty = (pred: (c: EnrichedCard) => boolean) =>
    deck.mainboard.filter(pred).reduce((n, c) => n + c.quantity, 0);
  const priced = [...deck.mainboard, ...deck.commanders].filter((c) => (c.priceEur ?? 0) > 0);
  const top = priced.sort((a, b) => (b.priceEur ?? 0) - (a.priceEur ?? 0))[0];

  return {
    name: deck.commanders.map((c) => shortName(c.name)).join(" & ") || fullName,
    combo: colorComboName(deck.colorIdentity),
    style: tr ? `${tr.name} tribal` : main ? (second ? `${main.label} with a ${second.label} twist` : main.label) : "midrange value",
    archetypeId: main?.id ?? null,
    engine: main?.engine ?? null,
    finish: main?.finish ?? null,
    ability: deck.commanders[0] ? commanderAbility(deck.commanders[0]) : null,
    abilities: deck.commanders[0] ? commanderAbilities(deck.commanders[0]) : [],
    keyCards: engine.map((p) => p.card),
    engineWhy: Object.fromEntries(engine.map((p) => [p.card.name, p.why])),
    engineMech: Object.fromEntries(engine.map((p) => [p.card.name, p.mechanic])),
    engineLine: Object.fromEntries(engine.flatMap((p) => (p.line ? [[p.card.name, p.line]] : []))),
    stats: st,
    priceEur: deck.totalPriceEur,
    cardCount: deck.cardCount,
    steps: [
      st.ramp >= 3 ? `Ramp (${st.ramp} sources)` : "Develop the board",
      main ? `Build the ${main.id} engine` : `Deploy ${short}`,
      main ? STEP_BY_ID[main.id] ?? "Close the game" : "Close with the board",
    ],
    curve,
    avgManaValue: mvN ? mvSum / mvN : 0,
    counts: {
      creatures: qty(isCreature),
      spells: qty((c) => isInstant(c) || isSorcery(c)),
      permanents: qty(isArtifactOrEnchantment),
      lands: qty(isLand),
    },
    priciest: top ? { name: top.name, priceEur: top.priceEur ?? 0, image: top.imageNormal } : null,
  };
}

// ---------------------------------------------------------------------------
// Engine-Aussage fuer den Reel-Hook
// ---------------------------------------------------------------------------

/**
 * Was das Deck TUT, als eine kurze Aussage (5-8 Woerter) fuer den Hook, dazu ein
 * Satz zur Commander-Faehigkeit und eine Sieg-Zeile fuers Ende.
 *
 * Grundsatz: die Aussage muss zur Engine des COMMANDERS passen. Frueher kam der
 * Hook aus dem Archetyp, der in der Deckliste am haeufigsten vorkam; so wurde
 * Vial Smasher (Schaden = Manawert grosser Zauber) wegen ein paar Karten mit
 * "graveyard" zum Friedhofsdeck und der Hook widersprach dem Reel.
 * Reihenfolge: bekannte Commander-Muster -> Archetyp, den der Commander-Text
 * selbst traegt -> Mechanik der staerksten Engine-Karte -> Tribal -> Deck-Archetyp.
 */
export interface EngineClaim {
  id: string;
  /** Hook (Bild und Sprache), 5-8 Woerter, mit Punkt */
  claim: string;
  /** Satz zur Commander-Faehigkeit (statt den Oracle-Text vorzulesen), null = aus dem Text ableiten */
  commanderSay: string | null;
  /** Der Commander (Name wie in der Liste), dessen Text die Aussage traegt */
  commander: string;
  /** Absatz im Oracle-Text des Commanders, der markiert wird */
  line: string | null;
  /** Wie das Deck gewinnt, kurzer Satz fuer die Endkarte */
  win: string;
}

const CLAIM_BY_ID: Record<string, { claim: string; win: string }> = {
  bigspells: { claim: "The bigger the spell, the bigger the payoff.", win: "One huge spell turn swings the whole game." },
  tokens: { claim: "This commander turns every turn into an army.", win: "A huge board swings for lethal." },
  counters: { claim: "This deck gets bigger every single turn.", win: "Oversized creatures swing through every blocker." },
  graveyard: { claim: "The graveyard is just a second hand.", win: "The same threats keep coming back." },
  aristocrats: { claim: "Every creature that dies drains the table.", win: "Death triggers drain everyone out." },
  spellslinger: { claim: "Every spell you cast pays you back.", win: "One big spell turn ends it." },
  artifacts: { claim: "Every artifact here turns into value.", win: "The artifact pile turns into a win." },
  enchantress: { claim: "Every enchantment draws you a card.", win: "A wall of enchantments locks the table out." },
  landfall: { claim: "Every land drop is an attack.", win: "Land drops turn into lethal." },
  blink: { claim: "Same creature, same trigger, again and again.", win: "Repeated triggers bury the table in value." },
  lifegain: { claim: "Every life point turns into pressure.", win: "All that life turns into damage." },
  voltron: { claim: "One creature. Twenty-one damage.", win: "Twenty-one commander damage ends it." },
  dragons: { claim: "Ramp into a sky full of dragons.", win: "A sky full of dragons ends it in two swings." },
  attack: { claim: "Every attack here gets paid off.", win: "Each attack snowballs into the next." },
  draw: { claim: "Every card you draw fuels the engine.", win: "Out-draw the table, then close it." },
  etb: { claim: "Same creature, same trigger, again and again.", win: "Repeated triggers bury the table in value." },
};
/** Engine-Mechanik (engine.ts) -> Archetyp-Aussage */
const MECH_TO_CLAIM: Record<string, string> = {
  tokens: "tokens", sacrifice: "aristocrats", death: "aristocrats", counters: "counters", spells: "spellslinger",
  graveyard: "graveyard", lands: "landfall", artifacts: "artifacts", attack: "attack", lifegain: "lifegain",
  etb: "etb", draw: "draw", mv: "bigspells", "mv-cheat": "bigspells",
};

const paragraphs = (c: EnrichedCard) => c.oracleText.split("\n").map((p) => p.trim()).filter(Boolean);

export function engineClaim(deck: Deck): EngineClaim {
  const cmds = deck.commanders;
  const a = analyzeDeck(deck);
  const pt = (s: string) => s.match(/\b(\d+)\/(\d+)\b/)?.[0];
  // 1. bekannte Commander-Muster: Aussage + eigener Satz zur Faehigkeit
  const PATTERNS: { id: string; re: RegExp; claim: (c: EnrichedCard, line: string) => string; say: (c: EnrichedCard, line: string, s: string) => string; win: string }[] = [
    {
      id: "mvdamage",
      re: /deals? damage equal to [^.]*mana value/i,
      claim: () => "Every big spell is also a fireball.",
      say: (_c, l) =>
        `${/first spell/i.test(l) ? "Your first spell each turn" : "Every spell you cast"} hits ${/at random/i.test(l) ? "a random opponent" : "an opponent"} for its mana value.`,
      win: "Two big spells and someone is dead.",
    },
    {
      id: "deathdrain",
      re: /whenever [^.]*creature[^.]*(?:dies|\bdie\b)[^.]*(?:damage to each opponent|each opponent loses)/i,
      claim: () => "Every creature that dies pings the table.",
      say: (_c, _l, s) => `Every time a creature dies, ${s} hits each opponent.`,
      win: "One board wipe and the whole table bleeds out.",
    },
    {
      id: "tokencopy",
      re: /create (?:a )?tokens? that(?:'s| are) (?:a )?cop(?:y|ies) of (?:target|a|each|another) tokens?/i,
      claim: () => "Your tokens copy themselves every turn.",
      say: (_c, l, s) => `${/end step/i.test(l) ? "At every end step" : "Every turn"}, ${s} copies one of your tokens.`,
      win: "The board doubles until it's lethal.",
    },
    {
      id: "dice",
      re: /whenever you roll[^.]*create/i,
      claim: () => "Roll dice, build an army.",
      say: (c, l) => abilitySentence(c, l),
      win: "The dice keep rolling until the army wins.",
    },
    {
      id: "creaturecast",
      re: /whenever you cast a creature spell[\s\S]*(?:damage[^.]*each opponent|each opponent loses)/i,
      claim: () => "Big creatures here draw cards and burn.",
      say: (_c, _l, s) => `Every big creature you cast makes ${s} draw cards and hit every opponent.`,
      win: "Every big creature is a fireball to the face.",
    },
    {
      id: "animate",
      re: /(?:artifacts?|enchantments?)[^.]*(?:is|are) (?:a |an )?\d+\/\d+ [^.]*creatures?/i,
      claim: (_c, l) => (/artifact/i.test(l) && /enchantment/i.test(l) ? "Your artifacts and enchantments start attacking." : /artifact/i.test(l) ? "Your artifacts start attacking." : "Your enchantments start attacking."),
      say: (_c, l, s) =>
        `On your turn, ${s} turns your ${/artifact/i.test(l) && /enchantment/i.test(l) ? "artifacts and enchantments" : /artifact/i.test(l) ? "artifacts" : "enchantments"} into ${pt(l) ?? "big"} creatures.`,
      win: "A board of indestructible attackers ends it fast.",
    },
    {
      id: "oppsac",
      re: /each opponent sacrifices/i,
      claim: () => "Your opponents sacrifice their own creatures.",
      say: (c, l, s) => (/discard your hand/i.test(c.oracleText) ? `Discard your hand, and each opponent sacrifices a creature for every card.` : abilitySentence(c, l) || `${s} makes every opponent sacrifice.`),
      win: "Empty boards can't stop your attacks.",
    },
  ];
  for (const p of PATTERNS) {
    for (const c of cmds) {
      const text = stripReminder(c.oracleText.replace(/\n/g, " \n "));
      if (!p.re.test(text)) continue;
      const line = paragraphs(c).find((x) => p.re.test(stripReminder(x))) ?? paragraphs(c).find((x) => x.length > 30) ?? null;
      return { id: p.id, claim: p.claim(c, line ?? ""), commanderSay: p.say(c, line ?? "", shortName(c.name)), commander: c.name, line, win: p.win };
    }
  }
  // 2. Archetyp, den ein Commander-Text selbst traegt
  const tr = tribe(deck);
  const plural = (t: string) => (/(?:lf|rf)$/i.test(t) ? t.slice(0, -1) + "ves" : /(?:s|x|ch|sh)$/i.test(t) ? t + "es" : t + "s");
  const fromId = (id: string, c: EnrichedCard | undefined, test?: RegExp): EngineClaim => {
    const cmd = c ?? cmds[0];
    const ps = cmd ? paragraphs(cmd) : [];
    const line = (test && ps.find((x) => test.test(x))) || ps.find((x) => x.length > 30) || null;
    const t = CLAIM_BY_ID[id] ?? { claim: "This commander snowballs every single turn.", win: "Out-value the table, then close it." };
    return { id, claim: t.claim, commanderSay: null, commander: cmd?.name ?? "", line, win: t.win };
  };
  // Tribal-Commander ("Sacrifice a Rat: create X Rats"): das Volk ist die Aussage
  const tribeRe = tr ? new RegExp(`\\b(?:${tr.name}|${plural(tr.name)})\\b`) : null;
  const tribalCmd = tribeRe ? cmds.find((c) => tribeRe.test(c.oracleText)) : undefined;
  if (tr && tribalCmd) {
    const line = paragraphs(tribalCmd).find((x) => x.length > 30 && tribeRe!.test(x)) ?? null;
    return { id: "tribal", claim: `A whole army of ${plural(tr.name)}, one leader.`, commanderSay: null, commander: tribalCmd.name, line, win: `The ${plural(tr.name)} swarm the table.` };
  }
  for (const arch of detectArchetypes(deck)) {
    const c = cmds.find((x) => arch.test.test(x.oracleText));
    if (c && CLAIM_BY_ID[arch.id]) return fromId(arch.id, c, arch.test);
  }
  // 3. Mechanik der staerksten Engine-Karte (die ist ja ueber den Commander gefunden)
  for (const k of a.keyCards) {
    const mech = a.engineMech[k.name] ?? "";
    if (/^tribal/.test(mech) && tr) break;
    const id = MECH_TO_CLAIM[mech.replace(/^deck-/, "")];
    if (id) return fromId(id, undefined);
  }
  // 4. Tribal
  if (tr) {
    return { id: "tribal", claim: `A whole army of ${plural(tr.name)}, one leader.`, commanderSay: null, commander: cmds[0]?.name ?? "", line: cmds[0] ? paragraphs(cmds[0]).find((x) => x.length > 30) ?? null : null, win: `The ${plural(tr.name)} swarm the table.` };
  }
  // 5. Archetyp aus der Deckliste, sonst allgemein
  return fromId(a.archetypeId ?? "generic", undefined);
}

/** Faehigkeit als ganzer Satz zum Vorlesen (erster Satz, Name gekuerzt) */
function abilitySentence(c: EnrichedCard, line: string): string {
  const t = stripReminder(line).split(c.name).join(shortName(c.name));
  const first = t.split(/(?<=\.)\s+/)[0] ?? t;
  return first.length <= 120 ? first : "";
}

/**
 * Nebenkarten, falls die Engine-Suche (engine.ts) weniger als n Karten findet:
 * Synergie-Punkte wie im Carousel, dazu der Absatz, der die Rolle traegt.
 */
export function supportCards(deck: Deck, n: number, exclude: string[]): { card: EnrichedCard; line: string | null; role: string }[] {
  const main = detectArchetypes(deck)[0];
  return keyCardObjs(deck, main, n + exclude.length)
    .filter((c) => !exclude.includes(c.name))
    .slice(0, n)
    .map((c) => {
      const hit = ROLES.find(([re]) => re.test(c.oracleText));
      const line = hit ? paragraphs(c).find((p) => hit[0].test(p)) ?? null : null;
      return { card: c, line, role: cardRole(c) };
    });
}

// ---------------------------------------------------------------------------
// Texte
// ---------------------------------------------------------------------------

export function fallbackTexts(deck: Deck): GeneratedTexts {
  const combo = colorComboName(deck.colorIdentity);
  const fullName = commanderDisplayName(deck.commanders);
  const name = deck.commanders.map((c) => shortName(c.name)).join(" & ") || fullName;
  const seed = fullName;

  const archs = detectArchetypes(deck);
  const main = archs[0];
  const second = archs[1];
  const tr = tribe(deck);
  const keys = keyCards(deck, main, 3);
  const st = stats(deck);
  const ability = deck.commanders[0] ? commanderAbility(deck.commanders[0]) : null;
  const price = formatEur(deck.totalPriceEur);

  const style = tr
    ? `${tr.name} tribal`
    : main
    ? second
      ? `${main.label} with a ${second.label} twist`
      : main.label
    : "midrange value";

  // --- Tagline (Cover, max ~90 Zeichen) ---
  const taglines = [
    `${name} leads ${combo} ${style}.`,
    `${combo} ${style}, built around ${name}.`,
    `${name} and a ${style} engine in ${combo}.`,
  ];
  let tagline = pick(taglines, seed + "t");
  if (tagline.length > 90) tagline = `${name}: ${combo} ${style}.`.slice(0, 90);

  // --- Flavor (Badge) ---
  const flavor = main ? pick(main.flavors, seed + "f") : pick(
    ["Patience wins more games than power.", "Every card pulls its weight.", "A plan for every table."],
    seed + "f"
  );

  // --- Gameplan ---
  const p1 = ability
    ? `${name} is the engine: "${ability}." The deck is built so that this triggers as often as possible.`
    : `${name} sits at the center of this ${combo} list, and nearly every card is chosen to support it.`;
  const p2 = main
    ? `The plan is ${style}: the deck ${main.engine}.${keys.length ? ` Key pieces are ${listJoin(keys)}.` : ""}`
    : `It plays a flexible midrange game${keys.length ? ` with ${listJoin(keys)} as the standout cards` : ""}.`;
  const support = [
    st.ramp >= 3 ? plural(st.ramp, "ramp piece") : null,
    st.draw >= 3 ? plural(st.draw, "draw effect") : null,
    st.removal >= 2 ? plural(st.removal, "removal spell") : null,
    st.wipes >= 1 ? plural(st.wipes, "board wipe") : null,
  ].filter((x): x is string => Boolean(x));
  const p3 = `${support.length ? `${listJoin(support)} keep it running. ` : ""}The win: ${
    main ? main.finish : "out-value the table and close with the biggest board"
  }.`;

  const steps: [string, string, string] = [
    st.ramp >= 3 ? `Ramp (${st.ramp} sources)` : "Develop the board",
    main ? `Build the ${main.id} engine` : `Deploy ${name}`,
    main ? STEP_BY_ID[main.id] ?? "Close the game" : "Close with the board",
  ];

  // --- Caption ---
  const openers = [
    ability && ability.length <= 120
      ? `${name}: "${ability}." That one line is the whole deck.`
      : `${name} in ${combo}, built as ${style}.`,
    `${combo} ${style} with ${name} at the helm.`,
    `What happens when ${name} gets a full ${style} shell? This.`,
  ];
  const body = [
    pick(openers, seed + "c"),
    main ? `The deck ${main.engine}${keys.length ? `, with ${keys.slice(0, 2).join(" and ")} doing the heavy lifting` : ""}.` : "",
    `${deck.cardCount} cards, ${price} on Cardmarket.`,
    "Would you sleeve this up? Tell me what you'd swap.",
  ]
    .filter(Boolean)
    .join(" ");

  const hashtags = Array.from(
    new Set(
      [
        "#edh", "#commander", "#mtg",
        hashtagify(deck.commanders[0]?.name ?? name),
        main?.hashtag, tr ? hashtagify(`${tr.name}tribal`) : undefined,
        hashtagify(combo),
      ].filter((h): h is string => Boolean(h) && h !== "#")
    )
  );

  return {
    tagline,
    flavor,
    gameplan: { paragraphs: [p1, p2, p3], steps },
    caption: { body, hashtags },
  };
}
