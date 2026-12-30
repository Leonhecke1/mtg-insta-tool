import { Combo, ComboCard, loadComboCards } from "./spellbook";

/**
 * "Und wie gewinne ich damit?" – Viele Combos liefern nur einen Motor
 * (unendlich Mana, unendlich Death-Trigger, unendlich ETB …), gewinnen aber
 * nicht selbst. Hier wird regelbasiert eine passende Siegkarte (Payoff)
 * vorgeschlagen, die zur Farbidentitaet der Combo passt.
 *
 * Die Siegkarte zaehlt NICHT als Combo-Teil (der Count bleibt ehrlich), sie
 * wird als "+ Win-Con" separat gezeigt.
 *
 * Regeln (Commander = Multiplayer): ein Payoff zaehlt nur, wenn er mit dem, was der
 * Loop liefert, JEDEN Gegner erledigt (z. B. nicht Banefire/Fling: nur ein Ziel).
 * Wird zur Renderzeit berechnet (keine gespeicherten Daten noetig, alte Combos gehen also auch).
 */

export interface ComboFinisher {
  /** Kartenname (exakt, fuer Scryfall) */
  card: string;
  /** Kurzer Grund auf Englisch, sprechbar, z. B. "every death drains each opponent for 1" (kurz halten, ~3-4 s gesprochen) */
  how: string;
  /** Welches Ergebnis der Combo der Payoff ausnutzt */
  uses: string;
  /** Textstueck(e) der Faehigkeit, die im Kartenbild markiert wird (Oracle-Absatz, der es enthaelt; mehrere mit "|") */
  ability?: string;
}

export type ComboWinInfo =
  | { kind: "wins"; result: string } // Combo gewinnt/toetet selbst
  | { kind: "lock"; result: string } // Lock/Schutz: gewinnt nicht, soll es auch nicht
  | { kind: "finisher"; finisher: ComboFinisher; alternatives: ComboFinisher[] }
  | { kind: "none" }; // kein passender Payoff bekannt

/** Ergebnisse, mit denen die Combo das Spiel schon selbst beendet */
const WINS: RegExp[] = [
  /win the game/i,
  /loses? the game/i,
  /\binfinite (combat )?damage\b(?! to (all )?creatures)/i,
  /near-infinite damage(?! to (all )?creatures)/i,
  /lifeloss/i,
  /infinite mill for (target|each) opponent/i,
  /mill .*opponent/i,
  /^(near-)?infinite mill$/i,
  /mill for .*target players?/i,
  /infinite combat phases/i,
  /infinite turns/i,
  /creature tokens with haste/i,
];

const LOCKS: RegExp[] = [/^lock$/i, /prevent all damage/i, /tap all creatures/i, /can't (cast|attack|untap)/i, /draw the game/i];

type Pay = Omit<ComboFinisher, "uses"> & { colors: string };

const ALTAR: Pay = { card: "Altar of the Brood", how: "every permanent entering mills each opponent", colors: "", ability: "each opponent mills" };

/** Regeln in Prioritaet. colors: benoetigte Farbidentitaet ("" = farblos, ueberall spielbar) */
const RULES: { match: RegExp; pays: Pay[] }[] = [
  {
    // nur echtes Sterben: "creature LTB" allein kann auch Blinken sein (kein Death-Trigger)
    match: /(near-)?infinite (death triggers|creature sacrifice triggers)/i,
    pays: [
      { card: "Zulaport Cutthroat", how: "every death drains each opponent for 1", colors: "B", ability: "dies, each opponent loses 1 life" },
      { card: "Bastion of Remembrance", how: "every death drains each opponent for 1", colors: "B", ability: "dies, each opponent loses 1 life" },
      { card: "Blood Artist", how: "every death drains 1, aimed anywhere", colors: "B", ability: "target player loses 1 life" },
      { card: "Cruel Celebrant", how: "every death drains each opponent for 1", colors: "WB", ability: "each opponent loses 1 life" },
    ],
  },
  {
    // nur bei echtem Opfern (Blowfly Infestation o. ae. toetet, ohne zu opfern)
    match: /(near-)?infinite (creature|artifact) sacrifice triggers/i,
    pays: [{ card: "Mayhem Devil", how: "every sacrifice pings for 1", colors: "BR", ability: "sacrifices a permanent" }],
  },
  {
    match: /(near-)?infinite (draw triggers|card draw)$|infinite looting/i,
    pays: [
      { card: "Psychosis Crawler", how: "every draw costs each opponent 1 life", colors: "", ability: "Whenever you draw a card" },
      { card: "Niv-Mizzet, Parun", how: "every draw pings for 1", colors: "UR", ability: "Whenever you draw a card" },
      { card: "Thassa's Oracle", how: "draw your deck, then cast it to win", colors: "U", ability: "you win the game" },
    ],
  },
  {
    // Storm-Zaehler = gewirkte Zauber (Kopien vom Isochron Scepter werden auch gewirkt)
    match: /(near-)?infinite storm count/i,
    pays: [
      { card: "Aetherflux Reservoir", how: "every spell gains life, then pay 50 to shoot 50", colors: "", ability: "Pay 50 life" },
      { card: "Grapeshot", how: "one storm copy per point of damage", colors: "R", ability: "deals 1 damage to any target" },
      { card: "Tendrils of Agony", how: "storm copies drain every opponent out", colors: "B", ability: "loses 2 life" },
      { card: "Brain Freeze", how: "storm copies mill every opponent out", colors: "U", ability: "mills three cards" },
    ],
  },
  {
    match: /infinite (colorless|colored|red|blue|black|white|green) mana|infinite mana (creatures|lands|permanents|artifacts|legendary|nonland)|infinite .*mana of colors|near-infinite (colored )?mana/i,
    pays: [], // siehe manaPays()
  },
  {
    match: /(near-)?infinite artifact (ltb|sacrifice triggers)/i,
    pays: [
      { card: "Marionette Apprentice", how: "every artifact dying drains each opponent", colors: "B", ability: "each opponent loses 1 life" },
      { card: "Disciple of the Vault", how: "every artifact dying costs an opponent 1", colors: "B", ability: "target opponent lose 1 life" },
    ],
  },
  {
    match: /(near-)?infinite (creature etb|(tapped )?creature tokens)/i,
    pays: [
      { card: "Impact Tremors", how: "every creature entering pings each opponent", colors: "R", ability: "deals 1 damage to each opponent" },
      { card: "Purphoros, God of the Forge", how: "every creature entering deals 2 to each opponent", colors: "R", ability: "deals 2 damage to each opponent" },
      { card: "Corpse Knight", how: "every creature entering costs each opponent 1", colors: "WB", ability: "each opponent loses 1 life" },
      ALTAR,
    ],
  },
  {
    // Blinken: auch Nicht-Kreaturen -> nur der Payoff, der auf jede bleibende Karte reagiert
    match: /infinite blinking/i,
    pays: [ALTAR],
  },
  {
    match: /(near-)?infinite (tapped )?creature tokens/i,
    // Spielmarken haben Einsatzverzoegerung: gewinnt erst im naechsten Kampf
    pays: [{ card: "Craterhoof Behemoth", how: "next turn, the army swings for lethal", colors: "G", ability: "creatures you control gain trample" }],
  },
  {
    match: /(near-)?infinite artifact (etb|tokens)|infinite tapped (treasure|food|clue)/i,
    pays: [{ card: "Reckless Fireweaver", how: "every artifact entering pings each opponent", colors: "R", ability: "deals 1 damage to each opponent" }, ALTAR],
  },
  {
    match: /(near-)?infinite magecraft triggers/i,
    pays: [
      { card: "Professor Onyx", how: "every spell or copy drains the table for 2", colors: "B", ability: "Magecraft" },
      { card: "Witherbloom Apprentice", how: "every spell or copy drains the table for 1", colors: "BG", ability: "Magecraft" },
    ],
  },
  {
    match: /(near-)?infinite landfall triggers|infinite (tapped )?land tokens/i,
    pays: [
      { card: "Tunneling Geopede", how: "every land entering pings each opponent", colors: "R", ability: "Landfall" },
      { card: "Retreat to Hagra", how: "every land entering drains each opponent", colors: "B", ability: "Each opponent loses 1 life" },
      { card: "Ruin Crab", how: "every land entering mills each opponent 3", colors: "U", ability: "Landfall" },
      ALTAR,
    ],
  },
  {
    match: /(near-)?infinite (self-discard|rummaging)/i,
    pays: [
      { card: "Glint-Horn Buccaneer", how: "every discard pings each opponent", colors: "R", ability: "Whenever you discard a card" },
      { card: "Mystic Redaction", how: "every discard mills each opponent for 2", colors: "U", ability: "Whenever you discard a card" },
    ],
  },
  {
    match: /infinite self-mill|exile your library/i,
    pays: [{ card: "Thassa's Oracle", how: "with no library left, the Oracle wins", colors: "U", ability: "you win the game" }],
  },
  {
    match: /(near-)?infinite (lifegain|lifegain triggers)$/i,
    pays: [
      { card: "Sanguine Bond", how: "every life you gain, an opponent loses", colors: "B", ability: "Whenever you gain life" },
      { card: "Vito, Thorn of the Dusk Rose", how: "every life you gain, an opponent loses", colors: "B", ability: "Whenever you gain life" },
      { card: "Felidar Sovereign", how: "hit 40 life, win on your next upkeep", colors: "W", ability: "you win the game" },
    ],
  },
  // Bewusst KEINE Regel fuer "infinitely large creature" / "+1/+1 counters on a creature":
  // eine riesige Kreatur (Fling, Rogue's Passage) erledigt nur EINEN Gegner, im Commander also kein Sieg.
];

/** X-Spells / Mana-Sinks je nach Mana-Art (nur solche, die alle Gegner treffen) */
function manaPays(result: string): Pay[] {
  if (/only be spent/i.test(result)) return []; // z. B. Food Chain: nur fuer Kreaturen
  const ballista: Pay = { card: "Walking Ballista", how: "cast it for a huge X, ping everyone out", colors: "", ability: "with X +1/+1 counters|Remove a +1/+1 counter" };
  if (/colorless/i.test(result)) return [ballista];
  return [
    { card: "Exsanguinate", how: "a huge X drains every opponent out", colors: "B", ability: "Each opponent loses X life" },
    { card: "Torment of Hailfire", how: "a huge X grinds every opponent down", colors: "B", ability: "Repeat the following process X times" },
    { card: "Crackle with Power", how: "a huge X burns every opponent out", colors: "R", ability: "deals five times X damage" },
    ballista,
  ];
}

function fits(identity: string, colors: string): boolean {
  const id = identity.toUpperCase();
  return [...colors].every((ch) => id.includes(ch));
}

/** Wie gewinnt die Combo? */
export function comboWinInfo(c: Pick<Combo, "results" | "identity" | "cards">): ComboWinInfo {
  const results = c.results ?? [];
  const win = results.find((r) => WINS.some((re) => re.test(r)));
  if (win) return { kind: "wins", result: win };

  const inCombo = new Set(c.cards.map((x) => x.name.toLowerCase()));
  const found: (Pay & { uses: string })[] = [];
  for (const rule of RULES) {
    for (const r of results) {
      if (!rule.match.test(r)) continue;
      const pays = rule.pays.length ? rule.pays : /mana/i.test(r) ? manaPays(r) : [];
      for (const p of pays) {
        if (!fits(c.identity, p.colors) || inCombo.has(p.card.toLowerCase())) continue;
        if (found.some((f) => f.card === p.card)) continue;
        found.push({ ...p, uses: r });
      }
    }
  }
  if (found.length) {
    const strip = ({ colors: _c, ...f }: Pay & { uses: string }): ComboFinisher => f;
    return { kind: "finisher", finisher: strip(found[0]), alternatives: found.slice(1, 3).map(strip) };
  }
  const lock = results.find((r) => LOCKS.some((re) => re.test(r)));
  if (lock) return { kind: "lock", result: lock };
  return { kind: "none" };
}

export function comboFinisher(c: Pick<Combo, "results" | "identity" | "cards">): ComboFinisher | null {
  const w = comboWinInfo(c);
  return w.kind === "finisher" ? w.finisher : null;
}

/** Eine Zeile fuer Caption/Sprecher: "To actually win, add Zulaport Cutthroat: every creature death drains each opponent for 1." */
export function comboFinisherLine(c: Pick<Combo, "results" | "identity" | "cards">): string | null {
  const w = comboWinInfo(c);
  if (w.kind === "finisher") return `To actually win, add ${w.finisher.card}: ${w.finisher.how}.`;
  if (w.kind === "lock") return "It doesn't kill on its own: it locks the table while your normal threats finish the game.";
  if (w.kind === "none") return "It doesn't win by itself, so you still need a payoff that uses the loop.";
  return null;
}

/**
 * Caption-Zeile "How it wins: ..." (neben "What you need" / "How to stop it").
 * Siegkarte mit Hinweis, dass sie nicht zur Combo zaehlt, plus bis zu 2 Alternativen.
 */
export function comboWinCaption(c: Pick<Combo, "results" | "identity" | "cards">): string {
  const w = comboWinInfo(c);
  switch (w.kind) {
    case "finisher": {
      const alt = w.alternatives.map((a) => a.card);
      return `How it wins: it doesn't on its own. Add ${w.finisher.card} (extra card, not part of the combo): ${w.finisher.how}.${alt.length ? ` Also works: ${alt.join(", ")}.` : ""}`;
    }
    case "wins":
      return /win the game|loses? the game/i.test(w.result)
        ? "How it wins: no extra card needed, it ends the game on its own."
        : `How it wins: no extra card needed, ${w.result.charAt(0).toLowerCase() + w.result.slice(1)} is lethal on its own.`;
    case "lock":
      return "How it wins: it doesn't kill anyone, it's a lock. Your other threats finish the game while the table can't do anything.";
    case "none":
      return "How it wins: it doesn't win by itself, so you still need a payoff that uses the loop.";
  }
}

/**
 * Kurzer Nachsatz zum Ergebnis, wenn KEIN eigener Siegkarten-Beat kommt:
 *  - gewinnt selbst: "That's game." (nicht, wenn das Ergebnis schon "win the game" sagt)
 *  - Lock / kein Payoff: ehrlich sagen, dass es allein nicht gewinnt
 */
export function comboWinTail(w: ComboWinInfo, spokenResult = ""): string {
  if (w.kind === "wins") return /win|lose/i.test(spokenResult) ? "" : "That's game.";
  if (w.kind === "lock") return "It doesn't kill, it locks them out.";
  if (w.kind === "none") return "You still need a payoff to win with it.";
  return "";
}

/** Oracle-Absaetze der Siegkarte, die markiert werden (der mit ability, sonst der "schadenste") */
export function finisherAbilities(card: Pick<ComboCard, "oracle">, f: Pick<ComboFinisher, "ability">): string[] {
  const paras = (card.oracle ?? "").split("\n").map((p) => p.trim()).filter((p) => p && p !== "//");
  // mehrere Textstuecke mit "|" (z. B. Walking Ballista: X-Zaehler + Schaden), hoechstens 2 Absaetze
  const wants = (f.ability ?? "").toLowerCase().split("|").filter(Boolean);
  const hits = paras.filter((p) => wants.some((w) => p.toLowerCase().includes(w))).slice(0, 2);
  if (hits.length) return hits;
  const dmg = paras.find((p) => /opponent|damage|loses? .*life|win the game|mills?/i.test(p));
  return dmg ? [dmg] : paras.slice(-1);
}

/** Siegkarte samt Scryfall-Daten (Bild, Oracle) */
export interface ComboWin {
  info: ComboWinInfo;
  /** nur bei kind "finisher" und wenn Scryfall die Karte liefert */
  card: ComboCard | null;
  /** Faehigkeit(en) der Siegkarte, die markiert werden */
  abilities: string[];
}

const cache = new Map<string, ComboCard | null>();

/**
 * Siegkarte zur Renderzeit bestimmen und laden. Schlaegt Scryfall fehl, bleibt card null
 * (die Reels zeigen dann keinen Kartenbeat, die Caption-Zeile gibt es trotzdem).
 */
export async function loadComboWin(c: Pick<Combo, "results" | "identity" | "cards">): Promise<ComboWin> {
  const info = comboWinInfo(c);
  if (info.kind !== "finisher") return { info, card: null, abilities: [] };
  const name = info.finisher.card;
  if (!cache.has(name)) {
    try {
      const [card] = await loadComboCards([name]);
      cache.set(name, card?.oracle ? card : null);
    } catch (e) {
      console.warn(`[finisher] ${name}: ${(e as Error).message}`);
      return { info, card: null, abilities: [] };
    }
  }
  const card = cache.get(name) ?? null;
  return { info, card, abilities: card ? finisherAbilities(card, info.finisher) : [] };
}
