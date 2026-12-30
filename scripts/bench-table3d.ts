/**
 * Benchmark fuer das 3D-Tisch-Reel: rendert N Bilder je GL-Variante und misst ms/Bild
 * (renderAt allein und inkl. Bildschirmfoto), dazu den Arbeitsspeicher je Render-Browser
 * und optional den Durchsatz mit mehreren parallelen Browsern (fuer TABLE3D_WORKERS).
 *
 *   npx ts-node --transpile-only scripts/bench-table3d.ts [--frames 60] [--backends swiftshader,angle-gl,egl]
 *        [--workers 1,2,3] [--aa msaa] [--combo 1580-2034-4871]
 *
 * Ohne Stimme (TTS aus, Zeilenlaengen geschaetzt) und ohne ffmpeg: gemessen wird nur das Rendern.
 * Eigene Schalter: --backends custom und TABLE3D_GL_ARGS="...".
 */
process.env.TTS_ENGINE = "none";
process.env.PIPER_BIN = "";
process.env.RHUBARB_BIN = "";

import * as os from "os";
import { execFileSync } from "child_process";

const argv = process.argv.slice(2);
const opt = (n: string, d: string) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : d;
};

/** GL-Varianten (Chrome-Schalter). Linux: angle-gl / egl nutzen Mesa (llvmpipe ohne GPU) */
const BACKENDS: Record<string, string> = {
  swiftshader: "--disable-gpu --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader",
  "angle-gl": "--use-gl=angle --use-angle=gl --ignore-gpu-blocklist --enable-unsafe-swiftshader",
  egl: "--use-gl=egl --ignore-gpu-blocklist",
  "angle-vulkan": "--use-gl=angle --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist",
  // nur Windows mit GPU, zum Vergleich
  d3d11: "--use-gl=angle --use-angle=d3d11 --ignore-gpu-blocklist",
  custom: process.env.TABLE3D_GL_ARGS ?? "",
};

/** Arbeitsspeicher (MB) eines Prozessbaums: Summe Working Set (Windows) bzw. RSS (Linux) */
function treeMemMB(rootPid: number): { mb: number; procs: number } {
  try {
    let rows: { pid: number; ppid: number; kb: number }[];
    if (process.platform === "win32") {
      const out = execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)\" }"], { encoding: "utf8" });
      rows = out.trim().split(/\r?\n/).map((l) => l.trim().split(/\s+/).map(Number)).map(([pid, ppid, b]) => ({ pid, ppid, kb: b / 1024 }));
    } else {
      const out = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" });
      rows = out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)).map(([pid, ppid, kb]) => ({ pid, ppid, kb }));
    }
    const ids = new Set([rootPid]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const r of rows) if (!ids.has(r.pid) && ids.has(r.ppid)) (ids.add(r.pid), (grew = true));
    }
    const mine = rows.filter((r) => ids.has(r.pid));
    return { mb: mine.reduce((n, r) => n + r.kb, 0) / 1024, procs: mine.length };
  } catch {
    return { mb: NaN, procs: 0 };
  }
}

(async () => {
  const seed = (await import("../src/combos/seed.json")).default as any[];
  const { loadComboCards, toCombo } = await import("../src/combos/spellbook");
  const { comboDialogue } = await import("../src/render/table/dialogue");
  const { prepareTable3d, openTable3dPage, captureTable3d } = await import("../src/render/table3dReel");
  const { config } = await import("../src/config");

  const N = parseInt(opt("--frames", "60"), 10);
  const backends = opt("--backends", process.platform === "win32" ? "swiftshader,angle-gl,angle-vulkan" : "swiftshader,angle-gl,egl").split(",");
  const workers = opt("--workers", "").split(",").filter(Boolean).map(Number);
  if (argv.includes("--aa")) process.env.TABLE3D_AA = opt("--aa", "msaa");
  const id = opt("--combo", "1580-2034-4871");
  const v = seed.find((x) => x.id === id);
  if (!v) throw new Error(`Combo ${id} nicht in seed.json`);
  const c = toCombo(v, await loadComboCards(v.uses.map((u: any) => u.card.name)));
  const p = await prepareTable3d(comboDialogue(c), require("path").join(config.outDir, "bench-table3d"));
  const times = Array.from({ length: N }, (_, i) => +((p.total * (i + 0.5)) / N).toFixed(3));
  console.log(`Combo ${id}: ${p.total.toFixed(1)} s Reel (${Math.round(p.total * 30)} Bilder bei 30 fps), ${N} Bilder je Messung`);
  console.log(`Maschine: ${os.cpus().length} Kerne (${os.cpus()[0]?.model.trim()}), ${(os.totalmem() / 1024 ** 3).toFixed(1)} GB RAM, frei ${(os.freemem() / 1024 ** 3).toFixed(1)} GB, ${process.platform}\n`);

  const rows: string[] = [];
  let best: { name: string; ms: number } | null = null;
  for (const name of backends) {
    const args = BACKENDS[name] ?? name; // unbekannter Name = Schalter direkt
    if (!args.trim()) continue;
    process.env.TABLE3D_GL_ARGS = args;
    const t0 = Date.now();
    let pg;
    try {
      pg = await openTable3dPage(p.html, p.infos, undefined);
    } catch (e) {
      rows.push(`${name.padEnd(13)} nicht verfuegbar: ${(e as Error).message.split("\n")[0].slice(0, 140)}`);
      console.log(rows[rows.length - 1]);
      continue;
    }
    try {
      const startMs = Date.now() - t0;
      for (const t of [0.5, p.total / 2, p.total - 0.5]) await captureTable3d(pg.page, t); // aufwaermen
      let tr = 0;
      let tc = 0;
      for (const t of times) {
        const a = Date.now();
        await pg.page.evaluate(`window.renderAt(${t})`);
        tr += Date.now() - a;
      }
      for (const t of times) {
        const a = Date.now();
        await captureTable3d(pg.page, t);
        tc += Date.now() - a;
      }
      const mem = treeMemMB(pg.browser.process()?.pid ?? 0);
      const ms = tc / N;
      rows.push(
        `${name.padEnd(13)} renderAt ${(tr / N).toFixed(0).padStart(4)} ms  +Foto ${ms.toFixed(0).padStart(4)} ms/Bild  Start ${(startMs / 1000).toFixed(1)} s  RAM ${mem.mb.toFixed(0)} MB (${mem.procs} Prozesse)  GL: ${pg.glInfo}`
      );
      console.log(rows[rows.length - 1]);
      if (!best || ms < best.ms) best = { name, ms };
    } finally {
      await pg.close();
    }
  }

  if (workers.length && best) {
    process.env.TABLE3D_GL_ARGS = BACKENDS[best.name] ?? best.name;
    console.log(`\nParallele Browser (${best.name}), ${N} Bilder je Browser verschraenkt:`);
    for (const k of workers) {
      const pages = await Promise.all(Array.from({ length: k }, () => openTable3dPage(p.html, p.infos, undefined)));
      try {
        for (const pg of pages) await captureTable3d(pg.page, 1);
        const a = Date.now();
        await Promise.all(pages.map(async (pg, j) => {
          for (let i = j; i < N; i += k) await captureTable3d(pg.page, times[i]);
        }));
        const ms = (Date.now() - a) / N;
        const mem = pages.map((pg) => treeMemMB(pg.browser.process()?.pid ?? 0).mb);
        const reel = (ms * p.total * 30) / 1000;
        console.log(`  ${k} Browser: ${ms.toFixed(0).padStart(4)} ms/Bild effektiv  (${(1000 / ms).toFixed(1)} Bilder/s, 30-s-Reel ~${((ms * 900) / 1000).toFixed(0)} s, dieses ~${reel.toFixed(0)} s)  RAM ${mem.map((m) => m.toFixed(0)).join(" + ")} MB`);
      } finally {
        await Promise.all(pages.map((pg) => pg.close()));
      }
    }
  }
  console.log(best ? `\nSchnellste Variante: ${best.name} (${best.ms.toFixed(0)} ms/Bild) -> TABLE3D_GL_ARGS="${BACKENDS[best.name] ?? best.name}"` : "\nKeine GL-Variante lief.");
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
