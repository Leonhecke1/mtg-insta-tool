// Kamera: Einstellungen aus dem Plan (src/render/table3d/camera.ts) -> Position/Blickpunkt/FOV.
// Ueberblendung zwischen Einstellungen mit easeInOut, langsame Drift innerhalb; reine Funktion von t.
import * as THREE from "three";
import { clamp01, lerp, easeInOut, smooth01, fbm } from "./util.js";

const V = (x, y, z) => new THREE.Vector3(x, y, z);

/**
 * "cardSplit": sprechende Figur ganz im Bild (Kopf bei x = +-0.3, y = 0.4 in NDC, auf ihrer Seite),
 * die Karte schwebt auf der anderen Seite vor der zuhoerenden Figur (verdeckt deren Kopf, damit
 * keine halben Gesichter am Rand stehen). Auch von cards.js benutzt, damit die Karte genau dort landet.
 */
export const SPLIT = { fov: 32, headNdc: [0.34, 0.4], cardNdc: [-0.5, 0.38], cardDist: 4.88 };
export function splitCam(who, e, aspect) {
  const sg = who === "A" ? -1 : 1, hx = 0.8 * sg;
  const tH = Math.tan(THREE.MathUtils.degToRad(SPLIT.fov / 2));
  const dist = lerp(5.9, 5.65, e);
  const H = V(hx, 0.98, -1.3);
  const ox = -sg * 0.25 + lerp(-0.04, 0.04, e) * sg, oy = 0.28;
  const pos = H.clone().add(V(ox, oy, Math.sqrt(dist * dist - ox * ox - oy * oy)));
  const look = H.clone().add(V(-sg * SPLIT.headNdc[0] * tH * aspect * dist, -SPLIT.headNdc[1] * tH * dist, 0));
  return { pos, look, fov: SPLIT.fov };
}
/** Weltpunkt, der in Kamera cam bei NDC (sx, sy) im Abstand D (entlang der Blickachse) liegt */
export function screenPoint(cam, sx, sy, D, aspect) {
  const tH = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
  const f = cam.look.clone().sub(cam.pos).normalize();
  const r = f.clone().cross(V(0, 1, 0)).normalize();
  const u = r.clone().cross(f);
  return cam.pos.clone().addScaledVector(f, D).addScaledVector(r, sx * tH * aspect * D).addScaledVector(u, sy * tH * D);
}

export function makeCamRig(ctx) {
  const { SPEC, TL } = ctx;
  const shots = SPEC.shots;
  const aspect = SPEC.W / SPEC.H;
  const headX = { A: -0.8, B: 0.8 };
  const SEAT = { A: { x: -0.8, z: -1.3, yaw: 0.3 }, B: { x: 0.8, z: -1.3, yaw: -0.3 } };
  const tanH = (fov) => Math.tan(THREE.MathUtils.degToRad(fov / 2));
  /** Abstand, damit auf Hoehe der Koepfe (z = -1.3) die Bildbreite w (m) sichtbar ist */
  const distForWidth = (w, fov) => w / (2 * tanH(fov) * aspect);
  /** Zwei-Personen-Bild: beide Koepfe (+-0.8, Radius ~0.5 mit Haaren) ganz im Bild, mit Rand */
  function twoShot(width, fov, camY, lookY, xDrift, e) {
    const d = distForWidth(width, fov);
    const look = V(0, lookY, -1.15);
    const dy = camY - lookY;
    const pos = V(lerp(-xDrift, xDrift, e), camY, -1.3 + Math.sqrt(Math.max(1, d * d - dy * dy)));
    return { pos, look, fov };
  }

  function poseOf(s, t) {
    const u = clamp01((t - s.at) / Math.max(0.5, s.dur));
    const e = smooth01(u);
    const line = SPEC.lines[TL.lineAt(Math.min(t, s.at + 0.3))];
    const hasHead = !!line.head && line.pop == null;
    let pos, look, fov;
    switch (s.kind) {
      case "estab":
        ({ pos, look, fov } = twoShot(lerp(3.35, 3.15, e), 40, 3.1, 0.38, 0.15, e));
        break;
      case "two":
        ({ pos, look, fov } = twoShot(lerp(3.15, 3.0, e), 38, 2.75, hasHead ? 0.5 : 0.44, 0.1, e));
        break;
      case "single": {
        // eine Figur ganz: Kopf (mit Haaren) + Schultern + Gesten-Hand, Kopf bei ~40 % der Hoehe
        // (unter den Schlagzeilen), Gesten ueber der Sprechblase (ab 73 %); die andere Figur ist draussen
        const st = SEAT[s.who], sg = Math.sign(st.x);
        const yaw = st.yaw * 0.75;
        // Scheitel (mit Hut) unter der Schlagzeile (bis ~27 % der Hoehe), Gesten-Hand (y ~0.5) ueber der Blase (70 %)
        const crown = s.who === "B" ? 1.98 : 1.52;
        let H = lerp(2.8, 2.65, e);
        if (hasHead) H = Math.max(H, (crown - 0.5) / (0.7 - 0.28));
        const top = hasHead ? crown + 0.28 * H : Math.max(0.98 + 0.44 * H, crown + 0.06 * H);
        const fv = 30;
        const d = H / (2 * tanH(fv));
        look = V(st.x - sg * (hasHead ? 0.06 : 0.14), top - H / 2, st.z + 0.1);
        pos = look.clone().add(V(Math.sin(yaw) * d, 0.32, Math.cos(yaw) * d));
        fov = fv;
        break;
      }
      case "cardFull": {
        // immer die GANZE Karte mit Rand (Bild + Text); ab TEXT_AT sanfte Fahrt auf ~1.15x Richtung Textfeld.
        // Hinter der Karte dunkelt ein Vorhang ab (cards.js), damit die Figuren am Rand nicht ablenken.
        const h = ctx.holdPos(t, s.card);
        const L0 = SPEC.lines[TL.lineAt(Math.min(t, s.at + 0.3))];
        const pw = L0 && L0.pop === s.card ? easeInOut((t - L0.start - SPEC.POP3.TEXT_AT) / SPEC.POP3.TEXT_DUR) : 0;
        const fv = 30, w = (0.63 * 1.45) / lerp(1, 1.15, pw);
        const d = w / (2 * tanH(fv) * aspect);
        const hf = 2 * d * tanH(fv);
        // Kartenmitte bei ~39 % der Hoehe: Karte ~8-70 % auch nach dem Heranfahren, Sprechblase unten frei
        look = h.clone().add(V(0, -0.11 * hf, 0));
        pos = look.clone().add(V(lerp(0.01, -0.01, e), 0, d));
        fov = fv;
        break;
      }
      case "cardText": {
        // Textfeld in Bildmitte, Kartenrand knapp ausserhalb des Bildes
        const tt = ctx.textTarget(s.card, t);
        const fv = 30, w = Math.min(0.6, Math.max(tt.w / 0.9, 0.5));
        const d = w / (2 * tanH(fv) * aspect);
        look = tt.pos.clone().add(V(0, -0.04, 0));
        pos = tt.pos.clone().add(V(lerp(0.008, -0.008, e), 0.0, d * lerp(1.02, 0.98, e)));
        fov = fv;
        break;
      }
      case "cardSplit":
        ({ pos, look, fov } = splitCam(s.who, e, aspect));
        break;
      case "cardStop": {
        const h = ctx.holdPos(t, s.card);
        // ganze Karte oben (ca. 11-49 % der Hoehe, unter "HOW TO STOP IT"), darunter die Antwort-Zeilen
        const fv = 30, hf = 0.88 / lerp(0.37, 0.39, e);
        const d = hf / (2 * tanH(fv));
        look = h.clone().add(V(0, -0.2 * hf, 0));
        pos = h.clone().add(V(0, 0, d)).add(V(0, -0.2 * hf, 0));
        fov = fv;
        break;
      }
      case "top":
        // senkrecht von oben (unter der Lampe): von den Figuren sieht man nur Scheitel/Hut und Haende, keine Gesichter
        // (~79 Grad, nicht ganz senkrecht: sonst kippt das Bild; Drift nur in der Tiefe)
        pos = V(0, 2.6, lerp(0.42, 0.36, e));
        look = V(0, 0, -0.1);
        fov = 50;
        break;
      case "result":
        // Rueckfahrt; Kamera hoch genug, dass der Tisch das untere Drittel fuellt
        ({ pos, look, fov } = twoShot(lerp(3.0, 3.3, e), 38, 2.3, 0.55, 0, e));
        break;
      case "cta":
        ({ pos, look, fov } = twoShot(lerp(3.1, 2.95, e), 38, 2.5, 0.52, 0.08, e));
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
    p.pos.x += fbm(t * 0.25) * 0.009;
    p.pos.y += fbm(t * 0.2 + 4) * 0.007;
    // Ergebnis: gedaempfter Stoss
    SPEC.lines.forEach((l) => {
      if (l.head !== "result") return;
      const d = t - l.start - 0.35;
      if (d > 0 && d < 1.0) { const a = 0.014 * Math.exp(-d * 5); p.pos.x += Math.sin(d * 30) * a; p.pos.y += Math.cos(d * 24) * a * 0.6; }
    });
    return p;
  }

  return { pose, camPos: (t) => pose(t).pos };
}
