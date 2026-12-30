/**
 * QA-Lauf fuer das 3D-Tisch-Reel: baut fuer Combos (seed.json) und Decks (Archidekt) Dialog,
 * Stimmen und Seite, rendert Stichproben-Bilder und prueft dabei automatisch:
 *   - Laenge (> 45 s), Stimme laenger als Zeile (Ton/Bild versetzt)
 *   - HTML-Ebenen, die sich ueberlappen (Untertitel / Ueberschrift / How-to-stop / + WIN CON)
 *   - abgeschnittener Text (.fit/.fit1 trotz Mindestgroesse zu breit), Ebenen ausserhalb des Bilds
 *   - Karten ausserhalb des Bilds (aufgeklappte Karte, markierter Text, Karten auf dem Tisch in der Totale)
 *   - markierter Text unter einer HTML-Ebene, fehlende Kartenbilder, Karten ohne Textmarker
 * Optional (--full) das ganze Video (wie im Server, ohne 2D-Rueckfall) + Laengenvergleich Ton/Bild.
 *
 *   npx ts-node --transpile-only scripts/test-table3d.ts [--full] [--every 1] [--out DIR] combo:742-1295 deck:24596927 ...
 *
 * Bilder und report.json landen in OUT/<fall>/ (Standard: out/qa-table3d).
 */
import * as fs from "fs";
import * as path from "path";
import { spawnSync } from "child_process";
import ffmpegPath from "ffmpeg-static";
import seed from "../src/combos/seed.json";
import { Combo, fetchCombo, loadComboCards, toCombo } from "../src/combos/spellbook";
import { loadComboWin } from "../src/combos/finisher";
import { fetchArchidektDeck } from "../src/parser/archidekt";
import { enrichDeck } from "../src/scryfall/enrich";
import { comboDialogue, deckDialogue, TableScript } from "../src/render/table/dialogue";
import { captureTable3d, openTable3dPage, prepareTable3d, renderTable3dVideo } from "../src/render/table3dReel";
import { POP3 } from "../src/render/table3d/timing";

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(n);
const opt = (n: string, d: string) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : d;
};
const FULL = flag("--full");
const EVERY = parseFloat(opt("--every", "1"));
const OUT = path.resolve(opt("--out", path.join("out", "qa-table3d")));
const cases = argv.filter((a, i) => /^(combo|sb|deck):/.test(a) && !["--every", "--out"].includes(argv[i - 1]));

interface Issue {
  t?: number;
  kind: string;
  msg: string;
  frame?: string;
}

/** combo:ID aus seed.json, sb:ID direkt von Commander Spellbook (fuer Combos, die nicht im Vorrat sind, z. B. 4-5 Karten) */
async function comboCase(id: string, live = false): Promise<{ s: TableScript; label: string }> {
  let c: Combo;
  if (live) c = await fetchCombo(id);
  else {
    const v = (seed as any[]).find((x) => x.id === id);
    if (!v) throw new Error(`Combo ${id} nicht in seed.json`);
    c = toCombo(v, await loadComboCards(v.uses.map((u: any) => u.card.name)));
  }
  const win = await loadComboWin(c).catch(() => undefined);
  return { s: comboDialogue(c, win), label: `${c.cards.map((k) => k.name).join(" + ")} [${win?.info.kind ?? "?"}]` };
}

async function deckCase(id: string): Promise<{ s: TableScript; label: string }> {
  const { deck } = await enrichDeck(await fetchArchidektDeck(id));
  return { s: deckDialogue(deck), label: deck.commanders.map((c) => c.name).join(" + ") };
}

/** Pruefungen im Browser nach renderAt(t); gibt Funde als {kind,msg} zurueck */
const PAGE_CHECK = `(() => {
  const D = window.__debug, S = window.SPEC, t = window.__t, out = [];
  const effOp = (el) => { let o = 1; for (let e = el; e && e !== document.body; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.visibility === 'hidden' || cs.display === 'none') return 0; o *= +cs.opacity; } return o; };
  const boxes = [];
  const add = (g, name, el) => { if (effOp(el) > 0.35) { const r = el.getBoundingClientRect(); if (r.width > 2 && r.height > 2) boxes.push({ g, name, r }); } };
  add('sub', 'sub', document.getElementById('sub'));
  document.querySelectorAll('.hd').forEach((h) => h.querySelectorAll('.hchip,.hbig > div,.hl1,.lbig,.inf').forEach((c) => add('head', h.className.replace('hd ', '') + ' ' + c.className, c)));
  document.querySelectorAll('.stopx').forEach((s) => s.querySelectorAll('.schip,.srow').forEach((c) => add('stop', c.className, c)));
  document.querySelectorAll('.finx').forEach((s) => s.querySelectorAll('.fchip,.fnote').forEach((c) => add('fin', c.className, c)));
  const inter = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.g === b.g) continue;
    const ar = inter(a.r, b.r);
    if (ar > 400) out.push({ kind: 'overlayOverlap', msg: a.name + ' x ' + b.name + ' (' + Math.round(ar) + ' px2)' });
  }
  for (const b of boxes) {
    const r = b.r;
    if (r.left < -2 || r.right > 1082 || r.top < -2 || r.bottom > 1922) out.push({ kind: 'overlayOffscreen', msg: b.name + ' ' + [r.left, r.top, r.right, r.bottom].map(Math.round).join(',') });
    // Instagram: unten ~ 320 px Bedienelemente/Caption, rechts ~ 130 px Knoepfe
    if (b.g === 'sub' && r.bottom > 1650) out.push({ kind: 'subLow', msg: 'Untertitel endet bei y=' + Math.round(r.bottom) + ' (IG-Bedienelemente ab ~1600)' });
  }
  const sub = document.getElementById('sub');
  if (effOp(sub) > 0.35 && sub.getBoundingClientRect().height > 260) out.push({ kind: 'subTall', msg: 'Untertitel ' + Math.round(sub.getBoundingClientRect().height) + ' px hoch: ' + sub.innerText.slice(0, 80) });
  document.querySelectorAll('.fit, .fit1').forEach((el) => {
    if (effOp(el) < 0.35) return;
    if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) out.push({ kind: 'textCut', msg: JSON.stringify(el.textContent.slice(0, 60)) + ' ' + el.scrollWidth + 'x' + el.scrollHeight + ' > ' + el.clientWidth + 'x' + el.clientHeight + ' @' + el.style.fontSize });
  });
  // Karten
  const cam = D.camera;
  const L = S.lines, li = (() => { for (let i = L.length - 1; i >= 0; i--) if (t >= L[i].start) return i; return 0; })();
  const line = L[li], lt = t - line.start;
  let shot = S.shots[0]; for (const s of S.shots) if (s.at <= t) shot = s;
  const V = D.camera.position.constructor;
  const proj = (mesh, x, y) => { const v = new V(x, y, 0).applyMatrix4(mesh.matrixWorld); const d = v.clone().sub(cam.position); const p = v.project(cam); return { x: (p.x + 1) / 2 * 1080, y: (1 - p.y) / 2 * 1920, behind: p.z > 1 || p.z < -1 }; };
  const rectOf = (pts) => ({ left: Math.min(...pts.map((p) => p.x)), right: Math.max(...pts.map((p) => p.x)), top: Math.min(...pts.map((p) => p.y)), bottom: Math.max(...pts.map((p) => p.y)), behind: pts.some((p) => p.behind) });
  const onFrac = (r) => { if (r.behind) return 0; const w = r.right - r.left, h = r.bottom - r.top; if (w <= 0 || h <= 0) return 0; return inter(r, { left: 0, top: 0, right: 1080, bottom: 1920 }) / (w * h); };
  const info = { shot: shot.kind, line: li, cards: [] };
  D.cards.cards.forEach((c) => {
    if (!c.grp.visible) return;
    const mf = c.grp.children[0];
    mf.geometry.computeBoundingBox();
    const bb = mf.geometry.boundingBox;
    const W = bb.max.x - bb.min.x, H = bb.max.y - bb.min.y;
    const r = rectOf([proj(mf, bb.min.x, bb.min.y), proj(mf, bb.max.x, bb.min.y), proj(mf, bb.min.x, bb.max.y), proj(mf, bb.max.x, bb.max.y)]);
    const f = onFrac(r);
    const name = S.cards[c.i].name;
    info.cards.push({ i: c.i, f: +f.toFixed(2), r: [r.left, r.top, r.right, r.bottom].map(Math.round) });
    const popped = line.pop === c.i;
    if (popped && lt > S.POP3.FULL_AT + S.POP3.LIFT_DUR && lt < line.dur - S.POP3.RETURN)
      for (const b of boxes) { if (b.g === "sub") continue; const a = inter(r, b.r), ba = (b.r.right - b.r.left) * (b.r.bottom - b.r.top); if (a > 0.3 * ba) out.push({ kind: "cardUnderOverlay", msg: name + " (" + shot.kind + ") liegt unter " + b.name }); }
    if (popped) {
      if (!c.img && !window.__noImgReported) out.push({ kind: 'missingTexture', msg: name + ': kein Kartenbild (Platzhalter)' });
      // Karte ist oben (nach dem Abheben, vor dem Zuruecklegen)
      const up = lt > S.POP3.FULL_AT + S.POP3.LIFT_DUR && lt < line.dur - S.POP3.RETURN;
      if (up && shot.kind === 'cardFull' && f < 0.9) out.push({ kind: 'cardOffscreen', msg: name + ' (aufgeklappt, ' + shot.kind + ') nur ' + Math.round(f * 100) + '% im Bild' });
      if (up && lt > S.POP3.HL_AT + 0.3 && c.geo && c.geo.ok) {
        const ms = c.geo.marks.flat();
        const y0 = Math.min(...ms.map((m) => m.y0)), y1 = Math.max(...ms.map((m) => m.y1)), x0 = Math.min(...ms.map((m) => m.x0)), x1 = Math.max(...ms.map((m) => m.x1));
        const X = (fx) => bb.min.x + fx * W, Y = (fy) => bb.max.y - fy * H;
        const hr = rectOf([proj(mf, X(x0), Y(y0)), proj(mf, X(x1), Y(y0)), proj(mf, X(x0), Y(y1)), proj(mf, X(x1), Y(y1))]);
        const hf = onFrac(hr);
        info.hl = [hr.left, hr.top, hr.right, hr.bottom].map(Math.round);
        if (hf < 0.97) out.push({ kind: 'highlightOffscreen', msg: name + ': markierter Text nur ' + Math.round(hf * 100) + '% im Bild (' + shot.kind + ')' });
        for (const b of boxes) { const a = inter(hr, b.r); if (a > 0.15 * (hr.right - hr.left) * (hr.bottom - hr.top)) out.push({ kind: 'highlightCovered', msg: name + ': markierter Text unter ' + b.name + ' (' + Math.round(100 * a / ((hr.right - hr.left) * (hr.bottom - hr.top))) + '%)' }); }
      }
      if (up && lt > S.POP3.HL_AT + 0.3 && c.geo && !c.geo.ok && !c.geo.focus) out.push({ kind: 'noHighlight', msg: name + ': kein Textmarker (OCR fand die Faehigkeit nicht)' });
    } else if ((shot.kind === 'estab' || shot.kind === 'top') && line.pop == null && t - shot.at > 0.6) {
      // Karten auf dem Tisch in der Totale / Draufsicht: sollen ganz zu sehen sein (Flug-/Landephase ausgenommen)
      const landed = !S.plays.some((p) => p.card === c.i && p.at > t - 0.3);
      if (landed && f < 0.85) out.push({ kind: 'tableCardOffscreen', msg: name + ' (' + shot.kind + ') nur ' + Math.round(f * 100) + '% im Bild' });
    }
  });
  return { out, info };
})()`;

/** Laenge von Bild- und Tonspur (ffmpeg dekodiert beide bis zum Ende) */
function probe(file: string): { v: number; a: number } {
  const last = (map: string) => {
    const r = spawnSync(ffmpegPath as unknown as string, ["-hide_banner", "-i", file, "-map", map, "-f", "null", "-"], { encoding: "utf8" });
    const m = [...String(r.stderr).matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop();
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : NaN;
  };
  return { v: last("0:v"), a: last("0:a") };
}

async function runCase(spec: string): Promise<{ spec: string; issues: Issue[]; total: number; dir: string; label: string }> {
  const [kind, id] = spec.split(":");
  const dir = path.join(OUT, spec.replace(/[^\w-]+/g, "_"));
  fs.mkdirSync(dir, { recursive: true });
  const issues: Issue[] = [];
  const t0 = Date.now();
  const { s, label } = kind === "deck" ? await deckCase(id) : await comboCase(id, kind === "sb");
  console.log(`\n=== ${spec}: ${label}`);
  const p = await prepareTable3d(s, dir, (st) => process.env.QA_VERBOSE && console.log("  ", st));
  console.log(`  ${p.lines.length} Zeilen, ${p.total.toFixed(1)} s, Karten: ${s.cards.map((c) => c.name).join(" | ")} (Vorbereitung ${((Date.now() - t0) / 1000).toFixed(0)} s, Mund: ${p.lipSync})`);
  p.lines.forEach((l, i) =>
    console.log(
      `   ${String(i).padStart(2)} ${l.start.toFixed(1).padStart(5)}+${l.dur.toFixed(1)} ${l.who}${l.pop != null ? ` pop${l.pop}` : ""}${l.headline ? ` [${l.headline.kind}]` : ""}${l.stop ? " [stop]" : ""}${l.finisher ? " [fin]" : ""}  ${l.say}`
    )
  );
  if (p.total > 45) issues.push({ kind: "tooLong", msg: `${p.total.toFixed(1)} s (> 45 s)` });
  p.lines.forEach((l, i) => {
    if (l.voice + 0.1 > l.dur) issues.push({ kind: "voiceOverrun", t: l.start, msg: `Zeile ${i}: Stimme ${l.voice.toFixed(2)} s > Zeile ${l.dur.toFixed(2)} s` });
  });
  p.voices.forEach((v, i) => {
    if (!v) issues.push({ kind: "noVoice", msg: `Zeile ${i} ohne Stimme` });
  });
  s.cards.forEach((c, i) => {
    if (!p.infos[i]?.src) issues.push({ kind: "missingTexture", msg: `${c.name}: kein Kartenbild` });
    else if (c.abilities.length && !p.infos[i].marks.some((m) => m.length)) issues.push({ kind: "noHighlight", msg: `${c.name}: OCR fand keine der Faehigkeiten (${c.abilities.map((a) => a.slice(0, 40)).join(" / ")})` });
  });

  // Stichproben: Raster + markante Zeitpunkte je Zeile und Einstellung
  const times = new Set<number>();
  for (let t = 0.2; t < p.total; t += EVERY) times.add(+t.toFixed(2));
  p.lines.forEach((l) => {
    times.add(+(l.start + 0.15).toFixed(2));
    if (l.pop != null) [POP3.FULL_AT + POP3.LIFT_DUR + 0.2, POP3.HL_AT + 0.45, l.dur - 0.7].forEach((d) => times.add(+(l.start + d).toFixed(2)));
    if (l.headline?.kind === "result") times.add(+(l.start + 1.2).toFixed(2));
  });
  p.shots.forEach((sh) => times.add(+Math.min(p.total - 0.05, sh.at + Math.min(0.5, sh.dur / 2)).toFixed(2)));
  const sorted = [...times].filter((t) => t >= 0 && t < p.total).sort((a, b) => a - b);
  const pg = await openTable3dPage(p.html, p.infos);
  const shotLog: string[] = [];
  try {
    const tr = Date.now();
    for (const t of sorted) {
      const buf = await captureTable3d(pg.page, t);
      const frame = path.join(dir, `t${t.toFixed(2).padStart(6, "0")}.jpg`);
      fs.writeFileSync(frame, buf);
      const r: any = await pg.page.evaluate(`window.__t = ${t}; ${PAGE_CHECK}`);
      shotLog.push(`${t.toFixed(2)} ${r.info.shot} L${r.info.line} ${r.info.cards.map((c: any) => `${c.i}:${c.f}`).join(" ")}${r.info.hl ? ` hl=${r.info.hl}` : ""}`);
      for (const x of r.out) issues.push({ t, kind: x.kind, msg: x.msg, frame });
    }
    console.log(`  ${sorted.length} Bilder in ${((Date.now() - tr) / 1000).toFixed(0)} s (${((Date.now() - tr) / sorted.length).toFixed(0)} ms/Bild inkl. Pruefung), GL: ${pg.glInfo}`);
  } finally {
    await pg.close();
  }
  fs.writeFileSync(path.join(dir, "shots.txt"), shotLog.join("\n"));

  if (FULL) {
    const video = path.join(dir, "reel-table3d.mp4");
    const tv = Date.now();
    const firstPop = p.lines.find((l) => l.pop != null);
    const r = await renderTable3dVideo({
      dir,
      video,
      html: p.html,
      infos: p.infos,
      total: p.total,
      voices: p.voices,
      starts: p.lines.map((l) => l.start),
      cues: p.cues,
      resolveAt: p.resolveAt,
      coverAt: Math.min(firstPop ? firstPop.start - 0.15 : 1.6, 1.6),
      onProgress: () => undefined,
    });
    const pr = probe(video);
    console.log(`  Video: ${video} (${((Date.now() - tv) / 1000).toFixed(0)} s, ${r.msPerFrame.toFixed(0)} ms/Bild), Bild ${pr.v.toFixed(2)} s, Ton ${pr.a.toFixed(2)} s, Soll ${p.total.toFixed(2)} s`);
    if (!(Math.abs(pr.v - pr.a) <= 0.15 && Math.abs(pr.v - p.total) <= 0.2)) issues.push({ kind: "avDesync", msg: `Bild ${pr.v.toFixed(2)} s / Ton ${pr.a.toFixed(2)} s / Soll ${p.total.toFixed(2)} s` });
  }

  // gleichartige Funde zusammenfassen
  const groups = new Map<string, Issue[]>();
  for (const i of issues) {
    const k = `${i.kind}|${i.msg.replace(/\d+(\.\d+)?%|\(\d+ px2\)|\d+ px|y=\d+|[\d,-]{8,}/g, "#")}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  for (const [, g] of groups) {
    const ts = g.filter((x) => x.t != null).map((x) => x.t!.toFixed(2));
    console.log(`  ! ${g[0].kind}: ${g[0].msg}${ts.length ? `  @ t=${ts.slice(0, 6).join(", ")}${ts.length > 6 ? ` (+${ts.length - 6})` : ""}` : ""}${g[0].frame ? `  ${g[0].frame}` : ""}`);
  }
  if (!issues.length) console.log("  keine Funde");
  fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify({ spec, label, total: p.total, lines: p.lines.map((l) => ({ who: l.who, say: l.say, start: l.start, dur: l.dur, voice: l.voice, pop: l.pop, head: l.headline?.kind })), shots: p.shots, issues }, null, 1));
  return { spec, issues, total: p.total, dir, label };
}

(async () => {
  if (!cases.length) {
    console.log("Beispiel: npx ts-node --transpile-only scripts/test-table3d.ts combo:742-1295 deck:24596927 [--full]");
    process.exit(1);
  }
  const results = [];
  for (const c of cases) {
    try {
      results.push(await runCase(c));
    } catch (e) {
      console.error(`  CRASH ${c}: ${(e as Error).stack}`);
      results.push({ spec: c, issues: [{ kind: "crash", msg: (e as Error).message }], total: 0, dir: "", label: "" });
    }
  }
  console.log("\n=== Zusammenfassung");
  for (const r of results) {
    const kinds = [...new Set(r.issues.map((i) => i.kind))].map((k) => `${k}x${r.issues.filter((i) => i.kind === k).length}`);
    console.log(`  ${r.spec.padEnd(22)} ${r.total.toFixed(1).padStart(5)} s  ${kinds.join(" ") || "ok"}  ${r.label}`);
  }
  process.exit(0);
})();
