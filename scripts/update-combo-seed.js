// Combo-Vorrat (src/combos/seed.json) neu von Commander Spellbook laden.
// Lokal ausfuehren (der Server wird von Spellbook mit 403 geblockt):
//   node scripts/update-combo-seed.js
// danach committen und pushen.
//
// Gespeichert wird dasselbe Format wie die API (nur die Felder, die spellbook.ts nutzt):
//  - uses[]:     Karte + Zone ("B" Spielfeld, "H" Hand, "G" Friedhof, "L" Bibliothek,
//                "E" Exil, "C" Kommandozone), Zustaende ("tapped", "exiled by ..."),
//                Menge, mustBeCommander
//  - requires[]: frei waehlbare Zusatzkarten ("Permanent Castable for {C}") mit
//                Menge, Zone und Zustand. Zaehlen als eigenes Combo-Teil!
//  - easyPrerequisites / notablePrerequisites / manaNeeded
const fs = require("fs");
const path = require("path");

const STATE_KEYS = ["battlefieldCardState", "exileCardState", "graveyardCardState", "libraryCardState"];
/** Zone und Zustand einer Karte/Vorlage, leere Felder weglassen */
function placement(x) {
  const out = { quantity: x.quantity || 1, zoneLocations: x.zoneLocations || [] };
  for (const k of STATE_KEYS) if (x[k]) out[k] = x[k];
  if (x.mustBeCommander) out.mustBeCommander = true;
  return out;
}

(async () => {
  const q = "cards<=3 legal:commander price<=40";
  const out = [];
  const seen = new Set();
  for (const offset of [0, 100, 200, 300, 400]) {
    const url = `https://backend.commanderspellbook.com/variants/?q=${encodeURIComponent(q)}&ordering=-popularity&limit=100&offset=${offset}`;
    const r = await fetch(url, { headers: { "User-Agent": "mtg-insta-tool/0.1", Accept: "application/json" } });
    if (!r.ok) throw new Error(`Commander Spellbook ${r.status}`);
    const j = await r.json();
    for (const v of j.results || []) {
      const names = (v.uses || []).map((u) => u.card && u.card.name).filter(Boolean);
      const key = [...names].sort().join("+");
      if (seen.has(key) || !(v.description || "").trim() || !(v.produces || []).length) continue;
      seen.add(key);
      out.push({
        id: v.id,
        uses: (v.uses || []).filter((u) => u.card && u.card.name).map((u) => ({ card: { name: u.card.name }, ...placement(u) })),
        requires: (v.requires || [])
          .filter((t) => t.template && t.template.name)
          .map((t) => ({
            template: { name: t.template.name, ...(t.template.scryfallQuery ? { scryfallQuery: t.template.scryfallQuery } : {}) },
            ...placement(t),
          })),
        produces: (v.produces || []).slice(0, 4).map((p) => ({ feature: { name: p.feature && p.feature.name } })),
        description: v.description,
        easyPrerequisites: v.easyPrerequisites || "",
        notablePrerequisites: v.notablePrerequisites || "",
        manaNeeded: v.manaNeeded || "",
        prices: { cardmarket: v.prices && v.prices.cardmarket },
        bracketTag: v.bracketTag,
        identity: v.identity,
        popularity: v.popularity,
      });
    }
    await new Promise((res) => setTimeout(res, 1500)); // API schonen
  }
  const file = path.join(__dirname, "..", "src", "combos", "seed.json");
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`${out.length} Combos -> ${file}`);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
