import { escapeHtml } from "./components";
import { locateAbilities, Rect } from "./cardOcr";
import { activatedEffect, asWhichClause, lcFirst, startsWithVerb } from "../skills/narration";
import { spokenAbility, spokenCost, trimClause } from "./comboReel";

/**
 * Gemeinsame Bausteine der "detail"-Reels (Combo- und Deck-Reels):
 *  - Kartenbild in hoher Aufloesung + Absatzlaengen fuer die Zeilensuche (cardInfo)
 *  - Faehigkeit neu gesetzt mit COST-Zeile und Mana-Symbolen (abilityHtml)
 *  - Kurzfassung einer Faehigkeit zum Vorlesen (abilityGist)
 *  - CSS + Browser-JS: Kamerafahrt in den Textkasten, Textmarker Zeile fuer Zeile,
 *    Schrift-Einpassung, Einflug-/Einschlag-Animationen, Hintergrund je Szene
 *
 * Die Seite muss vor DETAIL_JS definieren (und STYLE_JS einbinden):
 *   CARDS ([{paraLens, flavorLens, spans, focus}]), SRC (data:-URLs je Karte),
 *   BG_OF (Hintergrund-Index je Szene), ZOOM_AT, ZOOM_DUR, HL_AT, HL_DUR.
 * Kartenszenen sind `section.k-piece[data-card=i]` mit `.lens > .cwrap > img + .spot`.
 * Eigene Zeiten je Szene ueber data-za / data-zd / data-ha / data-hd.
 */

// Zeitpunkte innerhalb einer Kartenszene (Standard; Bild und Ton nutzen dieselben Werte)
export const ZOOM_AT = 1.0; // Kamera faehrt in den Textkasten
export const ZOOM_DUR = 0.8;
export const HL_AT = 1.85; // Textmarker beginnt
export const HL_DUR = 0.7;
export const PANEL_AT = 1.75; // neu gesetzter Text erscheint

/** Zusatzinfos je Karte fuer die Markierung im Kartenbild */
export interface CardInfo {
  src: string; // data:-URL des Kartenbilds (Druckversion/Seite, auf die sich marks beziehen)
  /** je gezeigter Faehigkeit: Rechtecke je Textzeile in Kartenbruchteilen (per OCR, siehe cardOcr.ts); leer = nicht sicher gefunden */
  marks: Rect[][];
  /** Textbereich der Karte (Kamera-Ziel, wenn nichts markiert wird) */
  box: { y0: number; y1: number };
  /** dunkler Textkasten: Marker hellt auf statt zu multiplizieren */
  dark?: boolean;
  /** feste Kamera-Ziel-Box in Kartenbruchteilen (statt Textzeilen), z. B. die Manakosten */
  focus?: { x0: number; x1: number; y0: number; y1: number };
}

export const strip = (t: string) => t.replace(/\([^)]*\)/g, "").replace(/[ \t]+/g, " ").trim();
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** erster Satz; Bedingungssaetze ("If ..., ...") ganz, andere sehr lange am Satzzeichen kuerzen */
export const firstSentence = (s: string) => {
  const t = s.trim().split(/(?<=[.!?])\s+/)[0].replace(/[.!?]$/, "");
  if (/^(if|when|whenever|as long as)\b/i.test(t) && t.length <= 160) return t;
  return t.length > 115 ? trimClause(t, 110) : t;
};

/** Kurzfassung einer Faehigkeit zum Vorlesen (der volle Text steht im Bild) */
export function abilityGist(a: string, k: { name: string; shortName: string }): string {
  // Kartenname im eigenen Text -> "it" ("When Isochron Scepter enters" -> "When it enters")
  const sp = spokenAbility(a).split(k.name).join("it").split(k.shortName).join("it").replace(/\bthis (artifact|creature|enchantment|permanent|card)\b/gi, "it");
  const act = activatedEffect(sp);
  if (act) {
    const cost = sp.slice(0, sp.length - act.length).replace(/:\s*$/, "").trim();
    const costSaid = spokenCost(cost);
    const eff = firstSentence(act.replace(/["”]/g, ""));
    if (costSaid && startsWithVerb(eff)) return `${cap(costSaid)} to ${lcFirst(eff)}`;
    return `${costSaid ? `${cap(costSaid)}, and` : "Activate it, and"} ${lcFirst(eff)}`;
  }
  const first = firstSentence(sp);
  const which = asWhichClause(first);
  return which ? `It ${which.replace(/^which /, "")}` : cap(first);
}

/** Text mit Mana-Symbolen ({T}, {2}, {W/U} ...) als mana-font-Icons */
export function manaHtml(s: string): string {
  return escapeHtml(s).replace(/\{([^}]+)\}/g, (_m, sym: string) => {
    const k = sym.toUpperCase();
    const cls = k === "T" ? "tap" : k === "Q" ? "untap" : k === "∞" ? "infinity" : k.toLowerCase().replace(/\//g, "");
    return `<i class="ms ms-cost ms-shadow ms-${cls}"></i>`;
  });
}

/** Faehigkeit neu gesetzt: aktivierte mit Kosten-Zeile, ausgeloeste mit fettem Ausloeser */
export function abilityHtml(a: string): string {
  const t = a.trim().replace(/\s*•\s*/g, "\n• ").replace(/^\n/, "");
  const lines = (s: string) => manaHtml(s).replace(/\n/g, "<br>");
  const act = activatedEffect(t.replace(/\n/g, " "));
  if (act && !/^[^:]*\b(when|whenever)\b/i.test(t.split(":")[0])) {
    const flat = t.replace(/\n/g, " ");
    const cost = flat.slice(0, flat.length - act.length).replace(/:\s*$/, "");
    const parts = cost.split(/,\s*/).map((p) => `<span class="cv">${manaHtml(p)}</span>`);
    return `<div class="ab"><div class="cost"><span class="lbl">COST</span>${parts.join('<span class="pl">+</span>')}</div><div class="eff">${lines(act.replace(/\s*•\s*/g, "\n• "))}</div></div>`;
  }
  const m = t.match(/^((?:[A-Z][a-z]+(?: [a-z]+)* — )?(?:When|Whenever|At the beginning of|As long as|If)\b[^,]*,)([\s\S]*)$/);
  if (m) return `<div class="ab"><div class="eff"><b class="trig">${lines(m[1])}</b>${lines(m[2])}</div></div>`;
  return `<div class="ab"><div class="eff">${lines(t)}</div></div>`;
}

export function cardImg(i: number, cls: string): string {
  return `<img class="card ${cls}" data-card="${i}" alt="">`;
}

// --- Kartendaten laden -------------------------------------------------------

/**
 * Bild in hoher Aufloesung (PNG, 745x1040, sonst wird der Kartentext beim Zoomen
 * matschig) als data:-URL, dazu die Stellen im Bild, an denen die Faehigkeiten stehen
 * (OCR, siehe cardOcr.ts; ggf. andere Druckversion mit hellem Textkasten bzw. die
 * Rueckseite, wenn die Faehigkeit dort steht). abilities = die Faehigkeiten, die markiert
 * werden sollen (Text wie in der Oracle-Fassung). Mit focus wird nicht gesucht.
 */
export async function cardInfo(
  k: { image?: string | null; oracle: string; scryfallId?: string; name?: string },
  abilities: string[],
  focus?: CardInfo["focus"]
): Promise<CardInfo> {
  const id = k.scryfallId ?? k.image?.match(/\/(?:front|back)\/[0-9a-f]\/[0-9a-f]\/([0-9a-f-]{36})/)?.[1];
  const loc = await locateAbilities({ scryfallId: id, image: k.image, name: k.name }, focus ? [] : abilities);
  return { src: loc.src, marks: focus ? [] : loc.marks, box: loc.box, dark: loc.dark, focus };
}

/** Kartendaten fuer die Seite (ohne Bilder, die kommen getrennt als SRC) */
export const cardsJson = (infos: CardInfo[]) => JSON.stringify(infos.map((x) => ({ marks: x.marks, box: x.box, dark: !!x.dark, focus: x.focus ?? null })));
export const srcJson = (infos: CardInfo[]) => JSON.stringify(infos.map((x) => x.src));

// --- Seite: CSS + JS ---------------------------------------------------------

/** Hintergruende (je Szene einer) */
export const bgHtml = (bgs: string[]) => bgs.map((u, i) => `<div class="bg" data-bg="${i}" style="background-image:url('${escapeHtml(u)}')"></div>`).join("");

/** Fortschrittsbalken mit Szenen-Marken */
export const progHtml = (starts: number[], total: number) =>
  `<div id="prog"><i></i>${starts.slice(1).map((s) => `<b style="left:${((s / total) * 100).toFixed(2)}%"></b>`).join("")}</div>`;

/** Gemeinsames CSS (nach styleCss einbinden) */
export function detailCss(accent: string, hi: string): string {
  return `
  .bg { position: absolute; inset: -120px; background-position: center; background-size: cover; filter: blur(46px) saturate(1.3) brightness(.45); opacity: 0; }
  #shade { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(10,10,12,.55), rgba(10,10,12,.2) 40%, rgba(10,10,12,.8)); }
  #cap { top: 1475px; font-size: 70px; }
  #prog { position: absolute; left: 81px; right: 81px; top: 104px; height: 8px; border-radius: 4px; background: rgba(255,255,255,.22); overflow: hidden; }
  #prog i { position: absolute; left: 0; top: 0; bottom: 0; width: 0; background: ${hi}; }
  #prog b { position: absolute; top: 0; bottom: 0; width: 3px; background: rgba(0,0,0,.6); }
  .anim, .slam { will-change: transform, opacity; }
  .chip { position: absolute; top: 120px; left: 0; right: 0; margin: 0 auto; width: fit-content; white-space: nowrap; font-size: 40px; font-weight: 900; letter-spacing: 3px;
          padding: 12px 30px; border-radius: 16px; background: rgba(0,0,0,.6); border: 4px solid ${accent}; color: #fff; }
  .card { display: block; width: 100%; border-radius: 4.6% / 3.4%; box-shadow: 0 40px 100px rgba(0,0,0,.6); }
  .acc { color: ${hi}; }
  /* Hook */
  .payoff { position: absolute; left: 50px; right: 50px; top: 215px; height: 430px; display: flex; align-items: center; justify-content: center; text-align: center;
            font-weight: 900; line-height: .98; letter-spacing: -1px; text-shadow: 0 10px 50px rgba(0,0,0,.8); -webkit-text-stroke: 3px rgba(0,0,0,.35); }
  .hfan { position: absolute; left: 0; right: 0; top: 700px; height: 700px; }
  .hc { position: absolute; left: 50%; top: 0; }
  /* Karte */
  .cname { position: absolute; left: 70px; right: 70px; top: 205px; height: 76px; text-align: center; font-weight: 900; white-space: nowrap; overflow: hidden; text-shadow: 0 6px 30px rgba(0,0,0,.8); }
  .lens { position: absolute; left: 90px; width: 900px; top: 300px; height: 1000px; overflow: hidden; border-radius: 30px; }
  .lens::after { content: ""; position: absolute; inset: 0; border-radius: 30px; border: 5px solid ${hi}; box-shadow: inset 0 0 40px rgba(0,0,0,.35); opacity: var(--frame, 0); }
  .cwrap { position: absolute; left: 0; top: 0; width: 680px; transform-origin: 0 0; }
  .cwrap .card { box-shadow: none; }
  .spot { position: absolute; display: none; border-radius: 6px; box-shadow: 0 0 0 4000px rgba(0,0,0,.5); opacity: 0; }
  .hl { position: absolute; border-radius: 3px; background: rgba(255,214,30,.62); mix-blend-mode: multiply; }
  .ul { position: absolute; height: 3px; border-radius: 2px; background: ${hi}; box-shadow: 0 0 10px ${hi}, 0 0 22px ${hi}; }
  .panel { position: absolute; left: 70px; right: 70px; top: 880px; height: 560px; display: flex; flex-direction: column; justify-content: flex-start; gap: 22px; overflow: hidden; }
  .ab { background: rgba(8,8,14,.72); border: 3px solid rgba(255,255,255,.12); border-left: 10px solid ${hi}; border-radius: 22px; padding: 22px 30px; line-height: 1.2; font-weight: 700; }
  .cost { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; margin-bottom: 12px; font-weight: 900; color: ${hi}; }
  .cost .pl { color: rgba(255,255,255,.6); }
  .cost .lbl { font-size: .55em; letter-spacing: 3px; color: #111; background: ${hi}; padding: 4px 12px; border-radius: 8px; }
  .trig { color: ${hi}; }
  .ms-cost { font-size: .82em; margin: 0 .05em; vertical-align: -0.06em; }`;
}

/** Gemeinsames Browser-JS (nach STYLE_JS einbinden) */
export const DETAIL_JS = `
  document.querySelectorAll("img[data-card]").forEach((img) => { img.src = SRC[+img.dataset.card]; });
  const easeInOut = (t) => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const bgEls = [...document.querySelectorAll(".bg")];
  const progEl = document.querySelector("#prog i");
  const CW = 680;
  const GEO = [];

  /** Hintergrund der aktuellen Szene + Fortschrittsbalken */
  function bgFrame(t) {
    const cur = Math.max(0, BEATS.findIndex((b) => t >= b.start && t < b.start + b.dur));
    const bi = t >= TOTAL ? BEATS.length - 1 : cur;
    bgEls.forEach((el, k) => { el.style.opacity = k === BG_OF[bi] ? "1" : "0"; el.style.transform = "scale(" + (1.15 - .1 * t / TOTAL) + ")"; });
    progEl.style.width = (100 * Math.min(1, t / TOTAL)).toFixed(2) + "%";
  }

  /**
   * Markierungen der Karte (vorab per OCR in Node berechnet, siehe cardOcr.ts).
   * Ergebnis in Kartenbruchteilen (0..1): { ok, box, marks: [[{x0,x1,y0,y1}]], focus }
   * Nicht gefunden -> keine Markierung (lieber keine als eine falsche), Kamera nur leicht auf den Textkasten.
   */
  function analyze(img, info) {
    const w = img.naturalWidth, h = img.naturalHeight;
    const out = { ar: w && h ? h / w : 1040 / 745, ok: false, box: info.box || { y0: .615, y1: .915 }, marks: [] };
    if (info.focus) { out.marks = [[info.focus]]; out.ok = true; out.focus = info.focus; return out; }
    out.marks = (info.marks || []).map((m) => m || []);
    out.ok = out.marks.some((m) => m.length);
    return out;
  }

  function layoutCard(i) {
    const img = document.querySelector('img[data-card="' + i + '"]');
    if (!img) return;
    const geo = analyze(img, CARDS[i]);
    const CH = CW * geo.ar;
    const all = geo.marks.flat();
    // Ziel der Kamerafahrt: markierte Zeilen (oder ganzer Textkasten), Breite des Textkastens fuellt die Linse
    const y0 = all.length ? Math.min(...all.map((m) => m.y0)) : geo.box.y0;
    const y1 = all.length ? Math.max(...all.map((m) => m.y1)) : geo.box.y1;
    const fw = geo.focus ? geo.focus.x1 - geo.focus.x0 : .9;
    const fitW = 850 / (fw * CW), fitH = 470 / ((y1 - y0) * CH);
    geo.zoom = Math.max(1.05, Math.min(fitW, fitH));
    // nichts sicher gefunden: weniger weit hinein (ganzer Textkasten), erklaert wird ueber den neu gesetzten Text
    if (!all.length) geo.zoom = Math.min(geo.zoom, 1.3);
    geo.cx = geo.focus ? (geo.focus.x0 + geo.focus.x1) / 2 : .5;
    geo.cy = (y0 + y1) / 2;
    geo.span = { y0, y1 };
    GEO[i] = geo;
    // Marker in jede Kartenszene dieser Karte
    document.querySelectorAll('section.k-piece[data-card="' + i + '"] .cwrap').forEach((wrap) => {
      const spot = wrap.querySelector(".spot");
      if (all.length) {
        const sx0 = geo.focus ? geo.focus.x0 : .06, sx1 = geo.focus ? geo.focus.x1 : .94;
        Object.assign(spot.style, { display: "block", left: sx0 * CW + "px", width: (sx1 - sx0) * CW + "px", top: (y0 * CH - 3) + "px", height: ((y1 - y0) * CH + 6) + "px" });
      }
      all.forEach((m, k) => {
        const el = document.createElement("div");
        el.className = "hl"; el.dataset.k = k;
        if (CARDS[i].dark) Object.assign(el.style, { mixBlendMode: "screen", background: "rgba(255,214,30,.42)" });
        Object.assign(el.style, { left: m.x0 * CW + "px", width: (m.x1 - m.x0) * CW + "px", top: m.y0 * CH + "px", height: (m.y1 - m.y0) * CH + "px" });
        wrap.appendChild(el);
        const ul = document.createElement("div");
        ul.className = "ul"; ul.dataset.k = k;
        Object.assign(ul.style, { left: m.x0 * CW + "px", width: (m.x1 - m.x0) * CW + "px", top: (m.y1 * CH) + "px" });
        wrap.appendChild(ul);
      });
      wrap.dataset.n = all.length;
    });
  }

  /** Schrift verkleinern, bis der Text in sein Feld passt */
  function fitText() {
    document.querySelectorAll(".fit, .fit1").forEach((el) => {
      let fs = +el.dataset.max; const min = +el.dataset.min || 24;
      el.style.fontSize = fs + "px";
      const over = () => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
      while (fs > min && over()) { fs -= 2; el.style.fontSize = fs + "px"; }
    });
  }

  function animEls(sec, lt) {
    sec.querySelectorAll(".anim").forEach((el) => {
      const d = +(el.dataset.d || 0), p = clamp((lt - d) / 0.5);
      const e = easeOutBack(p), o = easeOut(clamp((lt - d) / 0.3));
      const x = (+el.dataset.x || 0) * (1 - e), y = (+el.dataset.y || 0) * (1 - e);
      const s0 = el.dataset.s ? +el.dataset.s : 1, sc = s0 + (1 - s0) * e;
      const fx = el.style.getPropertyValue("--x") || "0px";
      el.style.opacity = String(o);
      el.style.transform = "translate(calc(" + fx + " + " + x + "px)," + y + "px) scale(" + sc + ")";
    });
    // Einschlag: gross und unscharf -> hart auf Endgroesse
    sec.querySelectorAll(".slam").forEach((el) => {
      const d = +(el.dataset.d || 0), p = clamp((lt - d) / 0.22);
      const e = easeIn(p), hard = el.classList.contains("hard");
      const sc = (hard ? 2.1 : 1.6) - (hard ? 1.1 : .6) * e;
      const fx = el.style.getPropertyValue("--x") || "0px", fr = parseFloat(el.style.getPropertyValue("--r")) || 0;
      el.style.opacity = String(clamp(p * 3));
      el.style.filter = p < 1 ? "blur(" + ((1 - p) * 8).toFixed(1) + "px)" : "none";
      el.style.transform = "translate(" + fx + ", " + (hard ? (1 - e) * -120 : 0) + "px) rotate(" + fr * e + "deg) scale(" + sc + ")";
    });
  }

  function pieceFrame(sec, lt, dur) {
    const i = +sec.dataset.card, geo = GEO[i];
    if (!geo) return;
    const zAt = +(sec.dataset.za || ZOOM_AT), zDur = +(sec.dataset.zd || ZOOM_DUR), hAt = +(sec.dataset.ha || HL_AT), hDur = +(sec.dataset.hd || HL_DUR);
    const lens = sec.querySelector(".lens"), wrap = sec.querySelector(".cwrap");
    const CH = CW * geo.ar;
    const z = easeInOut(clamp((lt - zAt) / zDur));
    const hA = 1000, hB = 520;
    const lh = hA + (hB - hA) * z;
    // A: ganze Karte schlaegt ein, langsamer Push-in. B: Kamera auf die markierten Zeilen, Ken-Burns-Drift.
    const slam = easeOut(clamp(lt / 0.25));
    const sA = (1.25 - .25 * slam) * (1 + .04 * clamp(lt / zAt)) * Math.min(1, (hA - 20) / CH);
    const after = clamp((lt - zAt - zDur) / Math.max(1, dur - zAt - zDur));
    const sB = geo.zoom * (1 + .05 * after);
    const s = sA * Math.pow(sB / sA, z);
    // Ziel nie so weit an den Rand, dass die Linse ueber die Karte hinaus zeigt (z. B. Manakosten oben)
    const hy = hB / 2 / (CH * sB), hx = 450 / (CW * sB);
    const cyB = hy < .5 ? Math.max(hy, Math.min(1 - hy, geo.cy)) : .5, cxB = hx < .5 ? Math.max(hx, Math.min(1 - hx, geo.cx ?? .5)) : .5;
    const fx = .5 + (cxB - .5) * z, fy = .5 + (cyB - .5) * z + (after - .5) * .012 * z;
    const ax = 450 + (after - .5) * 16 * z, ay = lh / 2;
    lens.style.height = lh + "px";
    lens.style.opacity = String(clamp(lt / 0.12));
    lens.style.setProperty("--frame", String(z));
    lens.style.top = "300px";
    wrap.style.transform = "translate(" + (ax - fx * CW * s) + "px," + (ay - fy * CH * s) + "px) scale(" + s + ")";
    // Textmarker: Zeile fuer Zeile von links nach rechts
    const n = +wrap.dataset.n || 0;
    const p = clamp((lt - hAt) / hDur) * n;
    wrap.querySelectorAll(".hl, .ul").forEach((el) => {
      const q = clamp(p - +el.dataset.k);
      el.style.clipPath = "inset(-20% " + ((1 - easeOut(q)) * 100).toFixed(1) + "% -20% 0)";
    });
    const spot = wrap.querySelector(".spot");
    spot.style.opacity = String(clamp((lt - hAt + .2) / .5));
  }

  /** Bilder laden, Schrift einpassen, Textzeilen je Karte suchen */
  async function detailReady() {
    await Promise.all([...document.images].map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r; })));
    await document.fonts.ready;
    fitText();
    CARDS.forEach((_, i) => layoutCard(i));
    window.GEO = GEO;
  }`;
