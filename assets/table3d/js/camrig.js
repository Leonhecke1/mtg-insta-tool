// Kamera: Einstellungen aus dem Plan (src/render/table3d/camera.ts) -> Position/Blickpunkt/FOV.
// Ueberblendung zwischen Einstellungen mit easeInOut, langsame Drift innerhalb; reine Funktion von t.
import * as THREE from "three";
import { clamp01, lerp, easeInOut, smooth01, fbm } from "./util.js";

const V = (x, y, z) => new THREE.Vector3(x, y, z);

export function makeCamRig(ctx) {
  const { SPEC, TL } = ctx;
  const shots = SPEC.shots;
  const aspect = SPEC.W / SPEC.H;
  const headX = { A: -0.8, B: 0.8 };

  function poseOf(s, t) {
    const u = clamp01((t - s.at) / Math.max(0.5, s.dur));
    const e = smooth01(u);
    const line = SPEC.lines[TL.lineAt(Math.min(t, s.at + 0.3))];
    const hasHead = !!line.head && line.pop == null;
    let pos, look, fov;
    switch (s.kind) {
      case "estab":
        pos = V(lerp(-0.2, 0.12, e), lerp(2.05, 1.9, e), lerp(4.0, 3.6, e));
        look = V(0, lerp(0.72, 0.76, e), -0.8);
        fov = 46;
        break;
      case "two":
        pos = V(lerp(0.12, -0.12, e), 1.72, lerp(2.95, 2.75, e));
        look = V(0, hasHead ? 0.98 : 0.86, -0.95);
        fov = 44;
        break;
      case "single": {
        const hx = headX[s.who], sg = Math.sign(hx);
        // nah auf die Figur, leicht von der Seite der anderen Figur; Kopf im oberen Drittel
        pos = V(hx * 0.55 - sg * 0.35 + lerp(-0.04, 0.04, e) * sg, 1.38, lerp(1.95, 1.75, e));
        look = V(hx * 0.97, hasHead ? 0.98 : 0.86, -1.3);
        fov = 40;
        break;
      }
      case "cardFull": {
        const h = ctx.holdPos(t, s.card);
        pos = h.clone().add(V(lerp(0.06, -0.04, e), 0.05, lerp(1.62, 1.5, e)));
        look = h.clone().add(V(0, -0.15, 0));
        fov = 48;
        break;
      }
      case "cardText": {
        const tt = ctx.textTarget(s.card, t);
        const fill = Math.min(0.94, 0.88);
        const d = (tt.w / fill / 2) / (Math.tan(THREE.MathUtils.degToRad(19)) * aspect);
        look = tt.pos.clone().add(V(0, -0.05, 0));
        pos = tt.pos.clone().add(V(lerp(0.015, -0.015, e), 0.03, d * lerp(1.03, 0.98, e)));
        fov = 38;
        break;
      }
      case "cardStop": {
        const h = ctx.holdPos(t, s.card);
        // Karte zwischen "HOW TO STOP IT" (oben) und den Antwort-Zeilen (ab ~53 % der Hoehe)
        pos = h.clone().add(V(0, -0.22, lerp(3.0, 2.9, e)));
        look = h.clone().add(V(0, -0.5, 0));
        fov = 46;
        break;
      }
      case "top":
        pos = V(lerp(-0.12, 0.12, e), 2.95, 1.05);
        look = V(0, 0.05, -0.32);
        fov = 46;
        break;
      case "result":
        pos = V(0, lerp(1.15, 1.3, e), lerp(2.85, 3.25, e));
        look = V(0, 0.98, -0.9);
        fov = 46;
        break;
      case "cta":
        pos = V(lerp(-0.08, 0.08, e), 1.5, lerp(2.7, 2.5, e));
        look = V(0, 1.02, -1.0);
        fov = 44;
        break;
      default:
        pos = V(0, 1.7, 2.8); look = V(0, 0.8, -0.9); fov = 44;
    }
    return { pos, look, fov };
  }

  function pose(t) {
    let p = poseOf(shots[0], t);
    for (let k = 1; k < shots.length; k++) {
      const s = shots[k];
      if (t < s.at) break;
      const w = easeInOut((t - s.at) / s.blend);
      if (w <= 0) continue;
      const q = poseOf(s, t);
      p = { pos: p.pos.lerp(q.pos, w), look: p.look.lerp(q.look, w), fov: lerp(p.fov, q.fov, w) };
    }
    // Handkamera: sehr leichtes Schweben
    p.pos.x += fbm(t * 0.4) * 0.012;
    p.pos.y += fbm(t * 0.33 + 4) * 0.01;
    // Ergebnis: gedaempfter Stoss
    SPEC.lines.forEach((l) => {
      if (l.head !== "result") return;
      const d = t - l.start - 0.35;
      if (d > 0 && d < 0.7) { const a = 0.03 * Math.exp(-d * 7); p.pos.x += Math.sin(d * 60) * a; p.pos.y += Math.cos(d * 47) * a * 0.6; }
    });
    return p;
  }

  return { pose, camPos: (t) => pose(t).pos };
}
