import { Combo } from "./spellbook";

/**
 * "Und wie gewinne ich damit?" – Viele Combos liefern nur einen Motor
 * (unendlich Mana, unendlich Death-Trigger, unendlich ETB …), gewinnen aber
 * nicht selbst. Hier wird regelbasiert eine passende Siegkarte (Payoff)
 * vorgeschlagen, die zur Farbidentitaet der Combo passt.
 *
 * Die Siegkarte zaehlt NICHT als Combo-Teil (der Count bleibt ehrlich), sie
 * wird als "+ Win-Con" separat gezeigt.
 */

export interface ComboFinisher {
  /** Kartenname (exakt, fuer Scryfall) */
  card: string;
  /** Kurzer Grund auf Englisch, z. B. "every death drains each opponent for 1" */
  how: string;
  /** Welches Ergebnis der Combo der Payoff ausnutzt */
  uses: string;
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
  /\binfinite (combat )?damage\b/i,
  /near-infinite damage/i,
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

type Pay = ComboFinisher & { colors: string };

/** Regeln in Prioritaet. colors: benoetigte Farbidentitaet ("" = farblos, ueberall spielbar) */
const RULES: { match: RegExp; pays: Omit<Pay, "uses">[] }[] = [
  {
    match: /infinite (death triggers|creature ltb|creature sacrifice triggers)|near-infinite creature ltb/i,
    pays: [
      { card: "Zulaport Cutthroat", how: "every creature death drains each opponent for 1", colors: "B" },
      { card: "Blood Artist", how: "every creature death drains an opponent for 1", colors: "B" },
      { card: "Cruel Celebrant", how: "every death drains each opponent for 1", colors: "WB" },
      { card: "Bastion of Remembrance", how: "every death drains each opponent for 1", colors: "B" },
    ],
  },
  {
    match: /infinite (draw triggers|card draw)|near-infinite draw triggers|infinite looting/i,
    pays: [
      { card: "Psychosis Crawler", how: "every card you draw pings each opponent for 1", colors: "" },
      { card: "Niv-Mizzet, Parun", how: "every card you draw deals 1 damage to any target", colors: "UR" },
      { card: "Thassa's Oracle", how: "draw your whole library, then cast it and win", colors: "U" },
    ],
  },
  {
    match: /infinite storm count/i,
    pays: [
      { card: "Aetherflux Reservoir", how: "every spell gains you life, then shoot 50 at each opponent", colors: "" },
      { card: "Grapeshot", how: "with infinite storm, one copy per point of damage", colors: "R" },
      { card: "Tendrils of Agony", how: "storm copies drain each opponent out", colors: "B" },
      { card: "Brain Freeze", how: "storm copies mill every opponent out", colors: "U" },
    ],
  },
  {
    match: /infinite (colorless|colored|red|blue|black|white|green) mana|infinite mana (creatures|lands|permanents|artifacts|legendary)|infinite .*mana of colors/i,
    pays: [], // siehe manaPays()
  },
  {
    match: /infinite (creature etb|creature tokens|blinking)|near-infinite creature (etb|tokens)/i,
    pays: [
      { card: "Impact Tremors", how: "every creature entering deals 1 damage to each opponent", colors: "R" },
      { card: "Purphoros, God of the Forge", how: "every creature entering deals 2 damage to each opponent", colors: "R" },
      { card: "Corpse Knight", how: "every creature entering drains each opponent for 1", colors: "B" },
      { card: "Elas il-Kor, Sadistic Pilgrim", how: "every creature entering gains you 1, every death drains", colors: "WB" },
      { card: "Craterhoof Behemoth", how: "turn the token army into a lethal swing", colors: "G" },
      { card: "Altar of the Brood", how: "every permanent entering mills each opponent, until they are empty", colors: "" },
    ],
  },
  {
    match: /infinite artifact (etb|tokens)|infinite tapped (treasure|food|clue)/i,
    pays: [
      { card: "Reckless Fireweaver", how: "every artifact entering deals 1 damage to each opponent", colors: "R" },
      { card: "Marionette Apprentice", how: "every artifact entering and dying drains opponents", colors: "B" },
      { card: "Altar of the Brood", how: "every permanent entering mills each opponent, until they are empty", colors: "" },
    ],
  },
  {
    match: /infinite artifact (ltb|sacrifice triggers)/i,
    pays: [
      { card: "Disciple of the Vault", how: "every artifact hitting the graveyard drains 1", colors: "B" },
      { card: "Marionette Apprentice", how: "every artifact dying drains each opponent", colors: "B" },
    ],
  },
  {
    match: /infinite magecraft triggers|near-infinite magecraft/i,
    pays: [
      { card: "Professor Onyx", how: "every magecraft trigger drains each opponent for 2", colors: "B" },
      { card: "Witherbloom Apprentice", how: "every magecraft trigger drains each opponent for 1", colors: "BG" },
    ],
  },
  {
    match: /infinite landfall triggers/i,
    pays: [
      { card: "Akoum Hellhound", how: "every landfall deals 2 damage to each opponent", colors: "R" },
      { card: "Ob Nixilis, the Fallen", how: "every landfall makes a player lose 3 life", colors: "B" },
      { card: "Altar of the Brood", how: "every permanent entering mills each opponent, until they are empty", colors: "" },
    ],
  },
  {
    match: /infinite (self-discard|rummaging)|near-infinite self-discard/i,
    pays: [{ card: "Glint-Horn Buccaneer", how: "every discard deals 1 damage to each opponent", colors: "R" }],
  },
  {
    match: /infinite self-mill|exile your library/i,
    pays: [
      { card: "Thassa's Oracle", how: "with an empty library, the Oracle trigger wins", colors: "U" },
      { card: "Syr Konrad, the Grim", how: "every creature card hitting the graveyard pings each opponent", colors: "B" },
    ],
  },
  {
    match: /infinite (lifegain|lifegain triggers)|near-infinite lifegain/i,
    pays: [
      { card: "Sanguine Bond", how: "every life you gain makes an opponent lose that much", colors: "B" },
      { card: "Vito, Thorn of the Dusk Rose", how: "every life you gain drains an opponent", colors: "B" },
      { card: "Felidar Sovereign", how: "sit at 40+ life and win on your upkeep", colors: "W" },
    ],
  },
  {
    match: /\+1\/\+1 counters on a creature|infinitely large creature|infinite power/i,
    pays: [
      { card: "Fling", how: "throw the huge creature at an opponent's face", colors: "R" },
      { card: "Rogue's Passage", how: "make the huge creature unblockable", colors: "" },
    ],
  },
];

/** X-Spells / Mana-Sinks je nach Mana-Art */
function manaPays(result: string): Omit<Pay, "uses">[] {
  if (/only be spent/i.test(result)) return []; // z. B. Food Chain: nur fuer Kreaturen
  const colorless = /colorless/i.test(result);
  const ballista = { card: "Walking Ballista", how: "cast it for X = infinite and ping everyone out", colors: "" };
  if (colorless) return [ballista];
  return [
    { card: "Exsanguinate", how: "X = infinite drains every opponent at once", colors: "B" },
    { card: "Torment of Hailfire", how: "X = infinite: every opponent loses everything", colors: "B" },
    { card: "Crackle with Power", how: "X = infinite damage to each opponent", colors: "R" },
    { card: "Banefire", how: "X = infinite damage, can't be countered", colors: "R" },
    { card: "Stroke of Genius", how: "make an opponent draw their whole library", colors: "U" },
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
  const found: Pay[] = [];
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
    // farbige Payoffs vor farblosen, wenn die Combo Farben hat (wirkt "on-theme"); sonst Reihenfolge der Regeln
    const strip = ({ colors: _c, ...f }: Pay): ComboFinisher => f;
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
