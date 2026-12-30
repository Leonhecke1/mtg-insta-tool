/**
 * Sichtpruefung fuer comboCounterplay(): laeuft ueber ~40 Combos aus dem lokalen Vorrat
 * (src/combos/seed.json) und gibt je Combo die Antworten, die Anzeige-Zeilen und den
 * gesprochenen Satz aus. Auf falsche Regel-Aussagen pruefen!
 *
 *   npx ts-node --transpile-only scripts/test-counterplay.ts [anzahl] [start]
 *   npx ts-node --transpile-only scripts/test-counterplay.ts 1580-2034-4871 4821-5261   (bestimmte Combos)
 *   STEPS=1 ...   zeigt zusaetzlich die Spellbook-Schritte
 *
 * Kartendaten wie scripts/test-key-abilities.ts (Scryfall, Cache in out/oracle-cache.json).
 * Veroeffentlicht nichts.
 */
import * as fs from "fs";
import * as path from "path";
import seed from "../src/combos/seed.json";
import { comboPlacementText, scryfallToComboCard, toCombo, ComboCard } from "../src/combos/spellbook";
import { comboCounterplay, comboCounterplayLines, comboWeaknessLine, counterplayLine } from "../src/combos/counterplay";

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
  const args = process.argv.slice(2);
  let picked: any[];
  if (args[0] && /-/.test(args[0])) picked = all.filter((v) => args.includes(v.id));
  else {
    const count = Number(args[0] ?? 40);
    const start = Number(args[1] ?? 0);
    // gestreut ueber den Vorrat, nicht nur die beliebtesten
    const stride = Math.max(1, Math.floor((all.length - start) / count));
    picked = Array.from({ length: count }, (_, i) => all[start + i * stride]).filter(Boolean);
  }
  const sc = await scryfallCards(picked.flatMap((v) => v.uses.map((u: any) => u.card.name)));
  for (const v of picked) {
    const cards: ComboCard[] = v.uses.map((u: any) => scryfallToComboCard(u.card.name, sc.get(u.card.name)));
    const combo = toCombo(v, cards);
    console.log(`\n=== ${v.id}  ${combo.cards.map((c) => `${c.name} [${c.typeLine}${c.zones?.length ? `; ${comboPlacementText(c)}` : ""}]`).join(" + ")}`);
    if (combo.requires.length) console.log(`    requires: ${combo.requires.map((r) => r.template).join(", ")}`);
    console.log(`    results: ${combo.results.slice(0, 3).join(", ")}`);
    if (process.env.STEPS) combo.steps.forEach((s, i) => console.log(`    ${i + 1}. ${s}`));
    for (const it of comboCounterplay(combo)) console.log(`   ${it.weight.toFixed(1).padStart(5)} ${it.kind.padEnd(9)} ${counterplayLine(it, { examples: true })}`);
    console.log(`  LINES: ${comboCounterplayLines(combo).join(" | ")}`);
    console.log(`  SAY:   ${comboWeaknessLine(combo)}`);
  }
})();
