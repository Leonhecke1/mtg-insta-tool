import * as fs from "fs";
import * as path from "path";
import { PNG } from "pngjs";
import * as jpeg from "jpeg-js";
import { config } from "../config";
import { scryfall } from "../news/news";

/**
 * Wo steht eine Faehigkeit im Kartenbild? Per OCR (tesseract.js, laeuft offline in Node).
 *
 *  1. Druckversion waehlen: normale Rahmen (2015/2003/1997) mit hellem Textkasten; Showcase,
 *     randlose, Secret-Lair-/Promo-Sonderrahmen nur, wenn es nichts anderes gibt.
 *  2. Textkasten-Bereich ausschneiden, Graustufen, Kontrast strecken, 2,5x hochskalieren,
 *     bei dunklem Kasten invertieren -> tesseract -> Woerter mit Boxen und Zeilen.
 *     Ergebnis je Druckversion/Seite in <DATA_DIR>/ocr/ (Render bleibt schnell).
 *  3. Faehigkeit (Oracle-Text) gegen die OCR-Woerter ausrichten (lokales Alignment,
 *     unscharfe Wortgleichheit; Manasymbole als Platzhalter, eingeschobene/fehlende
 *     Woerter billig, damit Errata wie "enters the battlefield" -> "enters" oder
 *     Kartenname -> "this creature" nicht stoeren).
 *  4. Je getroffener Textzeile ein Rechteck vom ersten bis zum letzten Wort.
 * Zu wenig Treffer -> keine Markierung (lieber keine als eine falsche).
 *
 * Bilddaten: tesseract.js-core (WASM) und die eng-Daten (@tesseract.js-data/eng) liegen in
 * node_modules, es wird zur Laufzeit nichts heruntergeladen.
 */

export interface Rect {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

interface OcrWord {
  t: string;
  /** Zeilen-Nummer (fortlaufend ueber den ganzen Ausschnitt) */
  l: number;
  c: number;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
interface OcrLine {
  y0: number;
  y1: number;
}
interface OcrPage {
  v: number;
  dark: boolean;
  words: OcrWord[];
  lines: OcrLine[];
  /** Drehung vor der Erkennung (0/90/270); Woerter/Zeilen sind im gedrehten Bild angegeben */
  rot?: number;
}

export interface AbilityLocation {
  /** data:-URL des Bildes, auf das sich die Rechtecke beziehen */
  src: string;
  /** je Faehigkeit: Rechtecke je Zeile in Kartenbruchteilen (leer = nicht gefunden) */
  marks: Rect[][];
  /** je Faehigkeit: Anteil der Faehigkeit, der im Bild wiedergefunden wurde (0..1) */
  scores: number[];
  /** Textbereich (fuer die Kamera, falls nichts markiert wird) */
  box: { y0: number; y1: number };
  /** gewaehlte Druckversion / Seite */
  printId?: string;
  /** dunkler Textkasten (Marker dann aufhellend statt multiplizierend) */
  dark?: boolean;
  face?: number;
  /** OCR-Woerter (nur fuer Debug-Ausgaben) */
  words?: OcrWord[];
}

const OCR_VERSION = 4;
const UA = "mtg-insta-tool/0.1";
const ocrDir = () => path.join(config.dataDir, "ocr");

// --- Druckversion ------------------------------------------------------------

const BAD_EFFECTS = new Set(["showcase", "inverted", "etched", "shatteredglass", "fullart", "textless", "borderless", "waxingandwaningmoondfc"]);
// 2015er Rahmen zuerst (heutiger Oracle-Wortlaut); "future" (Mystery Booster 2) ist neu gedruckt,
// also auch heutiger Wortlaut; alte Rahmen haben oft alte Formulierungen ("remove from the game")
const FRAME_RANK: Record<string, number> = { "2015": 4, future: 3.5, "2003": 3, "1997": 2, "1993": 1 };

/** Druckversion mit normalem, hellem Textkasten? (hoeher = besser, <0 = ungeeignet) */
function printScore(c: any): number {
  if (!c || c.lang !== "en" || c.digital) return -1;
  if (["art_series", "token", "double_faced_token", "emblem", "planar", "scheme", "vanguard"].includes(c.layout)) return -1;
  if (!["black", "white"].includes(c.border_color)) return -1;
  if (c.full_art || c.textless) return -1;
  if ((c.frame_effects ?? []).some((e: string) => BAD_EFFECTS.has(e))) return -1;
  if (["memorabilia", "funny", "masterpiece"].includes(c.set_type)) return -1;
  if ((c.promo_types ?? []).some((p: string) => ["boosterfun", "serialized", "galaxyfoil", "surgefoil", "textured", "embossed", "neonink", "confettifoil", "ripplefoil", "raisedfoil"].includes(p))) return -1;
  const frame = FRAME_RANK[c.frame] ?? 0;
  if (!frame) return -1;
  let s = frame * 10;
  if (c.set === "sld" || c.set_type === "box") s -= 15; // Secret Lair: oft Sonderdesign
  if (c.promo) s -= 5;
  if (c.image_status === "highres_scan") s += 2;
  // neuere Drucke: Wortlaut naeher an Oracle
  const year = +(c.released_at ?? "0").slice(0, 4);
  if (year >= 2021) s += 1;
  return s;
}

const faceImage = (c: any, face: number): string | undefined =>
  face === 0 ? c.image_uris?.png ?? c.card_faces?.[0]?.image_uris?.png : c.card_faces?.[face]?.image_uris?.png;

interface PrintChoice {
  v?: number;
  id: string;
  faces: string[];
  typeLine: string;
  /** Scryfall-Layout ("split" = Raum-/Split-Karte, Text quer gedruckt) */
  layout?: string;
}
const PRINT_VERSION = 2;

/** Beste Druckversion zur Scryfall-ID (gecacht). Gegebene Version bleibt, wenn sie taugt (2015er Rahmen). */
async function choosePrint(id: string): Promise<PrintChoice | null> {
  const file = path.join(ocrDir(), `print-${id}.json`);
  try {
    const c: PrintChoice = JSON.parse(fs.readFileSync(file, "utf8"));
    if (c.v === PRINT_VERSION) return c;
  } catch {
    /* noch nicht gewaehlt */
  }
  let card: any;
  try {
    card = await scryfall(`https://api.scryfall.com/cards/${id}`);
  } catch {
    return null;
  }
  if (!card?.id) return null;
  let best = card;
  const own = printScore(card);
  if (own < 40) {
    try {
      let url: string | null = `https://api.scryfall.com/cards/search?order=released&dir=desc&unique=prints&include_extras=true&q=${encodeURIComponent(`!"${card.name}" lang:en`)}`;
      let bestScore = own;
      for (let page = 0; url && page < 3; page++) {
        const r: any = await scryfall(url);
        for (const p of r.data ?? []) {
          const s = printScore(p);
          if (s > bestScore) {
            bestScore = s;
            best = p;
          }
        }
        url = r.has_more ? r.next_page : null;
      }
    } catch {
      /* gegebene Version behalten */
    }
  }
  const faces = [faceImage(best, 0), faceImage(best, 1)].filter((x): x is string => !!x);
  const out: PrintChoice = { v: PRINT_VERSION, id: best.id, faces, typeLine: best.type_line ?? best.card_faces?.map((f: any) => f.type_line).join(" // ") ?? "", layout: best.layout };
  fs.mkdirSync(ocrDir(), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

// --- Bild --------------------------------------------------------------------

interface Raster {
  width: number;
  height: number;
  data: Uint8Array | Buffer;
}

/** Bild laden; bei Netzfehler, 429 oder 5xx bis zu zwei weitere Versuche (0,6 s / 1,8 s Pause) */
async function fetchBytes(url: string): Promise<{ buf: Buffer; type: string } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 600 * 3 ** (attempt - 1)));
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "image/*" } });
      if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") ?? (url.includes(".png") ? "image/png" : "image/jpeg") };
      if (res.status !== 429 && res.status < 500) return null; // 404 & Co.: nochmal hilft nicht
    } catch {
      /* Netzfehler -> neuer Versuch */
    }
  }
  return null;
}

function decode(buf: Buffer): Raster | null {
  try {
    if (buf[0] === 0x89 && buf[1] === 0x50) return PNG.sync.read(buf);
    return jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
  } catch {
    return null;
  }
}

interface Region {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}
/** normaler Textkasten (mit Typzeile) bzw. fast die ganze Karte (Sagas, Klassen, Faelle) */
const REGION_BOX: Region = { x0: 0.045, x1: 0.955, y0: 0.53, y1: 0.955 };
const REGION_FULL: Region = { x0: 0.04, x1: 0.96, y0: 0.1, y1: 0.955 };
const REGION_SAGA: Region = { x0: 0.04, x1: 0.5, y0: 0.1, y1: 0.86 };
/** gedrehte Raum-/Split-Karte (quer): je Tuer eine Haelfte (sonst liest OCR beide Spalten als eine Zeile) */
const ROOM_A: Region = { x0: 0.03, x1: 0.5, y0: 0.04, y1: 0.96 };
const ROOM_B: Region = { x0: 0.5, x1: 0.97, y0: 0.04, y1: 0.96 };
const SCALE = 2.5;

/** Ausschnitt -> Graustufen, Kontrast gestreckt, hochskaliert (bilinear), dunkel -> invertiert */
function prepare(img: Raster, r: Region): { png: Buffer; dark: boolean; ox: number; oy: number } {
  const ox = Math.round(img.width * r.x0), oy = Math.round(img.height * r.y0);
  const cw = Math.round(img.width * (r.x1 - r.x0)), ch = Math.round(img.height * (r.y1 - r.y0));
  const g = new Float32Array(cw * ch);
  const d = img.data;
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const i = ((oy + y) * img.width + ox + x) * 4;
      const a = d[i + 3] / 255;
      g[y * cw + x] = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) * a + 255 * (1 - a);
    }
  // dunkler Textkasten? (Median der Mitte des Ausschnitts)
  const sample: number[] = [];
  for (let y = Math.floor(ch * 0.25); y < ch * 0.85; y += 3) for (let x = Math.floor(cw * 0.1); x < cw * 0.75; x += 3) sample.push(g[y * cw + x]);
  sample.sort((a, b) => a - b);
  const med = sample[Math.floor(sample.length / 2)] ?? 255;
  const dark = med < 110;
  const lo = sample[Math.floor(sample.length * 0.02)] ?? 0, hi = sample[Math.floor(sample.length * 0.98)] ?? 255;
  const span = Math.max(30, hi - lo);
  const W = Math.round(cw * SCALE), H = Math.round(ch * SCALE);
  const png = new PNG({ width: W, height: H, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
  const out = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(ch - 1.001, Math.max(0, (y + 0.5) / SCALE - 0.5));
    const y0 = Math.floor(sy), fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = Math.min(cw - 1.001, Math.max(0, (x + 0.5) / SCALE - 0.5));
      const x0 = Math.floor(sx), fx = sx - x0;
      const p = y0 * cw + x0;
      const v = (g[p] * (1 - fx) + g[p + 1] * fx) * (1 - fy) + (g[p + cw] * (1 - fx) + g[p + cw + 1] * fx) * fy;
      let n = ((v - lo) / span) * 255;
      if (dark) n = 255 - n;
      out[y * W + x] = Math.max(0, Math.min(255, Math.round(n)));
    }
  }
  png.data = out;
  return { png: PNG.sync.write(png, { colorType: 0, inputColorType: 0, inputHasAlpha: false }), dark, ox, oy };
}

// --- tesseract ---------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
let workerP: Promise<any> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let chain: Promise<unknown> = Promise.resolve();

function getWorker(): Promise<any> {
  if (!workerP) {
    workerP = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { createWorker } = require("tesseract.js");
      const langPath = path.join(path.dirname(require.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");
      const w = await createWorker("eng", 1, { langPath, cacheMethod: "none", gzip: true });
      await w.setParameters({ user_defined_dpi: "300", preserve_interword_spaces: "0" });
      return w;
    })();
    workerP.catch(() => (workerP = null));
  }
  return workerP;
}

/** OCR-Worker beenden (Skripte; der Server laesst ihn nach 20 s Leerlauf selbst los) */
export async function closeOcr(): Promise<void> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const w = workerP;
  workerP = null;
  if (w) await (await w).terminate().catch(() => undefined);
}

async function recognize(png: Buffer, psm: string): Promise<any> {
  const job = chain.then(async () => {
    if (idleTimer) clearTimeout(idleTimer);
    const w = await getWorker();
    try {
      await w.setParameters({ tessedit_pageseg_mode: psm });
      return (await w.recognize(png, {}, { blocks: true, text: false })).data;
    } finally {
      idleTimer = setTimeout(() => void closeOcr(), 20_000);
    }
  });
  chain = job.catch(() => undefined);
  return job;
}

/** Bild um 90 (im Uhrzeigersinn) bzw. 270 Grad drehen (Raum-/Split-Karten: Text steht quer) */
function rotate(img: Raster, rot: number): Raster {
  if (!rot) return img;
  const { width: W, height: H, data: d } = img;
  const out = Buffer.alloc(W * H * 4);
  // gedreht: Breite H, Hoehe W
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const [u, v] = rot === 90 ? [H - 1 - y, x] : [y, W - 1 - x];
      const s = (y * W + x) * 4, t = (v * H + u) * 4;
      out[t] = d[s];
      out[t + 1] = d[s + 1];
      out[t + 2] = d[s + 2];
      out[t + 3] = d[s + 3];
    }
  return { width: H, height: W, data: out };
}

/** Rechteck aus dem gedrehten Bild zurueck in Kartenbruchteile des Originals */
function unrotate(r: Rect, rot: number): Rect {
  if (rot === 90) return { x0: r.y0, x1: r.y1, y0: 1 - r.x1, y1: 1 - r.x0 };
  if (rot === 270) return { x0: 1 - r.y1, x1: 1 - r.y0, y0: r.x0, y1: r.x1 };
  return r;
}

async function ocrPage(img0: Raster, key: string, region: Region, rot = 0): Promise<OcrPage | null> {
  const file = path.join(ocrDir(), `${key}.json`);
  try {
    const c: OcrPage = JSON.parse(fs.readFileSync(file, "utf8"));
    if (c.v === OCR_VERSION) return c;
  } catch {
    /* noch nicht erkannt */
  }
  const img = rotate(img0, rot);
  const { png, dark, ox, oy } = prepare(img, region);
  let data: any;
  try {
    // Textkasten = ein Block (PSM 6 findet auch kurze Zeilen wie "1 life."), sonst automatische Seitenaufteilung
    data = await recognize(png, region === REGION_BOX ? "6" : "3");
  } catch (e) {
    console.warn(`[ocr] ${key}: ${(e as Error).message}`);
    return null;
  }
  const fx = (x: number) => (x / SCALE + ox) / img.width, fy = (y: number) => (y / SCALE + oy) / img.height;
  const words: OcrWord[] = [];
  const lines: OcrLine[] = [];
  for (const b of data.blocks ?? [])
    for (const p of b.paragraphs ?? [])
      for (const ln of p.lines ?? []) {
        const l = lines.length;
        lines.push({ y0: fy(ln.bbox.y0), y1: fy(ln.bbox.y1) });
        for (const w of ln.words ?? []) {
          if (!w.text?.trim()) continue;
          words.push({ t: w.text, l, c: Math.round(w.confidence), x0: fx(w.bbox.x0), x1: fx(w.bbox.x1), y0: fy(w.bbox.y0), y1: fy(w.bbox.y1) });
        }
      }
  const page: OcrPage = { v: OCR_VERSION, dark, words, lines, rot };
  fs.mkdirSync(ocrDir(), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(page));
  return page;
}

// --- Abgleich ----------------------------------------------------------------

const SYM = "\u0001"; // Platzhalter fuer ein Manasymbol in der Faehigkeit
const JUNK = "\u0002"; // OCR-Wort ohne Buchstaben/Ziffern (meist ein Manasymbol)

/** Oracle-Wortlaut an gedruckte Fassungen angleichen (Errata in beide Richtungen tolerant) */
function normText(s: string): string {
  return s
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/−/g, "-")
    .replace(/\{[^}]+\}/g, ` ${SYM} `)
    .replace(/[•—–]/g, " ")
    .replace(/(\w)-\s*\n\s*(\w)/g, "$1$2");
}

function tok(s: string): string {
  const t = s.toLowerCase().replace(/[^a-z0-9+\-/']/g, "").replace(/^['\-/]+|['\-/]+$/g, "");
  return t;
}

function abilityTokens(a: string): string[] {
  return normText(a)
    .split(/\s+/)
    .map((w) => (w === SYM ? SYM : tok(w)))
    .filter(Boolean);
}
function ocrToken(w: string): string {
  const t = tok(w.replace(/[’‘]/g, "'").replace(/−/g, "-"));
  return t && /[a-z0-9]/.test(t) ? t : JUNK;
}

function lev(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** Paar-Wertung Faehigkeits-Wort a gegen OCR-Wort o: >0 Treffer, <0 Fehler */
function pairScore(a: string, o: string): number {
  if (a === SYM) return o === JUNK ? 1.2 : o.length <= 2 ? 0.5 : -0.4;
  if (o === JUNK) return -1;
  if (a === o) return a.length <= 2 ? 1.2 : 2;
  if (a.length <= 2 || o.length <= 2) return -1;
  const sim = 1 - lev(a, o) / Math.max(a.length, o.length);
  return sim >= 0.7 ? 2 * sim - 0.2 : -1;
}

interface Match {
  o0: number;
  o1: number;
  a0: number;
  a1: number;
  /** Anteil der (Buchstaben-)Woerter der Faehigkeit, die gefunden wurden */
  cover: number;
  score: number;
  /** OCR-Indizes, die als Treffer zaehlen */
  hits: Set<number>;
}

/** Smith-Waterman: beste lokale Ausrichtung der Faehigkeit im OCR-Text */
function align(A: string[], O: string[], used: Set<number>): Match | null {
  const n = A.length, m = O.length;
  if (!n || !m) return null;
  const GAP_O = -0.55; // OCR-Wort zusaetzlich (z. B. "the battlefield", Kartenname)
  const gapA = (a: string) => (a === SYM ? -0.15 : -0.8); // Faehigkeits-Wort fehlt
  const H = new Float32Array((n + 1) * (m + 1));
  const T = new Uint8Array((n + 1) * (m + 1)); // 0 Start, 1 diag, 2 hoch (A-Luecke), 3 links (O-Luecke)
  let best = 0, bi = 0, bj = 0;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const k = i * (m + 1) + j;
      const s = used.has(j - 1) ? -2 : pairScore(A[i - 1], O[j - 1]);
      const d = H[k - m - 2] + s, u = H[k - m - 1] + gapA(A[i - 1]), l = H[k - 1] + GAP_O;
      let v = 0, t = 0;
      if (d > v) (v = d), (t = 1);
      if (u > v) (v = u), (t = 2);
      if (l > v) (v = l), (t = 3);
      H[k] = v;
      T[k] = t;
      if (v > best) (best = v), (bi = i), (bj = j);
    }
  if (best <= 0) return null;
  let i = bi, j = bj, hit = 0, a0 = bi - 1, o0 = bj - 1;
  const hits = new Set<number>();
  while (i > 0 && j > 0 && T[i * (m + 1) + j]) {
    const t = T[i * (m + 1) + j];
    if (t === 1) {
      if (pairScore(A[i - 1], O[j - 1]) > 0) {
        hits.add(j - 1);
        if (A[i - 1] !== SYM) hit++;
      }
      a0 = i - 1;
      o0 = j - 1;
      i--;
      j--;
    } else if (t === 2) i--;
    else j--;
  }
  const words = A.filter((a) => a !== SYM).length;
  return { o0, o1: bj - 1, a0, a1: bi - 1, cover: words ? hit / words : 0, score: best, hits };
}

/**
 * OCR-Woerter von o0..o1 -> Rechteck je Zeile. Breite je Zeile nur ueber die Treffer
 * (plus Woerter dazwischen), damit Bild-Rauschen daneben (Sagas: Kunst neben dem Text)
 * nicht mitmarkiert wird. Zeilen ganz ohne Treffer: alle sicher erkannten Woerter.
 */
function rectsFor(page: OcrPage, o0: number, o1: number, keep: Set<number>): Rect[] {
  const byLine = new Map<number, number[]>();
  for (let k = o0; k <= o1; k++) {
    const l = page.words[k].l;
    (byLine.get(l) ?? byLine.set(l, []).get(l)!).push(k);
  }
  const out: Rect[] = [];
  for (const [l, ks] of [...byLine.entries()].sort((a, b) => a[0] - b[0])) {
    // Bereich ist zusammenhaengend: innere Zeilen ganz, erste ab Anfang, letzte bis Ende der Faehigkeit
    // (auch Woerter, die anders gedruckt sind als Oracle, z. B. "this creature" statt "Smaug");
    // Rauschen (unsicher und ohne Buchstaben) faellt weg
    const edge = (w: OcrWord) => w.x1 - w.x0 < 0.03 && (w.x0 < 0.07 || w.x0 > 0.92); // Rahmen-Verzierung links/rechts
    const cand = ks.filter((k) => !edge(page.words[k]) && (keep.has(k) || (page.words[k].c >= 50 && /[a-z0-9]/i.test(page.words[k].t)))).sort((a, b) => page.words[a].x0 - page.words[b].x0);
    if (!cand.length) continue;
    // grosse waagrechte Luecke = anderes Feld (Bild, P/T-Kasten): nur die Gruppe mit den meisten Treffern
    const groups: number[][] = [[cand[0]]];
    for (const k of cand.slice(1)) {
      const g = groups[groups.length - 1];
      if (page.words[k].x0 - page.words[g[g.length - 1]].x1 > 0.07) groups.push([k]);
      else g.push(k);
    }
    const hitsIn = (g: number[]) => g.filter((k) => keep.has(k)).length * 10 + g.length;
    let ws = groups.reduce((a, b) => (hitsIn(b) > hitsIn(a) ? b : a)).map((k) => page.words[k]);
    // viel zu hohe "Woerter" (Loyalitaets-Symbol, Initiale, Zeichen ueber zwei Zeilen) nicht mitzaehlen
    const hs = ws.map((w) => w.y1 - w.y0).sort((a, b) => a - b);
    const medH = hs[Math.floor(hs.length / 2)];
    const normal = ws.filter((w) => w.y1 - w.y0 <= medH * 1.6);
    if (normal.length) ws = normal;
    const ln = page.lines[l];
    const y0 = Math.min(...ws.map((w) => w.y0)), y1 = Math.max(...ws.map((w) => w.y1));
    const top = Math.max(ln.y0, y0 - 0.004), bot = Math.min(ln.y1, y1 + 0.004);
    const hgt = bot - top;
    out.push({ x0: Math.min(...ws.map((w) => w.x0)) - 0.006, x1: Math.max(...ws.map((w) => w.x1)) + 0.006, y0: top - hgt * 0.15, y1: bot + hgt * 0.15 });
  }
  // eng gesetzte Zeilen: Marker nicht ueberlappen lassen (sonst doppelt dunkel), in der Mitte teilen
  for (let i = 1; i < out.length; i++) {
    if (out[i].y0 < out[i - 1].y1) {
      const mid = (out[i].y0 + out[i - 1].y1) / 2;
      out[i - 1].y1 = mid;
      out[i].y0 = mid;
    }
  }
  return out;
}

/** Schreibweisen einer Faehigkeit, wie sie auf aelteren/neueren Drucken stehen koennen */
function variants(a: string, name?: string): string[] {
  const out = [a];
  const add = (s: string) => {
    if (!out.includes(s)) out.push(s);
  };
  const errata = (s: string) =>
    s
      .replace(/\bmana value\b/gi, "converted mana cost")
      .replace(/\bmills? (\w+) cards\b/gi, "puts the top $1 cards of their library into their graveyard")
      .replace(/\bmills? a card\b/gi, "puts the top card of their library into their graveyard")
      .replace(/\benters\b(?! the battlefield)/g, "enters the battlefield");
  add(errata(a));
  // ganz alter Wortlaut (vor 2009): exile = "remove ... from the game", battlefield = "play",
  // enters = "comes into play", Spells "cast" = "play", sterben = "is put into a graveyard from play"
  const old = (s: string) =>
    errata(s)
      .replace(/\bexiled?\b/gi, (w) => (/d$/i.test(w) ? "removed from the game" : "remove from the game"))
      .replace(/\benters the battlefield\b/gi, "comes into play")
      .replace(/\b(?:on|onto) the battlefield\b/gi, "into play")
      .replace(/\bthe battlefield\b/gi, "play")
      .replace(/\bcast(s|ing)?\b/gi, (_w, x) => `play${x ?? ""}`)
      .replace(/\bdies\b/gi, "is put into a graveyard from play");
  add(old(a));
  if (name) {
    const names = [...new Set([name, name.split(" // ")[0], name.split(",")[0]])].filter((n) => n.length >= 3);
    const thisRe = /\bthis (creature|artifact|enchantment|permanent|land|card|spell|Aura|Equipment|Vehicle|planeswalker|Saga)\b/g;
    for (const n of names) {
      add(a.replace(thisRe, n));
      add(errata(a).replace(thisRe, n));
      add(old(a).replace(thisRe, n));
    }
  }
  return out;
}

/** Mindestanteil gefundener Woerter, damit markiert wird */
const MIN_COVER = 0.6;

function locateIn(page: OcrPage, abilities: string[], name?: string): { marks: Rect[][]; scores: number[] } {
  const O = page.words.map((w) => ocrToken(w.t));
  const used = new Set<number>();
  const marks: Rect[][] = [];
  const scores: number[] = [];
  for (const a of abilities) {
    // beste Schreibweise (gedruckt kann aelter oder neuer sein als Oracle)
    let A = abilityTokens(a);
    let m: Match | null = null;
    for (const v of variants(a, name)) {
      const At = abilityTokens(v);
      const mt = align(At, O, used);
      if (mt && (!m || mt.cover > m.cover + 1e-6 || (Math.abs(mt.cover - m.cover) < 1e-6 && mt.score > m.score))) {
        m = mt;
        A = At;
      }
    }
    const words = A.filter((x) => x !== SYM).length;
    // Die lokale Ausrichtung kann vor dem letzten Satz aufhoeren (falsch gelesene Woerter
    // drücken die Wertung). Rest der Faehigkeit vorwaerts/rueckwaerts weitersuchen, auch ueber
    // Zeilen: je Faehigkeits-Wort hoechstens 3 OCR-Woerter ueberspringen, nach 3 Fehlschlaegen Schluss.
    if (m) {
      const extend = (dir: 1 | -1) => {
        let ai = dir > 0 ? m!.a1 + 1 : m!.a0 - 1, oj = dir > 0 ? m!.o1 + 1 : m!.o0 - 1, miss = 0;
        while (ai >= 0 && ai < A.length && oj >= 0 && oj < O.length && miss < 3) {
          if (A[ai] === SYM) {
            ai += dir;
            continue;
          }
          let found = -1;
          for (let s = 0; s <= 3; s++) {
            const j = oj + dir * s;
            if (j < 0 || j >= O.length || used.has(j)) break;
            if (pairScore(A[ai], O[j]) > 0 && (A[ai].length >= 3 || s === 0)) {
              found = j;
              break;
            }
          }
          if (found >= 0) {
            m!.hits.add(found);
            if (dir > 0) (m!.o1 = found), (m!.a1 = ai);
            else (m!.o0 = found), (m!.a0 = ai);
            oj = found + dir;
            miss = 0;
          } else miss++;
          ai += dir;
        }
      };
      extend(1);
      extend(-1);
      const hitWords = [...m.hits].filter((j) => O[j] !== JUNK).length;
      m.cover = Math.max(m.cover, words ? Math.min(1, hitWords / words) : 0);
    }
    // sehr kurze Faehigkeiten ("{T}: Add {C}{C}.") brauchen alle Woerter
    const need = words <= 3 ? 0.99 : MIN_COVER;
    if (!m || m.cover < need) {
      marks.push([]);
      scores.push(m?.cover ?? 0);
      continue;
    }
    // Anfang/Ende der Faehigkeit nicht erkannt (z. B. Kartenname, Symbol am Zeilenanfang):
    // innerhalb derselben Zeile um so viele Woerter erweitern
    let o0 = m.o0, o1 = m.o1;
    for (let k = 0; k < m.a0 && o0 > 0 && page.words[o0 - 1].l === page.words[o0].l && !used.has(o0 - 1); k++) o0--;
    for (let k = 0; k < A.length - 1 - m.a1 && o1 < O.length - 1 && page.words[o1 + 1].l === page.words[o1].l && !used.has(o1 + 1); k++) o1++;
    const keep = new Set(m.hits);
    for (let k = o0; k < m.o0; k++) keep.add(k);
    for (let k = m.o1 + 1; k <= o1; k++) keep.add(k);
    // Woerter zwischen zwei Treffern derselben Zeile zaehlen mit (falsch gelesene, eingeschobene)
    const sameLine = (k: number, dir: number) => {
      for (let b = k + dir; b >= o0 && b <= o1 && page.words[b].l === page.words[k].l; b += dir) if (keep.has(b)) return true;
      return false;
    };
    const between: number[] = [];
    for (let k = o0 + 1; k < o1; k++) if (!keep.has(k) && sameLine(k, -1) && sameLine(k, 1)) between.push(k);
    between.forEach((k) => keep.add(k));
    for (let k = o0; k <= o1; k++) used.add(k);
    marks.push(rectsFor(page, o0, o1, keep));
    scores.push(m.cover);
  }
  return { marks, scores };
}

function textBox(page: OcrPage | null): { y0: number; y1: number } {
  const ls = (page?.lines ?? []).filter((l) => l.y0 > 0.58);
  if (ls.length < 2) return { y0: 0.615, y1: 0.915 };
  return { y0: Math.min(...ls.map((l) => l.y0)) - 0.01, y1: Math.max(...ls.map((l) => l.y1)) + 0.01 };
}

/**
 * Bild laden (beste Druckversion) und die Faehigkeiten darin finden.
 * label: fuer Log-Ausgaben (Kartenname).
 */
export async function locateAbilities(
  k: { scryfallId?: string; image?: string | null; label?: string; name?: string },
  abilities: string[],
  opts: { debug?: boolean } = {}
): Promise<AbilityLocation> {
  const label = k.label ?? k.name ?? k.scryfallId ?? "?";
  const empty = (src: string): AbilityLocation => ({ src, marks: abilities.map(() => []), scores: abilities.map(() => 0), box: { y0: 0.615, y1: 0.915 } });
  const choice = k.scryfallId ? await choosePrint(k.scryfallId) : null;
  const own = [k.image?.replace(/\/(normal|large)\//, "/png/").replace(/\.jpg(\?|$)/, ".png$1"), k.image].filter((x): x is string => !!x);
  // Sagas: Text links, Bild rechts; Klassen/Faelle: eigenes Layout -> fast ganze Karte;
  // Raum-/Split-Karten: beide Tueren quer gedruckt -> Bild drehen (Richtung probieren), ganze Karte
  const split = choice?.layout === "split" || /\bRoom\b/.test(choice?.typeLine ?? "");
  const regionsFor = (tl: string): [string, Region, number][] =>
    split
      ? [90, 270].flatMap((r): [string, Region, number][] => [[`rot${r}a`, ROOM_A, r], [`rot${r}b`, ROOM_B, r]])
      : /\bSaga\b/.test(tl)
        ? [["saga", REGION_SAGA, 0], ["full", REGION_FULL, 0]]
        : /\b(Class|Case)\b/.test(tl)
          ? [["full", REGION_FULL, 0]]
          : [["box", REGION_BOX, 0], ["full", REGION_FULL, 0]];
  const nFound = (x: AbilityLocation) => x.marks.filter((m) => m.length).length;
  let first: AbilityLocation | null = null;
  /** urls: je Seite ein Bild (fromChoice) bzw. Ausweich-Adressen desselben Bildes */
  const attempt = async (urls: string[], fromChoice: boolean): Promise<AbilityLocation | null> => {
    for (let face = 0; face < urls.length; face++) {
      const got = await fetchBytes(urls[face]);
      if (!got) continue;
      const src = `data:${got.type};base64,${got.buf.toString("base64")}`;
      if (!first) first = empty(src);
      if (!abilities.length) return first;
      const img = decode(got.buf);
      if (!img) continue;
      const tl = fromChoice ? ((choice?.typeLine ?? "").split(" // ")[face] ?? choice?.typeLine ?? "") : (choice?.typeLine ?? "");
      const id = fromChoice && choice ? choice.id : urls[face].replace(/\W+/g, "").slice(-40);
      const f = fromChoice ? face : 0;
      for (const [rname, region, rot] of regionsFor(tl)) {
        const page = await ocrPage(img, `${id}-${f}-${rname}`, region, rot);
        if (!page) continue;
        const found = locateIn(page, abilities, k.name);
        const marks = found.marks.map((ms) => ms.map((r) => unrotate(r, page.rot ?? 0)));
        const res: AbilityLocation = {
          src,
          marks,
          scores: found.scores,
          box: page.rot ? { y0: 0.1, y1: 0.95 } : textBox(page),
          printId: fromChoice ? choice?.id : undefined,
          face: f,
          dark: page.dark,
          ...(opts.debug ? { words: page.words } : {}),
        };
        if (marks.every((m) => m.length)) return res;
        // teilweise gefunden: merken, aber andere Seite / anderen Ausschnitt noch probieren
        if (!nFound(first) || nFound(res) > nFound(first)) first = res;
      }
      if (!fromChoice) break; // Ausweich-Adressen: erstes ladbares Bild reicht
    }
    return null;
  };
  const done = (choice?.faces.length && (await attempt(choice.faces, true))) || null;
  if (done) return done;
  // gewaehlter Druck nicht ladbar (oder keine ID): Bild der Karte selbst
  if (!first && own.length) {
    const alt = await attempt(own, false);
    if (alt) return alt;
  }
  const res: AbilityLocation = first ?? empty("");
  const missing = abilities.filter((_, i) => !res.marks[i]?.length);
  if (missing.length && abilities.length) console.warn(`[ocr] ${label}: Faehigkeit nicht sicher im Bild gefunden, keine Markierung: ${missing.map((a) => `"${a.slice(0, 50)}"`).join(", ")}`);
  return res;
}
