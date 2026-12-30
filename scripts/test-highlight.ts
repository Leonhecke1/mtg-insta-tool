/**
 * Sichtpruefung fuer die Markierung im Kartenbild (src/render/cardOcr.ts):
 * ~30 Karten aus Combos des lokalen Vorrats (Faehigkeiten wie im Reel ueber keyAbilities)
 * und einige Commander (Faehigkeit per Muster). Je Karte ein PNG mit den berechneten
 * Rechtecken nach out/highlight-test/, dazu contact-sheet.png und results.json.
 *
 *   npx ts-node --transpile-only scripts/test-highlight.ts [Filter]
 *
 * Braucht Netz fuer Scryfall (Kartendaten + Bilder); OCR-Ergebnisse landen in <DATA_DIR>/ocr/.
 * Veroeffentlicht nichts.
 */
import * as fs from "fs";
import * as path from "path";
import { PNG } from "pngjs";
import puppeteer from "puppeteer";
import seed from "../src/combos/seed.json";
import { scryfallToComboCard, toCombo } from "../src/combos/spellbook";
import { closeOcr, locateAbilities } from "../src/render/cardOcr";

const OUT = path.join(__dirname, "..", "out", "highlight-test");

/** Combo-Karten: Name -> Combo-ID (leer = erste Combo im Vorrat mit dieser Karte) */
const COMBO_CARDS: [string, string?][] = [
  ["Isochron Scepter", "4821-5261"],
  ["Dramatic Reversal", "4821-5261"],
  ["Pitiless Plunderer", "1580-2034-4871"],
  ["Ashnod's Altar", "1580-2034-4871"],
  ["Reassembling Skeleton", "1580-2034-4871"],
  ["Peregrin Took", "1575-4321"],
  ["Nuka-Cola Vending Machine", "1575-4321"],
  ["There and Back Again", "112-974"],
  ["Clockspinning", "112-974"],
  ["Jace, Wielder of Mysteries", "742-3096"],
  ["Mikaeus, the Unhallowed", "628-1495"],
  ["Triskelion", "628-1495"],
  ["Kiki-Jiki, Mirror Breaker"],
  ["Walking Ballista"],
  ["Heliod, Sun-Crowned"],
  ["Sanguine Bond"],
  ["Mindcrank"],
  ["Bloom Tender"],
  ["Devoted Druid"],
  ["Thopter Foundry"],
  ["Sword of the Meek"],
  ["Basalt Monolith"],
  ["Rings of Brighthearth"],
  ["Nim Deathmantle"],
  ["Deadeye Navigator"],
  ["Kinnan, Bonder Prodigy"],
  ["Food Chain"],
  ["Squee, the Immortal"],
  ["Gravecrawler"],
  // QA-Faelle: mehrsaetzige Faehigkeit, alter Wortlaut, Raum-Karte (Text quer)
  ["Thassa's Oracle", "742-1295"],
  ["Demonic Consultation", "742-1295"],
  ["Secret Arcade // Dusty Parlor", "3729-6023"],
];
/** Commander & Sonderfaelle: Name -> Muster fuer die Faehigkeit (wie partnerAbility/engineClaim) */
const MANUAL: [string, RegExp][] = [
  ["Vial Smasher the Fierce", /Whenever you cast your first spell/],
  ["Gilanra, Caller of Wirewood", /\{T\}: Add/],
  ["Ghalta, Primal Hunger", /costs \{X\} less/],
  ["Syr Konrad, the Grim", /Whenever another creature dies/],
  ["Hazel of the Rootbloom", /At the beginning of your end step/],
  ["Kitchen Finks", /^Persist/],
  ["Delver of Secrets", /At the beginning of your upkeep/],
  ["Search for Azcanta", /^\{2\}\{U\}, \{T\}/],
];

async function collection(names: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  for (let i = 0; i < names.length; i += 75) {
    const chunk = names.slice(i, i + 75);
    const res = await fetch("https://api.scryfall.com/cards/collection", {
      method: "POST",
      headers: { "User-Agent": "mtg-insta-tool/0.1", Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ identifiers: chunk.map((name) => ({ name: name.split(" // ")[0] })) }),
    });
    const j: any = await res.json();
    for (const c of j.data ?? []) {
      const hit = chunk.find((n) => n === c.name) ?? chunk.find((n) => c.name.startsWith(n.split(" // ")[0]));
      if (hit) out.set(hit, c);
    }
  }
  return out;
}

/** Rechtecke ins Kartenbild malen (gelb gefuellt, roter Rand) */
function debugPng(src: string, marks: { x0: number; x1: number; y0: number; y1: number }[][], file: string) {
  const buf = Buffer.from(src.split(",")[1], "base64");
  const img = PNG.sync.read(buf);
  const { width: W, height: H, data } = img;
  const colors = [
    [255, 214, 30],
    [40, 200, 255],
    [255, 90, 200],
  ];
  marks.forEach((ms, ai) =>
    ms.forEach((m) => {
      const [r, g, b] = colors[ai % colors.length];
      const x0 = Math.max(0, Math.round(m.x0 * W)), x1 = Math.min(W - 1, Math.round(m.x1 * W));
      const y0 = Math.max(0, Math.round(m.y0 * H)), y1 = Math.min(H - 1, Math.round(m.y1 * H));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const i = (y * W + x) * 4;
          const edge = y - y0 < 2 || y1 - y < 2 || x - x0 < 2 || x1 - x < 2;
          if (edge) {
            data[i] = 230;
            data[i + 1] = 20;
            data[i + 2] = 20;
            data[i + 3] = 255;
          } else {
            data[i] = (data[i] * r) / 255;
            data[i + 1] = (data[i + 1] * g) / 255;
            data[i + 2] = (data[i + 2] * b) / 255;
          }
        }
    })
  );
  fs.writeFileSync(file, PNG.sync.write(img));
}

(async () => {
  const filter = process.argv[2]?.toLowerCase();
  fs.mkdirSync(OUT, { recursive: true });
  const all = seed as any[];
  // Combos laden (eine Scryfall-Sammelanfrage)
  const combos = COMBO_CARDS.map(([name, id]) => ({ name, v: id ? all.find((x) => x.id === id) : all.find((x) => x.uses.some((u: any) => u.card.name === name)) }));
  const names = [...new Set([...combos.flatMap((c) => c.v?.uses.map((u: any) => u.card.name) ?? []), ...MANUAL.map((m) => m[0])])];
  const sc = await collection(names);
  type Spec = { name: string; abilities: string[]; id?: string; image?: string; source: string };
  const specs: Spec[] = [];
  for (const { name, v } of combos) {
    if (!v) {
      console.warn(`keine Combo mit ${name}`);
      continue;
    }
    const cards = v.uses.map((u: any) => scryfallToComboCard(u.card.name, sc.get(u.card.name)));
    const combo = toCombo(v, cards);
    const k = combo.cards.find((c) => c.name === name)!;
    // wie comboReelDetail.shown()
    specs.push({ name, abilities: (k.keyAbilities ?? []).slice(0, 2), id: sc.get(name)?.id, image: k.image, source: `combo ${v.id}` });
  }
  for (const [name, re] of MANUAL) {
    const c = sc.get(name);
    const oracle: string = c?.oracle_text || (c?.card_faces ?? []).map((f: any) => f.oracle_text).join("\n");
    const line = oracle.split("\n").find((l) => re.test(l.replace(/\([^)]*\)/g, "").trim()) || re.test(l));
    const ab = line ? (/^Persist/.test(line) ? line.replace(/\s*\((.*)\)/, " — $1") : line.replace(/\s*\([^)]*\)/g, "").trim()) : "";
    specs.push({ name, abilities: ab ? [ab] : [], id: c?.id, source: "manual" });
  }
  // dunkler Secret-Lair-Druck (invertierter Rahmen): einmal mit ID (-> Wechsel auf normalen
  // Druck), einmal nur mit Bild (erzwingt OCR auf dem dunklen Kasten)
  const NUKA_SLD = "bd5cc052-7175-4bb8-a52c-f1fb80cb731a";
  const nukaAb = specs.find((s) => s.name === "Nuka-Cola Vending Machine")?.abilities ?? [];
  specs.push({ name: "Nuka-Cola (SLD id, print swap)", abilities: nukaAb, id: NUKA_SLD, source: "dark print" });
  specs.push({ name: "Nuka-Cola (SLD image, dark OCR)", abilities: nukaAb, image: `https://cards.scryfall.io/png/front/b/d/${NUKA_SLD}.png`, source: "dark print" });
  // alter Wortlaut erzwungen: Ice-Age-Druck (1995, "Remove ... from the game") nur ueber das Bild
  const consAb = specs.find((s) => s.name === "Demonic Consultation")?.abilities ?? [];
  specs.push({ name: "Demonic Consultation (1995 print, old wording)", abilities: consAb, image: "https://cards.scryfall.io/png/front/8/d/8d727b9b-6114-414d-9172-16b6e1db41cc.png", source: "old print" });
  // gewaehlter Druck nicht ladbar -> Ausweichen auf das Kartenbild selbst
  const thassa = specs.find((s) => s.name === "Thassa's Oracle");
  if (thassa) specs.push({ ...thassa, name: "Thassa's Oracle (bad print id, image fallback)", id: "00000000-0000-4000-8000-000000000000", source: "fallback" });
  const results: any[] = [];
  for (const s of specs) {
    if (filter && !s.name.toLowerCase().includes(filter)) continue;
    const t0 = Date.now();
    const loc = await locateAbilities({ scryfallId: s.id, image: s.image, name: s.name }, s.abilities, { debug: true });
    const slug = s.name.replace(/[^A-Za-z0-9]+/g, "-").toLowerCase();
    const file = path.join(OUT, `${slug}.png`);
    if (loc.src.startsWith("data:image/png")) debugPng(loc.src, loc.marks, file);
    const found = loc.marks.filter((m) => m.length).length;
    const r = { name: s.name, source: s.source, abilities: s.abilities, scores: loc.scores.map((x) => +x.toFixed(2)), lines: loc.marks.map((m) => m.length), found: `${found}/${s.abilities.length}`, printId: loc.printId, face: loc.face, ms: Date.now() - t0, file: path.basename(file) };
    results.push(r);
    console.log(`${s.name.padEnd(32)} ${r.found}  cover ${r.scores.join(",")}  lines ${r.lines.join(",")}  ${r.ms} ms`);
    if (process.env.DUMP_WORDS) console.log((loc.words ?? []).map((w) => w.t).join(" "));
  }
  await closeOcr();
  fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 1));
  // Kontaktbogen
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#222;color:#eee;font:13px sans-serif;display:grid;grid-template-columns:repeat(6,300px);gap:8px;padding:8px;width:${6 * 308 + 8}px">
${results
  .map(
    (r) =>
      `<div><img src="file:///${path.join(OUT, r.file).replace(/\\/g, "/")}" style="width:300px;display:block"><b>${esc(r.name)}</b> ${r.found}<br><span style="color:#aaa">${esc(r.abilities.map((a: string) => a.slice(0, 70)).join(" | "))}</span></div>`
  )
  .join("\n")}</body></html>`;
  const hf = path.join(OUT, "contact-sheet.html");
  fs.writeFileSync(hf, html);
  const browser = await puppeteer.launch({ args: ["--allow-file-access-from-files"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 6 * 308 + 16, height: 800 });
  await page.goto("file:///" + hf.replace(/\\/g, "/"), { waitUntil: "networkidle0" });
  await page.screenshot({ path: path.join(OUT, "contact-sheet.png"), fullPage: true });
  await browser.close();
  console.log(`-> ${path.join(OUT, "contact-sheet.png")}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
