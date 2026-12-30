import seed from "../src/combos/seed.json";
import { comboWinInfo } from "../src/combos/finisher";
const stats: Record<string, number> = {};
const samples: string[] = [];
for (const v of seed as any[]) {
  const c = { results: v.produces.map((p: any) => p.feature.name), identity: v.identity ?? "", cards: v.uses.map((u: any) => ({ name: u.card.name })) };
  const w = comboWinInfo(c as any);
  stats[w.kind] = (stats[w.kind] ?? 0) + 1;
  if (samples.length < 40 && (w.kind !== "wins")) samples.push(`${v.id} [${c.identity}] ${c.cards.map((x: any) => x.name).join(" + ")}\n   ${c.results.slice(0, 4).join(" | ")}\n   -> ${w.kind === "finisher" ? `${w.finisher.card} (${w.finisher.how}) alt: ${w.alternatives.map((a) => a.card).join(", ")}` : w.kind === "lock" || w.kind === "wins" ? w.result : "none"}`);
}
console.log(stats);
console.log(samples.join("\n"));
const none = (seed as any[]).filter((v) => comboWinInfo({ results: v.produces.map((p: any) => p.feature.name), identity: v.identity ?? "", cards: v.uses.map((u: any) => ({ name: u.card.name })) } as any).kind === "none");
console.log("\nNONE examples:"); for (const v of none.slice(0, 15)) console.log(` [${v.identity}] ${v.produces.map((p: any) => p.feature.name).join(" | ")}`);
