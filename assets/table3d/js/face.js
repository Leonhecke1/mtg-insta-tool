// Gesicht als Canvas-Textur auf einer Kappe vor dem Kopf (Augen mit Lidern, Brauen, Mund,
// Wangen, Sommersprossen). Ausdruck kommt als stetige Parameter (Brauen je Seite, Ober-/Unterlid,
// Laecheln, Schmunzeln, Freude, Ueberraschung) und wird nur neu gezeichnet, wenn er sich aendert.
import * as THREE from "three";

export const FACE = {
  size: 512,
  phiLen: 1.75,
  thetaStart: 0.78,
  thetaLen: 1.5,
};
/** Kanvas-Koordinaten eines Punkts auf der Kugel (phi um die Hochachse ab +z, theta ab oben) */
export const faceXY = (dPhi, theta) => [FACE.size * (0.5 + dPhi / FACE.phiLen), (FACE.size * (theta - FACE.thetaStart)) / FACE.thetaLen];

const EYE_Y = 1.64, EYE_DPHI = 0.36, MOUTH_Y = 2.05, BROW_Y = 1.345;
export const EYE_POS = { dPhi: EYE_DPHI, theta: EYE_Y };

const INK = "#2a1820";
const lerp = (a, b, k) => a + (b - a) * k;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sm = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };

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
  const W = cfg.eyeW ?? 98, H = cfg.eyeH ?? 116;

  /** Augenumriss: oben flacher Bogen, unten runder; (x0..x1, top..bot) */
  function eyePath(cx, cy, w, h, side) {
    const x0 = cx - w / 2, x1 = cx + w / 2, top = cy - h / 2, bot = cy + h / 2;
    // aeussere Ecke etwas hoeher (wacher, freundlicher Blick)
    const yo = cy - h * 0.06, yi = cy + h * 0.02;
    const xl = side < 0 ? x0 : x1, xr = side < 0 ? x1 : x0; // xl = aussen
    g.beginPath();
    g.moveTo(xl, yo);
    g.bezierCurveTo(xl, top - h * 0.02, xr, top - h * 0.08, xr, yi);
    g.bezierCurveTo(xr, bot + h * 0.1, xl, bot + h * 0.06, xl, yo);
    g.closePath();
  }
  /** y der Oberlid-Kante bei x (0 = offen, 1 = zu) */
  const lidY = (cx, cy, w, h, x, k, flat) => {
    const u = (x - cx) / (w / 2);
    const arc = (1 - u * u) * h * 0.52;
    const open = cy - h * 0.5 + (h * 0.52 - arc) * 0.75;
    const closed = cy + h * 0.2 + (1 - u * u) * h * 0.06;
    const y = lerp(open, closed, k);
    // flaches (gelangweilt/schmunzelnd) Lid: gerade Kante
    return lerp(y, lerp(cy - h * 0.5, closed, k) + h * 0.04, flat * k);
  };

  function eye(cx, cy, side, s) {
    const wide = 1 + s.surprise * 0.07;
    const w = W * wide, h = H * wide;
    const lid = clamp01(Math.max(s.lidTop, 0) + s.blink * (1 - Math.max(s.lidTop, 0)));
    const lidRaise = Math.max(0, -s.lidTop); // weit aufgerissen
    const bot = clamp01(s.lidBot);
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    // Freude: ^ ^
    if (s.joy > 0.5) {
      g.strokeStyle = INK;
      g.lineWidth = 12;
      g.beginPath();
      g.moveTo(cx - w * 0.44, cy + 14);
      g.quadraticCurveTo(cx, cy - h * 0.4, cx + w * 0.44, cy + 14);
      g.stroke();
      g.lineWidth = 7;
      g.beginPath();
      g.moveTo(cx + side * w * 0.44, cy + 14);
      g.lineTo(cx + side * w * 0.6, cy + 2);
      g.stroke();
      g.restore();
      return;
    }
    // zu (Blinzeln): Wimpernbogen nach unten
    if (lid > 0.9) {
      g.strokeStyle = INK;
      g.lineWidth = 10;
      const y = cy + h * 0.18;
      g.beginPath();
      g.moveTo(cx - w * 0.5, y - 4);
      g.quadraticCurveTo(cx, y + h * 0.16, cx + w * 0.5, y - 4);
      g.stroke();
      g.lineWidth = 7;
      g.beginPath();
      g.moveTo(cx + side * w * 0.5, y - 4);
      g.lineTo(cx + side * w * 0.66, y - 14);
      g.stroke();
      g.restore();
      return;
    }
    const flat = clamp01(s.lidFlat ?? 0);
    const lidAt = (x) => lidY(cx, cy, w, h, x, lid, flat) - lidRaise * h * 0.06;
    const botAt = (x) => { const u = (x - cx) / (w / 2); return cy + h * 0.55 - bot * h * 0.42 * (1 - 0.5 * u * u); };
    // sichtbarer Bereich: Augenform, unter dem Oberlid, ueber dem Unterlid
    g.save();
    eyePath(cx, cy, w, h, side);
    g.clip();
    g.beginPath();
    g.moveTo(cx - w, cy + h);
    for (let k = 0; k <= 12; k++) { const x = cx - w / 2 - 6 + ((w + 12) * k) / 12; g.lineTo(x, lidAt(x)); }
    g.lineTo(cx + w, cy + h);
    g.closePath();
    g.clip();
    g.beginPath();
    g.moveTo(cx - w, cy - h);
    for (let k = 0; k <= 12; k++) { const x = cx - w / 2 - 6 + ((w + 12) * k) / 12; g.lineTo(x, botAt(x)); }
    g.lineTo(cx + w, cy - h);
    g.closePath();
    g.clip();
    // Augenweiss mit Lidschatten oben
    const wg = g.createLinearGradient(0, cy - h / 2, 0, cy + h / 2);
    wg.addColorStop(0, "#d9cfe0");
    wg.addColorStop(0.3, "#fffaf6");
    wg.addColorStop(1, "#fffaf6");
    g.fillStyle = wg;
    g.fillRect(cx - w, cy - h, w * 2, h * 2);
    // Iris + Pupille folgen dem Blick
    const ix = cx + s.look[0] * w * 0.17, iy = cy + 6 + s.look[1] * h * 0.1;
    const ir = w * 0.4 * (1 - s.surprise * 0.1);
    const iry = ir * 1.16;
    const gr = g.createLinearGradient(0, iy - iry, 0, iy + iry);
    gr.addColorStop(0, cfg.irisDark);
    gr.addColorStop(0.45, cfg.iris);
    gr.addColorStop(1, cfg.irisLight);
    g.fillStyle = gr;
    g.beginPath();
    g.ellipse(ix, iy, ir, iry, 0, 0, Math.PI * 2);
    g.fill();
    // heller Halbmond unten in der Iris
    const cg = g.createRadialGradient(ix, iy + iry * 0.55, 2, ix, iy + iry * 0.55, ir * 0.9);
    cg.addColorStop(0, cfg.irisGlow ?? "rgba(255,255,255,.45)");
    cg.addColorStop(1, "rgba(255,255,255,0)");
    g.fillStyle = cg;
    g.beginPath();
    g.ellipse(ix, iy, ir, iry, 0, 0, Math.PI * 2);
    g.fill();
    // dunkler Irisrand
    g.strokeStyle = cfg.irisDark;
    g.lineWidth = 4;
    g.beginPath();
    g.ellipse(ix, iy, ir - 2, iry - 2, 0, 0, Math.PI * 2);
    g.stroke();
    // Pupille
    const pr = ir * (0.42 - s.surprise * 0.1);
    g.fillStyle = "#170c14";
    g.beginPath();
    g.ellipse(ix, iy + 3, pr, pr * 1.28, 0, 0, Math.PI * 2);
    g.fill();
    // Glanzlichter (Licht von oben links, in beiden Augen gleich)
    g.fillStyle = "rgba(255,255,255,.97)";
    g.beginPath();
    g.ellipse(ix - ir * 0.36, iy - iry * 0.42, ir * 0.3, ir * 0.36, -0.5, 0, Math.PI * 2);
    g.fill();
    g.beginPath();
    g.arc(ix + ir * 0.42, iy + iry * 0.38, ir * 0.12, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "rgba(255,255,255,.6)";
    g.beginPath();
    g.arc(ix + ir * 0.1, iy - iry * 0.62, ir * 0.07, 0, Math.PI * 2);
    g.fill();
    // Schatten unter dem Oberlid
    g.strokeStyle = "rgba(70,30,60,.28)";
    g.lineWidth = 16;
    g.beginPath();
    for (let k = 0; k <= 12; k++) { const x = cx - w / 2 + (w * k) / 12, y = lidAt(x) + 7; k ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke();
    g.restore();

    // Oberlid: dicker Wimpernstrich entlang der Lidkante (innerhalb der Augenform), aussen Wimpern
    g.strokeStyle = INK;
    g.fillStyle = INK;
    const xs = [], ys = [];
    for (let k = 0; k <= 14; k++) {
      const x = cx - w / 2 + 2 + ((w - 4) * k) / 14;
      xs.push(x);
      // Lidkante, aber nicht ueber den Augenumriss hinaus nach oben
      const u = (x - cx) / (w / 2);
      const outline = cy - h * 0.5 * Math.sqrt(Math.max(0, 1 - u * u)) - h * 0.02;
      ys.push(Math.max(lidAt(x), outline));
    }
    g.lineWidth = 9;
    g.beginPath();
    xs.forEach((x, k) => (k ? g.lineTo(x, ys[k]) : g.moveTo(x, ys[k])));
    g.stroke();
    // dickerer aeusserer Teil + zwei Wimpern
    const ko = side < 0 ? 0 : xs.length - 1, ki = side < 0 ? 4 : xs.length - 5;
    g.lineWidth = 13;
    g.beginPath();
    g.moveTo(xs[ki], ys[ki]);
    for (let k = ki; side < 0 ? k >= ko : k <= ko; k += side < 0 ? -1 : 1) g.lineTo(xs[k], ys[k]);
    g.stroke();
    const ex = xs[ko], ey = ys[ko];
    g.beginPath();
    g.moveTo(ex - side * 6, ey - 5);
    g.quadraticCurveTo(ex + side * 12, ey - 8, ex + side * 22, ey - 20);
    g.quadraticCurveTo(ex + side * 10, ey + 2, ex - side * 2, ey + 6);
    g.closePath();
    g.fill();
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(ex - side * 6, ey - 2);
    g.quadraticCurveTo(ex + side * 6, ey - 12, ex + side * 12, ey - 24);
    g.stroke();
    // Unterlid: kurzer, duenner Strich aussen
    g.lineWidth = 4;
    g.strokeStyle = "rgba(42,24,32,.75)";
    g.beginPath();
    const by0 = botAt(cx + side * w * 0.05), by1 = botAt(cx + side * w * 0.42);
    g.moveTo(cx + side * w * 0.05, Math.min(by0, cy + h * 0.52) + 1);
    g.quadraticCurveTo(cx + side * w * 0.3, Math.min(by1, cy + h * 0.5) + 3, cx + side * w * 0.46, Math.min(by1, cy + h * 0.3));
    g.stroke();
    g.restore();
  }

  function mouth(cx, cy, s) {
    const m = s.mouth;
    const Wm = 42 + 34 * m.wide - 22 * m.round;
    const Hm = 2 + 56 * m.open;
    const smk = s.smirk ?? 0; // >0: rechter Mundwinkel hoch
    const off = (s.mouthSide ?? 0) * 10 + smk * 5;
    const x0 = cx + off;
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = INK;
    if (Hm < 8) {
      const smile = s.smile * 14;
      const yl = cy - smile * 0.3 - smk * -2, yr = cy - smile * 0.3 - smk * 9;
      g.lineWidth = 6.5;
      g.beginPath();
      g.moveTo(x0 - Wm / 2, yl);
      g.bezierCurveTo(x0 - Wm * 0.2, cy + smile * 0.75, x0 + Wm * 0.2, cy + smile * 0.75 - smk * 3, x0 + Wm / 2, yr);
      g.stroke();
      // kleine Grube in den Mundwinkeln beim Laecheln
      if (s.smile > 0.55 || smk > 0.3) {
        g.lineWidth = 4;
        const k = clamp01((s.smile - 0.55) * 3) + clamp01(smk * 2);
        g.globalAlpha = Math.min(1, k);
        g.beginPath();
        g.moveTo(x0 + Wm / 2 - 2, yr + 4);
        g.lineTo(x0 + Wm / 2 + 6, yr - 3);
        if (smk < 0.3) { g.moveTo(x0 - Wm / 2 + 2, yl + 4); g.lineTo(x0 - Wm / 2 - 6, yl - 3); }
        g.stroke();
        g.globalAlpha = 1;
      }
      g.restore();
      return;
    }
    const lift = s.smile * 7;
    const path = () => {
      g.beginPath();
      if (m.round > 0.55) {
        g.ellipse(x0, cy + Hm * 0.32, Wm / 2, Hm / 2 + 3, 0, 0, Math.PI * 2);
      } else {
        const top = cy - Hm * 0.1 - lift * 0.5;
        const yl = cy - lift, yr = cy - lift - smk * 6;
        g.moveTo(x0 - Wm / 2, yl);
        g.quadraticCurveTo(x0, top - 3, x0 + Wm / 2, yr);
        g.quadraticCurveTo(x0 + Wm * 0.4, cy + Hm * 1.05, x0, cy + Hm);
        g.quadraticCurveTo(x0 - Wm * 0.4, cy + Hm * 1.05, x0 - Wm / 2, yl);
        g.closePath();
      }
    };
    path();
    g.fillStyle = "#5e1528";
    g.fill();
    g.save();
    g.clip();
    // Zunge
    g.fillStyle = "#e56a7d";
    g.beginPath();
    g.ellipse(x0, cy + Hm * 1.02, Wm * 0.36, Hm * 0.48, 0, 0, Math.PI * 2);
    g.fill();
    // obere Zaehne bei breiten Formen
    if (m.wide > 0.45 && m.round < 0.5) {
      g.fillStyle = "#fffdf8";
      g.fillRect(x0 - Wm / 2, cy - Hm, Wm, Hm * 0.98 * Math.min(1, 0.32 + m.wide * 0.2));
    }
    g.restore();
    path();
    g.lineWidth = 5.5;
    g.stroke();
    g.restore();
  }

  /** Braue als spitz zulaufende Flaeche; up = heben, inner = innere Ecke heben (+) / senken (-) */
  function brow(cx, cy, side, up, inner) {
    const lift = up * 20;
    const xi = cx - side * 34, xo = cx + side * 38;
    const yi = cy - lift - inner * 14 + 4, yo = cy - lift * 0.8 + 6 + inner * 4;
    const ym = cy - lift - 12 - inner * 3;
    const xm = (xi + xo) / 2 + side * 4;
    g.save();
    g.fillStyle = cfg.brow;
    g.beginPath();
    // Oberkante
    g.moveTo(xi, yi - 6);
    g.quadraticCurveTo(xm, ym - 6, xo, yo - 1);
    // Spitze aussen, Unterkante zurueck
    g.quadraticCurveTo(xm, ym + 5, xi, yi + 6);
    g.quadraticCurveTo(xi - side * 5, yi, xi, yi - 6);
    g.closePath();
    g.fill();
    g.restore();
  }

  const freckles = [];
  if (cfg.freckles) {
    // feste Lagen auf Wangen und Nasenruecken (deterministisch)
    const pts = [[-0.5, 1.84], [-0.45, 1.9], [-0.56, 1.92], [-0.4, 1.86], [-0.5, 1.97], [-0.62, 1.86], [-0.16, 1.8], [-0.1, 1.84]];
    pts.forEach(([p, t2], k) => { freckles.push(faceXY(p, t2).concat(2.4 + (k % 3) * 0.6)); freckles.push(faceXY(-p, t2 + (k % 2) * 0.012).concat(2.4 + ((k + 1) % 3) * 0.6)); });
  }

  function draw(s) {
    const r2 = (x) => Math.round(x * 50) / 50;
    const key = [s.blink, s.look[0], s.look[1], s.mouth.open, s.mouth.wide, s.mouth.round, s.smile, s.smirk, s.brow[0], s.brow[1], s.browIn[0], s.browIn[1], s.lidTop, s.lidBot, s.lidFlat, s.joy > 0.5 ? 1 : 0, s.surprise, s.blush, s.mouthSide].map((x) => r2(x ?? 0)).join(",");
    if (key === last) return;
    last = key;
    const S = FACE.size;
    g.clearRect(0, 0, S, S);
    // Wangen
    const [lx, ly] = faceXY(-0.56, 1.9), [rx] = faceXY(0.56, 1.9);
    const bk = 0.75 + 0.5 * (s.blush ?? 0);
    for (const x of [lx, rx]) {
      const gr = g.createRadialGradient(x, ly, 2, x, ly, 48);
      gr.addColorStop(0, cfg.blush);
      gr.addColorStop(1, "rgba(255,120,120,0)");
      g.globalAlpha = Math.min(1, bk);
      g.fillStyle = gr;
      g.beginPath();
      g.ellipse(x, ly, 52, 30, 0, 0, Math.PI * 2);
      g.fill();
      g.globalAlpha = 1;
      // kleine Glanzstriche auf der Wange
      g.strokeStyle = "rgba(255,255,255,.55)";
      g.lineWidth = 3;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(x - 14, ly - 6);
      g.lineTo(x - 8, ly + 2);
      g.moveTo(x - 4, ly - 6);
      g.lineTo(x + 2, ly + 2);
      g.stroke();
    }
    if (freckles.length) {
      g.fillStyle = "rgba(170,85,55,.6)";
      for (const [x, y, r] of freckles) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
    }
    for (const side of [-1, 1]) {
      const k = side < 0 ? 0 : 1;
      const [ex, ey] = faceXY(side * EYE_DPHI, EYE_Y);
      eye(ex, ey, side, s);
      const [bx, by] = faceXY(side * (EYE_DPHI + 0.015), BROW_Y);
      brow(bx, by, side, s.brow[k], s.browIn[k]);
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
  B: { open: 0.2, wide: 0.8, round: 0.0 },
  C: { open: 0.38, wide: 0.75, round: 0.0 },
  D: { open: 0.75, wide: 0.6, round: 0.0 },
  E: { open: 0.45, wide: 0.15, round: 0.75 },
  F: { open: 0.2, wide: 0.0, round: 1.0 },
  G: { open: 0.16, wide: 0.7, round: 0.0 },
  H: { open: 0.55, wide: 0.55, round: 0.1 },
};
