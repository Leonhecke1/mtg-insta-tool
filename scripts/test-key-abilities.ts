/**
 * Sichtpruefung fuer keyAbilities(): laeuft ueber ~30 Combos aus dem lokalen Vorrat
 * (src/combos/seed.json) und gibt je Karte die gewaehlten Faehigkeiten aus.
 *
 *   npx ts-node --transpile-only scripts/test-key-abilities.ts [anzahl] [start]
 *   npx ts-node --transpile-only scripts/test-key-abilities.ts 513-5034--46   (eine bestimmte Combo)
 *
 * Kartendaten kommen von Scryfall (eine Sammel-Anfrage pro 75 Karten) und werden in
 * out/oracle-cache.json zwischengespeichert, damit wiederholte Laeufe offline gehen.
 * Veroeffentlicht nichts, schreibt nur den Cache.
 */
import * as fs from "fs";
import * as path from "path";
import seed from "../src/combos/seed.json";
import { comboCountLabel, comboPlacementText, comboRequirementLines, scryfallToComboCard, toCombo, ComboCard } from "../src/combos/spellbook";

const CACHE = path.join(__dirname, "..", "out", "oracle-cache.json");

async function scryfallCards(names: string[]): Promise<Map<string, any>> {
  let cache: Record<string, any> = {};
  try {
    cache = JSON.parse(fs.readFileSync(CACHE, "utf8"));
  } catch {
    /* noch kein Cache */
  }
  const missing = [...new Set(names)].filter((n) => !cache[n]);
  for (let i = 0; i < missing.length; i += 75) {
    const chunk = missing.slice(i, i + 75);
    const res = await fetch("https://api.scryfall.com/cards/collection", {
      method: "POST",
      headers: { "User-Agent": "mtg-insta-tool/0.1", Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ identifiers: chunk.map((name) => ({ name: name.split(" // ")[0] })) }),
    });
    const j: any = await res.json();
    for (const c of j.data ?? []) {
      const hit = chunk.find((n) => n === c.name) ?? chunk.find((n) => c.name.startsWith(n.split(" // ")[0]));
      if (hit) cache[hit] = { name: c.name, oracle_text: c.oracle_text, card_faces: c.card_faces?.map((f: any) => ({ name: f.name, oracle_text: f.oracle_text, type_line: f.type_line })), type_line: c.type_line, color_identity: c.color_identity };
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  return new Map(Object.entries(cache));
}

(async () => {
  const all = seed as any[];
  const arg = process.argv[2];
  let picked: any[];
  if (arg && /-/.test(arg)) picked = all.filter((v) => v.id === arg);
  else {
    const count = Number(arg ?? 30);
    const start = Number(process.argv[3] ?? 0);
    // gestreut ueber den Vorrat, nicht nur die beliebtesten
    const stride = Math.max(1, Math.floor((all.length - start) / count));
    picked = Array.from({ length: count }, (_, i) => all[start + i * stride]).filter(Boolean);
  }
  const names = picked.flatMap((v) => v.uses.map((u: any) => u.card.name));
  const sc = await scryfallCards(names);
  for (const v of picked) {
    const steps = String(v.description).split("\n").map((s: string) => s.trim()).filter(Boolean);
    const cards: ComboCard[] = v.uses.map((u: any) => scryfallToComboCard(u.card.name, sc.get(u.card.name)));
    const combo = toCombo(v, cards);
    console.log(`\n=== ${v.id}  ${cards.map((c) => c.name).join(" + ")}`);
    console.log(`    [${comboCountLabel(combo)}] ${comboRequirementLines(combo, { mana: true }).join(" | ")}`);
    steps.forEach((s, i) => console.log(`    ${i + 1}. ${s}`));
    for (const c of combo.cards) {
      console.log(`  > ${c.name}${c.zones?.length ? `  (${comboPlacementText(c)})` : ""}`);
      (c.keyAbilities ?? []).forEach((a) => console.log(`      * ${a}`));
    }
    // SCRIPT=1: zusaetzlich Sprechtext und Caption des Reels (rendert nichts)
    if (process.env.SCRIPT) {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { comboScript, comboCaption } = require("../src/render/comboReel");
      const { beats, hookScreen } = comboScript(combo);
      console.log(`  -- screen: ${hookScreen}`);
      for (const b of beats) console.log(`  -- ${b.kind}: ${b.say}${b.lines ? `  [${b.lines.join(" / ")}]` : ""}`);
      console.log(`  -- caption:\n${comboCaption(combo).caption.replace(/^/gm, "     ")}`);
    }
  }
})();
