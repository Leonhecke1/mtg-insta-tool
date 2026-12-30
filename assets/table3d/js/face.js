// Gesicht als Canvas-Textur auf einer Kugelkappe vor dem Kopf (Augen, Brauen, Mund, Wangen).
// Wird je Bild neu gezeichnet, nur wenn sich der Zustand geaendert hat.
import * as THREE from "three";

export const FACE = {
  size: 512,
  phiLen: 1.75,
  thetaStart: 0.78,
  thetaLen: 1.5,
};
/** Kanvas-Koordinaten eines Punkts auf der Kugel (phi um die Hochachse ab +z, theta ab oben) */
export const faceXY = (dPhi, theta) => [FACE.size * (0.5 + dPhi / FACE.phiLen), (FACE.size * (theta - FACE.thetaStart)) / FACE.thetaLen];

const EYE_Y = 1.62, EYE_DPHI = 0.37, MOUTH_Y = 2.03, BROW_Y = 1.3;
export const EYE_POS = { dPhi: EYE_DPHI, theta: EYE_Y };

const INK = "#2a1820";

export function makeFace(cfg) {
  const c = document.createElement("canvas");
  c.width = c.height = FACE.size;
  const g = c.getContext("2d");
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  // keine Mipmaps: die Textur wird fast jedes Bild neu hochgeladen
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  let last = "";

  function eye(cx, cy, side, s) {
    const w = 84, h = 112;
    const o = 1 - s.blink;
    const happy = s.happy;
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    if (happy > 0.5) {
      // ^ ^ (froehliche geschlossene Augen)
      g.strokeStyle = INK;
      g.lineWidth = 11;
      g.beginPath();
      g.moveTo(cx - w * 0.45, cy + 12);
      g.quadraticCurveTo(cx, cy - h * 0.42, cx + w * 0.45, cy + 12);
      g.stroke();
      g.restore();
      return;
    }
    if (o < 0.14) {
      g.strokeStyle = INK;
      g.lineWidth = 10;
      g.beginPath();
      g.moveTo(cx - w * 0.5, cy + h * 0.12);
      g.quadraticCurveTo(cx, cy + h * 0.32, cx + w * 0.5, cy + h * 0.12);
      g.stroke();
      // Wimper aussen
      g.beginPath();
      g.moveTo(cx + side * w * 0.5, cy + h * 0.12);
      g.lineTo(cx + side * w * 0.66, cy + h * 0.02);
      g.stroke();
      g.restore();
      return;
    }
    const ry = (h / 2) * o, cyy = cy + (h / 2) * (1 - o) * 0.9;
    const wide = 1 + s.surprise * 0.08;
    g.beginPath();
    g.ellipse(cx, cyy, (w / 2) * wide, ry * wide, 0, 0, Math.PI * 2);
    g.fillStyle = "#fffaf4";
    g.fill();
    g.save();
    g.clip();
    // Iris + Pupille, folgen dem Blick
    const ix = cx + s.look[0] * w * 0.2, iy = cy + 4 + s.look[1] * h * 0.12;
    const ir = w * 0.43 * (1 - s.surprise * 0.12);
    const gr = g.createLinearGradient(0, iy - ir, 0, iy + ir);
    gr.addColorStop(0, cfg.irisDark);
    gr.addColorStop(0.55, cfg.iris);
    gr.addColorStop(1, cfg.irisLight);
    g.fillStyle = gr;
    g.beginPath();
    g.ellipse(ix, iy, ir, ir * 1.18, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#1a0f16";
    g.beginPath();
    g.ellipse(ix, iy + 2, ir * 0.45, ir * 0.58, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "rgba(255,255,255,.95)";
    g.beginPath();
    g.ellipse(ix - ir * 0.38, iy - ir * 0.45, ir * 0.3, ir * 0.36, -0.4, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.arc(ix + ir * 0.4, iy + ir * 0.5, ir * 0.13, 0, Math.PI * 2);
    g.fill();
    // Schatten des Oberlids
    g.fillStyle = "rgba(60,20,40,.22)";
    g.fillRect(cx - w, cyy - ry - 4, w * 2, ry * 0.42);
    g.restore();
    // Oberlid (dicke Linie) + Wimper aussen, Unterlid duenn
    g.strokeStyle = INK;
    g.lineWidth = 11;
    g.beginPath();
    g.ellipse(cx, cyy, (w / 2) * wide + 1, ry * wide + 1, 0, Math.PI * 1.06, Math.PI * 1.94);
    g.stroke();
    g.beginPath();
    const ex = cx + side * (w / 2) * wide * 0.96, ey = cyy - ry * 0.28;
    g.moveTo(ex, ey);
    g.lineTo(ex + side * 18, ey - 14);
    g.stroke();
    g.lineWidth = 4;
    g.beginPath();
    g.ellipse(cx, cyy, (w / 2) * wide, ry * wide, 0, Math.PI * 0.25, Math.PI * 0.75);
    g.stroke();
    g.restore();
  }

  function mouth(cx, cy, s) {
    const m = s.mouth;
    const W = 46 + 36 * m.wide - 26 * m.round;
    const H = 2 + 58 * m.open;
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = INK;
    if (H < 8) {
      g.lineWidth = 7;
      g.beginPath();
      const sm = s.smile * 14;
      g.moveTo(cx - W / 2, cy - sm * 0.25);
      g.quadraticCurveTo(cx, cy + sm, cx + W / 2, cy - sm * 0.25);
      g.stroke();
      g.restore();
      return;
    }
    const path = () => {
      g.beginPath();
      if (m.round > 0.55) {
        g.ellipse(cx, cy + H * 0.35, W / 2, H / 2 + 3, 0, 0, Math.PI * 2);
      } else {
        const top = cy - H * 0.12 - s.smile * 4, sm = s.smile * 6;
        g.moveTo(cx - W / 2, cy - sm);
        g.quadraticCurveTo(cx, top - 4, cx + W / 2, cy - sm);
        g.quadraticCurveTo(cx + W * 0.42, cy + H * 1.05, cx, cy + H * 1.02);
        g.quadraticCurveTo(cx - W * 0.42, cy + H * 1.05, cx - W / 2, cy - sm);
        g.closePath();
      }
    };
    path();
    g.fillStyle = "#6a1a2c";
    g.fill();
    g.save();
    g.clip();
    // Zunge
    g.fillStyle = "#e46a7c";
    g.beginPath();
    g.ellipse(cx, cy + H * 1.0, W * 0.34, H * 0.45, 0, 0, Math.PI * 2);
    g.fill();
    // obere Zaehne bei breiten Formen
    if (m.wide > 0.45 && m.round < 0.5) {
      g.fillStyle = "#fff";
      g.fillRect(cx - W / 2, cy - H, W, H * 0.98 * Math.min(1, 0.3 + m.wide * 0.2));
    }
    g.restore();
    path();
    g.lineWidth = 6;
    g.stroke();
    g.restore();
  }

  function brow(cx, cy, side, s) {
    const lift = s.brow * 16, tilt = s.brow * side * 5 - s.frown * side * 10;
    g.save();
    g.strokeStyle = cfg.brow;
    g.lineWidth = 12;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(cx - side * 30, cy - lift + tilt + s.frown * 8);
    g.quadraticCurveTo(cx, cy - lift - 10, cx + side * 34, cy - lift - tilt + 4);
    g.stroke();
    g.restore();
  }

  function draw(s) {
    const key = JSON.stringify([s.blink.toFixed(2), s.look.map((x) => x.toFixed(2)), s.mouth.open.toFixed(2), s.mouth.wide.toFixed(2), s.mouth.round.toFixed(2), s.smile.toFixed(2), s.brow.toFixed(2), s.frown.toFixed(2), s.happy > 0.5, s.surprise.toFixed(2)]);
    if (key === last) return;
    last = key;
    const S = FACE.size;
    g.clearRect(0, 0, S, S);
    // Wangen
    const [lx, ly] = faceXY(-0.6, 1.88), [rx] = faceXY(0.6, 1.88);
    for (const x of [lx, rx]) {
      const gr = g.createRadialGradient(x, ly, 2, x, ly, 46);
      gr.addColorStop(0, cfg.blush);
      gr.addColorStop(1, "rgba(255,120,120,0)");
      g.fillStyle = gr;
      g.beginPath();
      g.ellipse(x, ly, 50, 32, 0, 0, Math.PI * 2);
      g.fill();
      if (cfg.freckles) {
        g.fillStyle = "rgba(160,80,50,.55)";
        for (let k = 0; k < 4; k++) { g.beginPath(); g.arc(x - 18 + k * 12, ly - 4 + (k % 2) * 8, 3.2, 0, Math.PI * 2); g.fill(); }
      }
    }
    for (const side of [-1, 1]) {
      const [ex, ey] = faceXY(side * EYE_DPHI, EYE_Y);
      eye(ex, ey, side, s);
      const [bx, by] = faceXY(side * (EYE_DPHI + 0.02), BROW_Y);
      brow(bx, by, side, s);
    }
    const [mx, my] = faceXY(0, MOUTH_Y);
    mouth(mx, my, s);
    tex.needsUpdate = true;
  }

  return { tex, draw, canvas: c };
}

/** Rhubarb-Mundformen -> Parameter (open, wide, round) */
export const VISEME = {
  X: { open: 0.0, wide: 0.35, round: 0.0 },
  A: { open: 0.0, wide: 0.25, round: 0.0 },
  B: { open: 0.22, wide: 0.85, round: 0.0 },
  C: { open: 0.42, wide: 0.8, round: 0.0 },
  D: { open: 0.85, wide: 0.6, round: 0.0 },
  E: { open: 0.5, wide: 0.15, round: 0.75 },
  F: { open: 0.22, wide: 0.0, round: 1.0 },
  G: { open: 0.18, wide: 0.75, round: 0.0 },
  H: { open: 0.6, wide: 0.55, round: 0.1 },
};
