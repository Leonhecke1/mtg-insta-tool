import { Combo, ComboCard, ComboRequirement } from "./spellbook";
import { activatedEffect } from "../skills/narration";

/**
 * Konterspiel: wie Gegner eine Combo stoppen koennen, regelbasiert aus den Daten
 * (Typzeile, Zone, Oracle-Text, Spellbook-Schritte). Kein LLM.
 *
 *   comboCounterplay(c)        -> alle Antworten, beste zuerst, ohne Doppelte
 *   comboCounterplayLines(c)   -> kurze Anzeige-Zeilen ("Kill Pitiless Plunderer in response (any creature removal)")
 *   comboWeaknessLine(c)       -> ein Satz zum Vorlesen ("Its weak spot: exile the Skeleton from the graveyard and the loop stops.")
 *
 * Regeln (bewusst vorsichtig; im Zweifel die sichere Antwort "ein Teil in Antwort entfernen"):
 *  - Permanent auf dem Feld -> passende Entfernung (Kreatur / Artefakt / Verzauberung / Land).
 *    "Exile" statt "Kill", wenn die Karte zurueckkommt oder unzerstoerbar wird.
 *    "in response", wenn der Loop den Stapel benutzt (Ausloeser oder Nicht-Mana-Faehigkeit),
 *    sonst "before it starts".
 *  - Karte startet im Friedhof oder kommt aus ihm zurueck -> Friedhof exilen (gezielt, sofort:
 *    Soul-Guide Lantern / Tormod's Crypt; vorher auch Bojuka Bog), Rest in Peace (Karten gehen
 *    gar nicht erst in den Friedhof), Grafdigger's Cage (nur Kreaturkarten aufs Feld bzw.
 *    Zauber aus dem Friedhof wirken).
 *  - "dies"-Ausloeser / Persist / Undying -> Rest in Peace (mit RiP wird ins Exil geschickt statt
 *    zu sterben: "dies" loest nie aus), Hushbringer (Kreaturen, die sterben, loesen nichts aus).
 *  - ETB-Ausloeser von Kreaturen -> Torpor Orb / Hushbringer.
 *  - Spontanzauber/Hexerei auf der Hand bzw. im Friedhof (wird gewirkt) -> Counterspell; Kopie
 *    unter Isochron Scepter wird GEWIRKT -> kann gekontert werden. Permanents auf der Hand bzw.
 *    in der Kommandozone -> kontern, bevor es losgeht. "can't be countered" -> nie.
 *  - Aktivierte Faehigkeiten: Nicht-Mana -> Pithing Needle / Sorcerous Spyglass;
 *    Mana-Faehigkeit -> Phyrexian Revoker (Needle nimmt Mana-Faehigkeiten aus!);
 *    Artefakt -> Null Rod / Collector Ouphe (auch Mana); Kreatur auf dem Feld -> Linvala /
 *    Cursed Totem (wirkt NICHT im Friedhof). Verliehene Faehigkeiten ("Equipped creature has")
 *    gehoeren der anderen Karte -> keine Needle auf die Ausruestung.
 *  - Kampfschaden-Ausloeser -> blocken oder Fog.
 *  - "Whenever you gain life" -> Lebensgewinn verhindern (Erebos, Tainted Remedy).
 *  - 2+ Kreaturen auf dem Feld -> Board-Wipe, aber nur VOR der Combo (danach zu spaet).
 *  - Commander -> Entfernen kostet sie jedes Mal {2} mehr (Commander-Steuer).
 *  - frei waehlbares Teil (Vorlage) auf dem Feld -> auch das kann man entfernen.
 *  - viel Mana noetig -> Mana-Druck (schwache Antwort, nur als Ergaenzung).
 */

export interface CounterplayItem {
  kind: "removal" | "graveyard" | "counter" | "stax" | "timing" | "lifegain" | "other";
  /** kurzes Englisch, z. B. "Exile the graveyard" */
  answer: string;
  /** Kurzname der Karte, die es trifft */
  target?: string;
  /** 1-2 bekannte Antwort-Karten, z. B. ["Bojuka Bog", "Rest in Peace"] */
  examples?: string[];
  weight: number;
  /** Warum es hilft, kurz ("Reassembling Skeleton can't come back") */
  why?: string;
  /** Wann: "in response" (waehrend des Loops), "before it starts", "before combat" */
  when?: string;
  /** Art der Antwort in Klammern ("any creature removal") */
  hint?: string;
  /** Index der getroffenen Karte in c.cards (fuer Bilder) */
  card?: number;
}

type Face = {
  /** Name wie auf der Karte (bei DFC/Split die benutzte Seite) */
  name: string;
  short: string;
  /** Gesprochener Kurzname: "the Skeleton" */
  nick: string;
  types: string;
  oracle: string;
  abilities: string[];
  zones: string[];
  state: string;
  commander: boolean;
  card?: number;
  template?: ComboRequirement;
};

const B = "on the battlefield";
const has = (types: string, t: string) => new RegExp(`\\b${t}\\b`, "i").test(types);
const PERMANENT = /\b(creature|artifact|enchantment|land|planeswalker|battle)\b/i;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Bei DFC/Split-Karten die Seite, die in den Schritten vorkommt */
function faceOf(k: ComboCard, steps: string): { name: string; types: string; oracle: string } {
  const names = k.name.split(" // ");
  const types = (k.typeLine || "").split(" // ");
  const oracles = (k.oracle || "").split(/\n\/\/\n/);
  let i = 0;
  if (names.length > 1 && !steps.includes(names[0]) && steps.includes(names[1])) i = 1;
  return { name: names[i] ?? k.name, types: types[i] ?? k.typeLine ?? "", oracle: oracles[i] ?? k.oracle ?? "" };
}

/** Gesprochener Kurzname: "Reassembling Skeleton" -> "the Skeleton", sonst der Kurzname */
function nickOf(short: string, all: string[]): string {
  const w = short.split(/\s+/);
  if (w.length !== 2 || /^(the|of)$/i.test(w[0]) || !/^[A-Z][a-z]+$/.test(w[1])) return short;
  const last = w[1];
  if (all.filter((s) => s !== short && s.split(/\s+/).pop() === last).length) return short;
  return `the ${last}`;
}

function facesOf(c: Combo): Face[] {
  const steps = c.steps.join("\n");
  const shorts = c.cards.map((k) => faceOf(k, steps).name.split(",")[0].trim());
  const faces: Face[] = c.cards.map((k, i) => {
    const f = faceOf(k, steps);
    const short = f.name.split(",")[0].trim();
    return {
      name: f.name,
      short,
      nick: nickOf(short, shorts),
      types: f.types,
      oracle: f.oracle,
      abilities: (k.keyAbilities ?? (k.keyText ?? "").split("\n")).map((a) => a.trim()).filter(Boolean),
      zones: k.zones ?? [],
      state: (k.state ?? "").trim(),
      // nur wenn es der Commander sein MUSS (sonst stimmt "Commander-Steuer" nicht sicher)
      commander: !!k.mustBeCommander,
      card: i,
    };
  });
  for (const r of c.requires ?? []) {
    const t = r.template.replace(/\s*\(.*\)$/, "").trim();
    faces.push({
      name: `the ${t.toLowerCase()}`,
      short: `the ${t.toLowerCase()}`,
      nick: `the ${t.toLowerCase()}`,
      types: /creature|dork|elf|goblin|zombie|persist|undying/i.test(t) ? "Creature" : /artifact|equipment|treasure|rock/i.test(t) ? "Artifact" : /enchantment|aura/i.test(t) ? "Enchantment" : /land/i.test(t) ? "Land" : "",
      oracle: /persist/i.test(t) ? "Persist" : /undying/i.test(t) ? "Undying" : "",
      abilities: [],
      zones: r.zones ?? [],
      state: (r.state ?? "").trim(),
      commander: !!r.mustBeCommander,
      template: r,
    });
  }
  return faces;
}

/** Steht die Karte in diesem Schritt? (voller Name, Kurzname oder Vorlage) */
function mentions(step: string, f: Face): boolean {
  if (f.template) {
    const key = f.template.template.split(/\s+/)[0];
    return new RegExp(`\\b(the|that) (${esc(key)}|creature|permanent)\\b`, "i").test(step);
  }
  return aliases(f).some((a) => step.includes(a));
}

/** Namen, unter denen Spellbook die Karte in den Schritten nennt: "Kodama of the East Tree" / "Kodama", "Sharuum the Hegemon" / "Sharuum" */
function aliases(f: Face): string[] {
  const out = [f.name, f.short];
  const first = f.short.split(/\s+/)[0];
  if (/\blegendary\b/i.test(f.types) && f.short.includes(" ") && first.length >= 4 && /^[A-Z]/.test(first) && !/^(The|Lord|Lady|Sir)$/.test(first)) out.push(first);
  return out;
}

/** Eigene aktivierte Faehigkeiten einer Karte (nicht verliehene, keine Loyalitaet) */
function ownActivated(f: Face): { text: string; mana: boolean; fromGraveyard: boolean }[] {
  return f.abilities
    .filter((a) => !/^(Equipped|Enchanted|Each|Other|Lands|Foods|Creatures|Artifacts|Permanents|Nontoken)\b/.test(a) && !/["“]/.test(a))
    .filter((a) => !/^\s*[+−-]?\d*X?\]?\s*:/.test(a) && !/^\[/.test(a))
    .map((a) => {
      const eff = activatedEffect(a.replace(/^[A-Z][a-z]+(?: [a-z]+)* — /, ""));
      if (!eff) return null;
      // Mana-Faehigkeit: erzeugt Mana, ohne Ziel ("{T}: Add {G}", "Vivid — {T}: For each color ..., add one mana")
      const mana = /(^|, )add (\{|one|two|three|x\b|an amount|that much|mana)/i.test(eff.trim()) && !/\btarget\b/i.test(eff);
      const fromGraveyard = /from your graveyard/i.test(eff) && /\b(this card|this creature|it)\b|^return\b/i.test(eff);
      return { text: a, mana, fromGraveyard };
    })
    .filter((x): x is { text: string; mana: boolean; fromGraveyard: boolean } => !!x);
}

const isTrigger = (a: string) => /^(?:[A-Z][a-z]+(?: [a-z]+)* — )?(When|Whenever|At)\b/.test(a);

function manaValue(s?: string): number {
  if (!s) return 0;
  return [...s.matchAll(/\{([^}]+)\}/g)].reduce((n, m) => n + (/^\d+$/.test(m[1]) ? +m[1] : /^[WUBRGCS]|\//i.test(m[1]) ? 1 : 0), 0);
}

export function comboCounterplay(c: Combo): CounterplayItem[] {
  const faces = facesOf(c);
  const stepsAll = c.steps.join("\n");
  // Nur echte Loops ("Repeat"): da stoppt Entfernen in Antwort die naechste Runde. Einmal-Combos
  // (Revel in Riches, Fraying Sanity): der Ausloeser loest trotzdem auf -> vorher antworten.
  const repeat = c.steps.find((s) => /^repeat/i.test(s.trim()));
  const loop = !!repeat;
  // "Repeat from step 2" / "Repeat step 4": nur diese Schritte laufen immer wieder
  const fromStep = Number(repeat?.match(/repeat (?:from )?steps? (\d+)/i)?.[1] ?? 1);
  const loopSteps = c.steps.slice(Math.max(0, fromStep - 1)).filter((s) => !/^repeat/i.test(s.trim()));
  const items: CounterplayItem[] = [];
  const push = (it: CounterplayItem) => items.push(it);

  // Benutzt der Loop den Stapel (dann kann man "in response" antworten)? Auch verliehene Faehigkeiten zaehlen.
  const nonManaActivated = (a: string) => {
    const inner = a.match(/["“]([^"”]+)["”]/)?.[1] ?? a;
    const eff = activatedEffect(inner.replace(/^[A-Z][a-z]+(?: [a-z]+)* — /, ""));
    return !!eff && !/(^|, )add (\{|one|two|three|x\b|an amount|that much|mana)/i.test(eff);
  };
  const usesStack =
    /\btrigger/i.test(stepsAll) ||
    /\bcast\b/i.test(stepsAll) ||
    c.steps.some((s) => /^activate\b/i.test(s.trim()) && !/\badding\b/i.test(s)) ||
    faces.some((f) => f.abilities.some((a) => nonManaActivated(a) || isTrigger(a)));
  const when = loop && usesStack ? "in response" : "before it starts";
  const combat = /combat damage/i.test(stepsAll) || faces.some((f) => f.abilities.some((a) => /deals combat damage/i.test(a)));
  /** Wird das Teil im Loop als Token kopiert? Dann hilft Entfernen des Originals mitten im Loop nicht mehr. */
  const copied = (f: Face) =>
    c.steps.some((s) => aliases(f).some((a) => new RegExp(`cop(y|ies) of [^.]*\\b${esc(a)}\\b`).test(s))) || /copy of this creature/i.test(f.oracle);
  /** Kommt das Teil nur im Aufbau vor (vor "Repeat from step N")? Dann ist es mitten im Loop egal. */
  const setupOnly = (f: Face) => c.steps.some((s) => mentions(s, f)) && !loopSteps.some((s) => mentions(s, f));
  /** Angriffs-Ausloeser: loest beim Angriff aus, also vor dem Kampf antworten */
  const attacks = (f: Face) => f.abilities.some((a) => /^whenever [^,]*\battacks\b/i.test(a)) || c.steps.some((s) => mentions(s, f) && /declare [^.]*attacker/i.test(s));
  const whenFor = (f: Face) => (attacks(f) || (combat && has(f.types, "creature")) ? "before combat" : copied(f) || setupOnly(f) ? "before it starts" : when);

  // Gewaehrt eine Karte den anderen Hexproof/Shroud?
  const teamHexproof = faces.some((f) => /\b(creatures|permanents) you control (have|gain) (hexproof|shroud)\b/i.test(f.oracle));

  // --- Wiederkehr aus dem Friedhof -------------------------------------------
  /** Wird genau diese Karte aus dem Friedhof geholt/gewirkt? ("returning Sharuum from your graveyard") */
  const returned = (s: string, f: Face) => {
    const m = s.match(/\b(returning|return|cast|casting|play|playing)\b([^.]*?)\bfrom (?:your|the|its owner's|their) (?:hand or from your )?graveyard/i);
    return !!m && (f.template ? /\b(it|the creature|the persist|the undying)\b/i.test(m[2]) && /persist|undying/i.test(s) : aliases(f).some((a) => m[2].includes(a)));
  };
  const dies = (s: string, f: Face) => !f.template && aliases(f).some((a) => s.includes(`${a} dies`) || new RegExp(`${esc(a)}'s (undying|persist)`).test(s));
  const recurs = (f: Face) =>
    f.zones.includes("in the graveyard") ||
    c.steps.some((s) => returned(s, f) || dies(s, f)) ||
    /^(persist|undying)\b/im.test(f.oracle) ||
    ownActivated(f).some((a) => a.fromGraveyard);
  // ... und zwar aufs Feld (fuer Grafdigger's Cage nur Kreaturkarten) bzw. als Zauber aus dem Friedhof
  const toBattlefield = (f: Face) =>
    /^(persist|undying)\b/im.test(f.oracle) ||
    ownActivated(f).some((a) => a.fromGraveyard && /battlefield/i.test(a.text)) ||
    c.steps.some((s) => (returned(s, f) || dies(s, f)) && /battlefield/i.test(s));
  const castFromGraveyard = (f: Face) => c.steps.some((s) => returned(s, f) && /\b(cast|play)/i.test(s) && /escape|flashback|from your graveyard/i.test(s));

  // Persist/Undying, die ein anderes Teil verleiht (Mikaeus: "have undying") oder per Vorlage
  const grantsUndying = faces.some((f) => /\bhave (persist|undying)\b/i.test(f.oracle));
  const diesTrigger =
    faces.some((f) => f.abilities.some((a) => isTrigger(a) && /\bdies\b/i.test(a.split(",")[0]))) ||
    faces.some((f) => /^(persist|undying)\b/im.test(f.oracle)) ||
    grantsUndying;
  // Holt etwas beliebige Kreaturen/Artefakte zurueck (Karmic Guide, Reveillark, Sharuum, Broodmoth, Undying fuer alle)?
  // Dann reicht "zerstoeren" bei keinem Teil: es kommt womoeglich zurueck -> exilen.
  const MASS_RETURN = /return [^.]*\b(creature|artifact|permanent) cards?\b[^.]*from your graveyard to the battlefield|\bdies, return it to the battlefield/i;
  /** Kann ein ANDERES Teil diese Karte aus dem Friedhof zurueckholen? (Broodmoth nur Kreaturen ohne Flugfaehigkeit, Mikaeus nur Nicht-Menschen) */
  const comesBackVia = (f: Face) =>
    faces.some(
      (g) =>
        g !== f &&
        (g.abilities.some(
          (a) =>
            MASS_RETURN.test(a) &&
            !(/without flying/i.test(a) && /^flying\b/im.test(f.oracle)) &&
            (/permanent cards?/i.test(a) || (/artifact cards?/i.test(a) && has(f.types, "artifact")) || (/creature cards?|dies, return it/i.test(a) && has(f.types, "creature")))
        ) ||
          (/\bhave (persist|undying)\b/i.test(g.oracle) && has(f.types, "creature") && !(/non-Human/i.test(g.oracle) && /\bHuman\b/.test(f.types))))
    );

  const recurring = faces.filter(recurs);
  for (const f of recurring) {
    const startsThere = f.zones.includes("in the graveyard") && !f.zones.includes("in hand");
    push({
      kind: "graveyard",
      answer: "Exile the graveyard",
      target: f.short,
      card: f.card,
      examples: startsThere ? ["Bojuka Bog", "Soul-Guide Lantern"] : ["Soul-Guide Lantern", "Tormod's Crypt"],
      why: `${f.template ? f.short : f.name} can't come back`,
      when: startsThere || !loop ? "before it starts" : "in response",
      weight: startsThere ? 10 : 8.2,
    });
  }
  if (recurring.length || diesTrigger) {
    const tokenDeaths = !recurring.length;
    push({
      kind: "graveyard",
      answer: "Shut off the graveyard",
      examples: tokenDeaths ? ["Rest in Peace"] : ["Rest in Peace", "Leyline of the Void"],
      why: diesTrigger ? "creatures get exiled instead of dying, so nothing triggers" : `${recurring[0].short} gets exiled instead`,
      when: "before it starts",
      weight: 6.2,
    });
    const caged = recurring.filter((f) => (toBattlefield(f) && (has(f.types, "creature") || /persist|undying/i.test(f.oracle))) || castFromGraveyard(f) && !has(f.types, "land"));
    if (caged.length || grantsUndying) {
      const f = caged[0];
      push({
        kind: "graveyard",
        answer: "Stop graveyard recursion",
        target: f?.short,
        card: f?.card,
        examples: ["Grafdigger's Cage"],
        why: f ? (castFromGraveyard(f) && !toBattlefield(f) ? `${f.short} can't be cast from the graveyard` : `${f.short} can't return to the battlefield`) : "undying creatures can't return",
        when: "before it starts",
        weight: 5.2,
      });
    }
  }
  if (diesTrigger) {
    push({
      kind: "stax",
      answer: "Turn off death triggers",
      examples: ["Hushbringer"],
      why: "creatures dying don't trigger anything",
      when: "before it starts",
      weight: 5,
    });
  }

  // --- Entfernung der Teile auf dem Feld -------------------------------------
  const onField = faces.filter((f) => (f.zones.includes(B) || (!f.zones.length && PERMANENT.test(f.types) && !f.template)) && !/^exiled\b/i.test(f.state));
  for (const f of onField) {
    if (!PERMANENT.test(f.types) && !f.template) continue;
    const creature = has(f.types, "creature");
    const artifact = has(f.types, "artifact");
    const enchantment = has(f.types, "enchantment");
    const land = has(f.types, "land") && !creature && !artifact;
    const walker = has(f.types, "planeswalker");
    const tough = /^indestructible\b/im.test(f.oracle) || /\bgains? indestructible\b/i.test(f.oracle);
    const hexproof = /^(hexproof|shroud)\b/im.test(f.oracle) || (creature && teamHexproof);
    const comes = recurring.includes(f);
    // Laender, die aus dem Friedhof wiederkommen: das regelt die Friedhof-Antwort
    if (comes && has(f.types, "land")) continue;
    const back = !comes && comesBackVia(f);
    const exile = tough || comes || /^(persist|undying)\b/im.test(f.oracle) || back;
    let verb = creature || walker ? (exile ? "Exile" : "Kill") : exile ? "Exile" : "Destroy";
    let hint = creature
      ? exile ? "exile-based removal" : "any creature removal"
      : artifact && enchantment ? "artifact or enchantment removal"
      : artifact ? "artifact removal"
      : enchantment ? "enchantment removal"
      : land ? "land destruction"
      : walker ? "attack it or kill it"
      : "any removal";
    let examples = creature
      ? artifact && !exile ? ["Abrade", "Swords to Plowshares"] : ["Swords to Plowshares", "Path to Exile"]
      : artifact || enchantment ? (tough ? ["Anguished Unmaking"] : ["Nature's Claim", artifact ? "Abrade" : "Generous Gift"])
      : land ? ["Strip Mine", "Ghost Quarter"]
      : walker ? ["Hero's Downfall"]
      : ["Generous Gift"];
    let weight = 8 + (creature ? 0.6 : artifact ? 0.4 : enchantment ? 0.1 : land ? -1.2 : 0);
    if (comes) weight -= 2.2; // kommt zurueck: Friedhof-Antwort ist besser
    if (f.template) weight -= 1.4;
    if (f.commander) weight -= 0.3;
    const w = whenFor(f);
    if (w !== when && w !== "before combat") weight -= 1.2; // nur vorher sinnvoll
    let why: string | undefined;
    if (hexproof) {
      verb = "Sweep away";
      hint = "it can't be targeted";
      examples = ["Toxic Deluge", "Wrath of God"];
      weight -= 3;
    }
    if (f.commander) why = "every recast costs {2} more";
    else if (tough && !hexproof) why = "it can turn indestructible";
    else if (back) why = "destroyed, it could come back";
    push({ kind: "removal", answer: `${verb} ${f.short}`, target: f.short, card: f.card, examples, hint, why, when: w, weight });
  }

  // Board-Wipe: nur vor der Combo, danach zu spaet
  const fieldCreatures = onField.filter((f) => has(f.types, "creature") && !f.template);
  if (fieldCreatures.length >= 2) {
    const tokens = c.results.some((r) => /token/i.test(r));
    push({
      kind: "removal",
      answer: "Wipe the board",
      examples: ["Wrath of God", "Toxic Deluge"],
      why: tokens ? `before it starts; once the tokens are out it's too late` : `hits ${fieldCreatures.map((f) => f.short).join(" and ")} at once`,
      when: "before it starts",
      weight: 3.6,
    });
  }

  // --- Kontern ----------------------------------------------------------------
  for (const f of faces) {
    if (f.template || /can't be countered/i.test(f.oracle)) continue;
    const spell = /\b(instant|sorcery)\b/i.test(f.types);
    const exiledBy = f.state.match(/^exiled by (.+)$/i)?.[1];
    const fromHand = f.zones.some((z) => z === "in hand" || z === "in the command zone");
    const fromGrave = castFromGraveyard(f);
    if (spell && exiledBy && /cast the copy/i.test(faces.find((x) => x.name === exiledBy || x.short === exiledBy)?.oracle ?? "")) {
      // Isochron Scepter / Spellbinder: die Kopie wird gewirkt -> kann gekontert werden
      push({ kind: "counter", answer: `Counter the ${f.short} copy`, target: f.short, card: f.card, examples: ["Counterspell", "Negate"], why: "the copy is cast, so it can be countered", when: "when it's cast", weight: 7 });
    } else if (spell && (fromHand || fromGrave || !f.zones.length)) {
      push({ kind: "counter", answer: `Counter ${f.short}`, target: f.short, card: f.card, examples: ["Counterspell", "Negate"], hint: "any counterspell", when: "when it's cast", weight: 8.6 });
    } else if (fromHand && PERMANENT.test(f.types) && !has(f.types, "land")) {
      const creature = has(f.types, "creature");
      push({
        kind: "counter",
        answer: `Counter ${f.short}`,
        target: f.short,
        card: f.card,
        examples: creature ? ["Counterspell", "Essence Scatter"] : ["Counterspell", "Negate"],
        why: f.commander ? "then it costs {2} more next time" : `it has to resolve first`,
        when: "when it's cast",
        weight: 7.4,
      });
    }
  }

  // --- Faehigkeiten abschalten -------------------------------------------------
  let needleDone = 0;
  for (const f of faces) {
    if (f.template) continue;
    const acts = ownActivated(f);
    if (!acts.length) continue;
    const onBf = onField.includes(f);
    const nonMana = acts.find((a) => !a.mana);
    if (nonMana && (onBf || nonMana.fromGraveyard) && needleDone < 2) {
      needleDone++;
      push({
        kind: "stax",
        answer: `Name ${f.short} with Pithing Needle`,
        target: f.short,
        card: f.card,
        examples: ["Pithing Needle", "Sorcerous Spyglass"],
        why: nonMana.fromGraveyard ? "Needle works in the graveyard too" : "its ability can't be activated",
        when: "before it starts",
        weight: 5.4 + (has(f.types, "artifact") ? 0.3 : 0),
      });
    } else if (!nonMana && onBf && !has(f.types, "land") && needleDone < 2) {
      // reine Mana-Faehigkeit: Pithing Needle hilft NICHT, Phyrexian Revoker schon
      needleDone++;
      push({ kind: "stax", answer: `Name ${f.short} with Phyrexian Revoker`, target: f.short, card: f.card, examples: ["Phyrexian Revoker"], why: "it's a mana ability, so Pithing Needle won't do it", when: "before it starts", weight: 4.4 });
    }
  }
  const artifactActs = onField.filter((f) => has(f.types, "artifact") && ownActivated(f).length);
  const treasure = /\btreasure\b/i.test(stepsAll) && /sacrific/i.test(stepsAll);
  if (artifactActs.length || treasure) {
    const f = artifactActs[0];
    push({
      kind: "stax",
      answer: "Turn off artifact abilities",
      target: f?.short,
      card: f?.card,
      examples: ["Null Rod", "Collector Ouphe"],
      why: f ? `${f.short} can't be activated${treasure ? ", Treasures neither" : ""}` : "the Treasures can't be cashed in",
      when: "before it starts",
      weight: 5.6,
    });
  }
  const creatureActs = onField.filter((f) => has(f.types, "creature") && !f.template && ownActivated(f).some((a) => !a.fromGraveyard));
  if (creatureActs.length) {
    const f = creatureActs[0];
    push({ kind: "stax", answer: "Turn off creature abilities", target: f.short, card: f.card, examples: ["Linvala, Keeper of Silence", "Cursed Totem"], why: `${f.short} can't be activated`, when: "before it starts", weight: 4.6 });
  }

  // ETB-Ausloeser von Kreaturen -> Torpor Orb / Hushbringer. Nur wenn der Effekt den Loop traegt
  // (Untap, Blink, Zurueckholen, Token/Kopie, Mana/Energie, Marken) - Godos "suche eine Ausruestung" z. B. nicht.
  const LOOP_EFFECT = /\buntap|\bexile\b[^.]*\breturn|\breturn\b[^.]*\b(graveyard|battlefield)|\bcreate\b|\bcop(y|ies)\b|\badd\b|you get \{E\}|counters? on each|\bgain control\b/i;
  const etbOf = (f: Face) =>
    f.abilities.find((a) => {
      const t = a.replace(/^[A-Z][a-z]+(?: [a-z]+)* — /, "");
      const head = t.split(",")[0];
      if (!/^(When|Whenever)\b.*\benters?\b/.test(head) || !LOOP_EFFECT.test(t.slice(head.length))) return false;
      const self = new RegExp(`\\b(this creature|${esc(f.short)}|${esc(f.name)})\\b`).test(head);
      return (self && has(f.types, "creature")) || /\bcreatures?\b/.test(head);
    });
  const etb = faces.find((f) => !f.template && etbOf(f));
  if (etb) {
    push({
      kind: "stax",
      answer: "Turn off enter triggers",
      target: etb.short,
      card: etb.card,
      examples: diesTrigger ? ["Hushbringer", "Torpor Orb"] : ["Torpor Orb", "Hushbringer"],
      why: `creatures entering don't trigger ${etb.short}`,
      when: "before it starts",
      weight: 5.1,
    });
  }

  // Ausloeser/aktivierte Faehigkeit kontern, die den Loop weitertreibt (Untap, Blink, Kopie)
  const stifle = faces.find(
    (f) => !f.template && onField.includes(f) && !setupOnly(f) && (etbOf(f) || ownActivated(f).some((a) => !a.mana && /\b(untap|copy|copies|exile)\b/i.test(a.text)))
  );
  if (stifle && loop) {
    push({ kind: "counter", answer: `Counter ${stifle.short}'s ability`, target: stifle.short, card: stifle.card, examples: ["Stifle", "Tale's End"], when: "in response", weight: 3.2 });
  }

  // --- Kampf --------------------------------------------------------------------
  if (combat) {
    const f = faces.find((x) => !x.template && x.abilities.some((a) => /deals combat damage/i.test(a))) ?? faces.find((x) => c.steps.some((s) => /combat damage/i.test(s) && mentions(s, x)));
    push({ kind: "timing", answer: f ? `Block or fog ${f.short}` : "Block or fog the attack", target: f?.short, card: f?.card, examples: ["Fog", "Holy Day"], why: "no combat damage, no trigger", when: "in combat", weight: 6.1 });
  }

  // --- Lebensgewinn ---------------------------------------------------------------
  const gain = faces.find((f) => f.abilities.some((a) => /^whenever you gain life\b/i.test(a)));
  if (gain) {
    push({ kind: "lifegain", answer: "Stop their life gain", target: gain.short, card: gain.card, examples: ["Erebos, God of the Dead", "Tainted Remedy"], why: `${gain.short} only triggers when they gain life`, when: "before it starts", weight: 5 });
  }

  // --- Mana-Druck ------------------------------------------------------------------
  const mv = manaValue(c.manaNeeded);
  if (mv >= 6) {
    const cost = c.manaNeeded!.match(/^(\{[^}]+\})+/)?.[0] ?? c.manaNeeded;
    push({ kind: "timing", answer: "Keep them off mana", why: `it needs ${cost}${cost !== c.manaNeeded ? "+" : ""} to start`, when: "before it starts", weight: 2 });
  }

  // Sicherheitsnetz
  if (!items.length) push({ kind: "other", answer: "Remove any piece in response", why: "every piece is needed", weight: 1 });

  // sortieren + doppelte raus (gleiche Antwort+Ziel)
  const seen = new Set<string>();
  return items
    .sort((a, b) => b.weight - a.weight)
    .filter((it) => {
      const key = `${it.answer}|${it.target ?? ""}`.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Anzeige-Zeile einer Antwort, ohne Punkt:
 *   "Kill Pitiless Plunderer in response (any creature removal)"
 *   "Exile the graveyard: Reassembling Skeleton can't come back"
 * Mit { examples: true } zusaetzlich die Beispielkarten: "... (Bojuka Bog, Soul-Guide Lantern)"
 */
export function counterplayLine(it: CounterplayItem, opts: { examples?: boolean } = {}): string {
  const when = it.when && /^(in response|before combat)$/.test(it.when) ? ` ${it.when}` : "";
  let s = `${it.answer}${when}`;
  if (it.why) s += `: ${it.why}`;
  else if (it.hint) s += ` (${it.hint})`;
  if (opts.examples && it.examples?.length) s += ` (${it.examples.slice(0, 2).join(", ")})`;
  return s;
}

/**
 * Auswahl fuer die Anzeige: beste zuerst, aber abwechslungsreich (max. 2 Entfernungen, sonst
 * je Art eine). Schwache Antworten (Gewicht < 3) nur, wenn sonst nichts da ist.
 */
export function pickCounterplay(c: Combo, max = 3): CounterplayItem[] {
  const all = comboCounterplay(c);
  const out: CounterplayItem[] = [];
  const perKind: Record<string, number> = {};
  const limit: Record<string, number> = { removal: 2 };
  for (const it of all) {
    if (out.length >= max) break;
    if (it.weight < 3 && out.length) continue;
    if ((perKind[it.kind] ?? 0) >= (limit[it.kind] ?? 1)) continue;
    perKind[it.kind] = (perKind[it.kind] ?? 0) + 1;
    out.push(it);
  }
  for (const it of all) if (out.length < max && it.weight >= 3 && !out.includes(it)) out.push(it);
  return out;
}

export function comboCounterplayLines(c: Combo, max = 3): string[] {
  return pickCounterplay(c, max).map((it) => counterplayLine(it));
}

/**
 * Fuer die Caption, als ein Satzteil (ohne Punkt):
 *   "exile the graveyard (Reassembling Skeleton can't come back), or kill Pitiless Plunderer in response (Swords to Plowshares, Path to Exile)"
 */
export function comboCounterplayCaption(c: Combo, max = 2): string {
  return pickCounterplay(c, max)
    .map((it) => {
      const when = it.when && /^(in response|before combat)$/.test(it.when) ? ` ${it.when}` : "";
      const extra = it.why ?? (it.examples?.length ? it.examples.slice(0, 2).join(", ") : it.hint);
      const a = /^[A-Z][a-z]+ /.test(it.answer) ? it.answer.charAt(0).toLowerCase() + it.answer.slice(1) : it.answer;
      return `${a}${when}${extra ? ` (${extra})` : ""}`;
    })
    .join(", or ");
}

/**
 * Ein Satz zum Vorlesen: "Its weak spot: exile the Skeleton from the graveyard and the loop stops."
 * { short: true } laesst den Nachsatz weg ("... from the graveyard."), fuer knappe Reels.
 */
export function comboWeaknessLine(c: Combo, opts: { short?: boolean } = {}): string {
  const line = weaknessLong(c);
  return opts.short ? line.replace(/,? and (the loop stops|the combo falls apart|it never gets going|nothing triggers)\.$/, ".") : line;
}

/** Gesprochener Kurzname einer Combo-Karte: "Reassembling Skeleton" -> "the Skeleton" (sonst der Kurzname) */
export function comboCardNick(c: Combo, card: ComboCard): string {
  const f = facesOf(c).find((x) => x.card === c.cards.indexOf(card));
  return f?.nick ?? card.shortName;
}

function weaknessLong(c: Combo): string {
  const it = comboCounterplay(c)[0];
  const faces = facesOf(c);
  const nick = (t?: string) => faces.find((f) => f.short === t)?.nick ?? t ?? "a piece";
  const loop = c.steps.some((s) => /^repeat/i.test(s.trim()));
  const stop = loop ? "the loop stops" : "the combo falls apart";
  const n = nick(it?.target);
  if (!it) return `Its weak spot: remove any piece in response and ${stop}.`;
  switch (it.kind) {
    case "graveyard":
      if (it.target && /^Exile/.test(it.answer)) return `Its weak spot: exile ${n} from the graveyard and ${stop}.`;
      return `Its weak spot: a Rest in Peace shuts the whole thing off.`;
    case "removal":
      if (!it.target) return `Its weak spot: a board wipe before it starts.`;
      if (/^Sweep/.test(it.answer)) return `Its weak spot: ${n} can't be targeted, so you need a board wipe.`;
      // Loop: "kill X in response and the loop stops" / "kill X before it starts"; sonst "kill X and the combo falls apart"
      if (it.when === "before it starts") return loop ? `Its weak spot: ${it.answer.split(" ")[0].toLowerCase()} ${n} before it starts.` : `Its weak spot: ${it.answer.split(" ")[0].toLowerCase()} ${n} and ${stop}.`;
      return `Its weak spot: ${it.answer.split(" ")[0].toLowerCase()} ${n}${it.when ? ` ${it.when}` : ""} and ${stop}.`;
    case "counter":
      if (/copy$/.test(it.answer)) return `Its weak spot: counter the copy of ${n.replace(/^the /, "")} and ${stop}.`;
      return `Its weak spot: counter ${n} and it never gets going.`;
    case "stax":
      if (/Needle/.test(it.answer)) return `Its weak spot: a Pithing Needle on ${n.replace(/^the /, "")} shuts it down.`;
      return `Its weak spot: ${it.examples?.[0] ?? "a hate piece"} shuts it down.`;
    case "timing":
      return it.target ? `Its weak spot: block or fog ${n}, and nothing triggers.` : `Its weak spot: ${it.answer.toLowerCase()}.`;
    case "lifegain":
      return `Its weak spot: stop their life gain and ${stop}.`;
    default:
      return `Its weak spot: remove any piece in response and ${stop}.`;
  }
}
