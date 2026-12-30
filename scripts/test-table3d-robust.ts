/**
 * Robustheit des 3D-Tisch-Reels (ohne Stimme, damit es schnell geht; QA_TTS=1 nutzt die .env-Stimme):
 *   offline   Scryfall/OCR nicht erreichbar -> Platzhalterkarten, kein Absturz, Bilder rendern
 *   fallback  kein WebGL im Browser -> automatisch 2D-Tisch-Reel, klare Log-Zeile, Video existiert
 *   cancel    Abbrechen mitten im Rendern -> Auftrag endet schnell, kein chrome.exe/ffmpeg uebrig, Seiten-Server zu
 *   cancel-load  Abbrechen waehrend die Szene laedt (Browser starten)
 *
 *   npx ts-node --transpile-only scripts/test-table3d-robust.ts [offline] [fallback] [cancel] [cancel-load]
 */
if (!process.env.QA_TTS) {
  process.env.TTS_ENGINE = "none";
  process.env.PIPER_BIN = "";
}
import * as net from "net";
import * as fs from "fs";
import { execFileSync } from "child_process";

const which = process.argv.slice(2);
const want = (k: string) => !which.length || which.includes(k);
const results: string[] = [];
const ok = (name: string, pass: boolean, msg: string) => {
  const line = `${pass ? "PASS" : "FAIL"} ${name}: ${msg}`;
  results.push(line);
  console.log(line);
};

/** Nachkommen dieses Node-Prozesses (pid, Name) */
function descendants(): { pid: number; name: string }[] {
  let rows: { pid: number; ppid: number; name: string }[];
  if (process.platform === "win32") {
    const out = execFileSync("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name)\" }"], { encoding: "utf8" });
    rows = out.trim().split(/\r?\n/).map((l) => l.trim().split(/\s+/)).map(([a, b, ...n]) => ({ pid: +a, ppid: +b, name: n.join(" ") }));
  } else {
    const out = execFileSync("ps", ["-eo", "pid=,ppid=,comm="], { encoding: "utf8" });
    rows = out.trim().split("\n").map((l) => l.trim().split(/\s+/)).map(([a, b, ...n]) => ({ pid: +a, ppid: +b, name: n.join(" ") }));
  }
  const ids = new Set([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of rows) if (!ids.has(r.pid) && ids.has(r.ppid)) (ids.add(r.pid), (grew = true));
  }
  return rows.filter((r) => r.pid !== process.pid && ids.has(r.pid) && !/powershell|conhost|^ps$/i.test(r.name)).map((r) => ({ pid: r.pid, name: r.name }));
}
function alive(pids: number[]): number[] {
  if (!pids.length) return [];
  const now = new Set(descendantsAll());
  return pids.filter((p) => now.has(p));
}
function descendantsAll(): number[] {
  if (process.platform === "win32") {
    const out = execFileSync("powershell", ["-NoProfile", "-Command", "Get-Process | ForEach-Object { $_.Id }"], { encoding: "utf8" });
    return out.trim().split(/\r?\n/).map(Number);
  }
  return execFileSync("ps", ["-eo", "pid="], { encoding: "utf8" }).trim().split("\n").map(Number);
}
/** offene Server (Seiten-Server von server3d.ts) in diesem Prozess */
function listeningServers(): number {
  return ((process as any)._getActiveHandles() as unknown[]).filter((h) => h instanceof net.Server && (h as net.Server).listening).length;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const seed = (await import("../src/combos/seed.json")).default as any[];
  const { loadComboCards, toCombo } = await import("../src/combos/spellbook");
  const { comboDialogue } = await import("../src/render/table/dialogue");
  const t3 = await import("../src/render/table3dReel");
  const { startTask, cancelTask, getTask } = await import("../src/tasks/tasks");
  const { loadComboWin } = await import("../src/combos/finisher");

  const ID = process.env.QA_COMBO ?? "1580-2034-4871";
  const v = seed.find((x) => x.id === ID);
  const combo = toCombo(v, await loadComboCards(v.uses.map((u: any) => u.card.name)));

  if (want("offline")) {
    // Scryfall (API + Bilder) nicht erreichbar
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (u: any, init?: any) => {
      if (/scryfall/.test(String(u?.url ?? u))) throw new Error("offline (Test)");
      return realFetch(u, init);
    }) as typeof fetch;
    try {
      // Karten mit unbekanntem Druck (kein OCR-Cache), damit wirklich geladen werden muesste
      const cards = combo.cards.map((k, i) => ({ ...k, image: `https://cards.scryfall.io/png/front/0/0/00000000-0000-0000-0000-00000000000${i}.png` }));
      const c = { ...combo, cards };
      const win = await loadComboWin(c);
      const s = comboDialogue(c, win);
      const dir = require("path").join(require("../src/config").config.outDir, "qa-robust-offline");
      const p = await t3.prepareTable3d(s, dir);
      const pg = await t3.openTable3dPage(p.html, p.infos, undefined);
      try {
        for (const t of [0.5, p.lines.find((l) => l.pop != null)!.start + 2.2, p.total - 0.5]) {
          const buf = await t3.captureTable3d(pg.page, t);
          fs.writeFileSync(require("path").join(dir, `offline-t${t.toFixed(1)}.jpg`), buf);
        }
      } finally {
        await pg.close();
      }
      ok("offline", p.infos.every((x) => !x.src), `${p.infos.length} Platzhalterkarten, Siegkarte: ${win.card ? "geladen?!" : "keine (ok)"}, Bilder in ${dir}`);
    } catch (e) {
      ok("offline", false, (e as Error).stack ?? String(e));
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  if (want("fallback")) {
    const prev = process.env.TABLE3D_GL_ARGS;
    process.env.TABLE3D_GL_ARGS = "--disable-gpu --disable-3d-apis --disable-webgl";
    const errs: string[] = [];
    const origErr = console.error;
    console.error = (...a: unknown[]) => (errs.push(a.join(" ")), origErr(...a));
    const t0 = Date.now();
    try {
      const r = await t3.buildTable3dComboReel(combo);
      const line = errs.find((e) => /Rueckfall auf 2D/.test(e));
      ok("fallback", !!line && fs.existsSync(r.video) && /reel-table\.mp4$/.test(r.video), `${((Date.now() - t0) / 1000).toFixed(0)} s, Video ${r.video}; Log: ${line ?? "(keine Rueckfall-Zeile!)"}`);
    } catch (e) {
      ok("fallback", false, (e as Error).message);
    } finally {
      console.error = origErr;
      if (prev == null) delete process.env.TABLE3D_GL_ARGS;
      else process.env.TABLE3D_GL_ARGS = prev;
    }
  }

  const cancelRun = async (name: string, when: (step: string) => boolean, needChrome = false) => {
    process.env.TABLE3D_FALLBACK = "0";
    const serversBefore = listeningServers();
    let settled: { at: number; err?: unknown } | null = null;
    const task = startTask(`QA ${name}`, async (report) => {
      try {
        return await t3.buildTable3dComboReel(combo, report);
      } catch (e) {
        settled = { at: Date.now(), err: e };
        throw e;
      } finally {
        settled ??= { at: Date.now() };
      }
    });
    const tStart = Date.now();
    while (!when(getTask(task.id)!.step) && !settled && Date.now() - tStart < 600_000) await wait(100);
    // beim Laden: warten, bis die Browser wirklich laufen (sonst testet man nur den Fall "vor dem Start")
    while (needChrome && !settled && !descendants().some((x) => /chrome/i.test(x.name)) && Date.now() - tStart < 120_000) await wait(50);
    if (settled) return ok(name, false, `Auftrag endete vor dem Abbrechen: ${getTask(task.id)!.status} ${getTask(task.id)!.error ?? ""}`);
    const step = getTask(task.id)!.step;
    const procs = descendants();
    const pids = procs.map((x) => x.pid);
    const counts = procs.reduce((m, x) => ((m[x.name] = (m[x.name] ?? 0) + 1), m), {} as Record<string, number>);
    const tc = Date.now();
    cancelTask(task.id);
    while (!settled && Date.now() - tc < 60_000) await wait(20);
    const settleMs = (settled as any)?.at ? (settled as any).at - tc : NaN;
    let left = alive(pids);
    const tGone = Date.now();
    while (left.length && Date.now() - tGone < 15_000) {
      await wait(250);
      left = alive(pids);
    }
    const goneMs = Date.now() - tc;
    const servers = listeningServers() - serversBefore;
    const err = (settled as any)?.err;
    const pass = !left.length && servers <= 0 && settleMs < 5000 && err?.name === "TaskCancelled";
    ok(
      name,
      pass,
      `abgebrochen bei "${step}"; Prozesse vorher ${JSON.stringify(counts)}; Auftrag beendet nach ${settleMs} ms (${err?.name ?? "ohne Fehler"}), alle Prozesse weg nach ${goneMs} ms${left.length ? ` - UEBRIG: ${left.join(",")}` : ""}; offene Seiten-Server: ${servers}; Status ${getTask(task.id)!.status}`
    );
    delete process.env.TABLE3D_FALLBACK;
  };

  if (want("cancel")) await cancelRun("cancel", (s) => /Bild (\d+)/.test(s) && +s.match(/Bild (\d+)/)![1] >= 60);
  if (want("cancel-load")) await cancelRun("cancel-load", (s) => /Szene laden/.test(s), true);

  // am Ende darf nichts mehr laufen
  await wait(500);
  const rest = descendants();
  ok("leftovers", !rest.length && t3.table3dBrowserPids().length === 0, rest.length ? `noch da: ${rest.map((r) => `${r.name}#${r.pid}`).join(", ")}` : "keine Kindprozesse, keine Render-Browser");
  console.log("\n" + results.join("\n"));
  process.exit(results.some((r) => r.startsWith("FAIL")) ? 1 : 0);
})();
