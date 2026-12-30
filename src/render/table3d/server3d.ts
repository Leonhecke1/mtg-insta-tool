import * as fs from "fs";
import * as http from "http";
import * as path from "path";
import { AddressInfo } from "net";

/**
 * Kleiner HTTP-Server nur fuer den Render-Browser (127.0.0.1, zufaelliger Port):
 * three.js wird als ES-Modul geladen, das geht nicht aus page.setContent heraus.
 *   /         -> die Seite
 *   /a/...    -> assets/table3d (three.js, Szenen-Code), ohne Netz
 *   /card/i   -> Kartenbild i (aus der data:-URL von cardInfo)
 */

/** assets/table3d (gilt fuer src/ und dist/, beide liegen zwei Ebenen unter dem Repo) */
export const ASSET_DIR = path.join(__dirname, "..", "..", "..", "assets", "table3d");

const TYPES: Record<string, string> = { ".js": "text/javascript", ".html": "text/html", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json" };

function decodeDataUrl(u: string): { type: string; body: Buffer } | null {
  const m = u.match(/^data:([^;,]+)(;base64)?,(.*)$/s);
  if (!m) return null;
  return { type: m[1], body: m[2] ? Buffer.from(m[3], "base64") : Buffer.from(decodeURIComponent(m[3])) };
}

export async function startTable3dServer(html: string, cardSrc: string[]): Promise<{ url: string; close: () => Promise<void> }> {
  const cards = cardSrc.map((s) => (s ? decodeDataUrl(s) : null));
  const root = path.resolve(ASSET_DIR);
  const srv = http.createServer((req, res) => {
    const p = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const send = (code: number, type: string, body: Buffer | string) => {
      res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
      res.end(body);
    };
    if (p === "/" || p === "/index.html") return send(200, "text/html; charset=utf-8", html);
    const cm = p.match(/^\/card\/(\d+)$/);
    if (cm) {
      const c = cards[+cm[1]];
      return c ? send(200, c.type, c.body) : send(404, "text/plain", "no card");
    }
    if (p.startsWith("/a/")) {
      const f = path.resolve(root, "." + p.slice(2));
      if (!f.startsWith(root)) return send(403, "text/plain", "no");
      return fs.readFile(f, (err, data) => (err ? send(404, "text/plain", "missing") : send(200, TYPES[path.extname(f)] ?? "application/octet-stream", data)));
    }
    send(404, "text/plain", "missing");
  });
  await new Promise<void>((resolve, reject) => {
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      srv.off("error", reject);
      resolve();
    });
  });
  // spaete Socket-Fehler (Browser hart beendet) duerfen den Prozess nicht beenden
  srv.on("error", (e) => console.warn(`[table3d] Seiten-Server: ${e.message}`));
  srv.on("clientError", (_e, sock) => sock.destroy());
  const port = (srv.address() as AddressInfo).port;
  let closing: Promise<void> | null = null;
  return {
    url: `http://127.0.0.1:${port}/`,
    // Keep-Alive-Verbindungen des Browsers sofort trennen, sonst wartet srv.close(), bis Chrome sie aufgibt;
    // mehrfaches close() ist erlaubt
    close: () =>
      (closing ??= new Promise<void>((r) => {
        srv.close(() => r());
        srv.closeAllConnections();
      })),
  };
}
