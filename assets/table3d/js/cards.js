// 3D-Karten (63x88, abgerundete Ecken, leichte Dicke, Klarlack-Glanz), eigene Rueckseite.
// Choreografie: von Arlos Stapel ausgeteilt, landen offen auf der Matte; die besprochene Karte
// hebt ab und dreht sich zur Kamera; Textmarker (detailKit-Zeilen) glimmen auf der Kartentextur.
import * as THREE from "three";
import { clamp01, lerp, easeInOut, easeOut, easeOutBack, springOut, smooth01, hash } from "./util.js";
import { SPLIT, splitCam, screenPoint } from "./camrig.js";
import { glowTex } from "./characters.js";

export const CARD_W = 0.63, CARD_H = 0.88, CARD_T = 0.008;
export const HOLD = new THREE.Vector3(0, 0.98, -0.02);
export const DECK_POS = new THREE.Vector3(1.12, 0, -0.86);

function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2); s.absarc(w / 2 - r, -h / 2 + r, r, -Math.PI / 2, 0);
  s.lineTo(w / 2, h / 2 - r); s.absarc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2);
  s.lineTo(-w / 2 + r, h / 2); s.absarc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI);
  s.lineTo(-w / 2, -h / 2 + r); s.absarc(-w / 2 + r, -h / 2 + r, r, Math.PI, Math.PI * 1.5);
  return s;
}

function faceGeo(shape, flip) {
  const g = new THREE.ShapeGeometry(shape, 5);
  const uv = g.attributes.uv, p = g.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (flip ? -1 : 1) * p.getX(i) / CARD_W + 0.5, p.getY(i) / CARD_H + 0.5);
  if (flip) g.rotateY(Math.PI);
  g.translate(0, 0, flip ? -CARD_T / 2 : CARD_T / 2);
  return g;
}

function backTexture() {
  const c = document.createElement("canvas");
  c.width = 512; c.height = 716;
  const g = c.getContext("2d");
  const W = c.width, H = c.height;
  g.fillStyle = "#1f1830"; g.fillRect(0, 0, W, H);
  const gr = g.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, H * 0.6);
  gr.addColorStop(0, "#5a3a7a"); gr.addColorStop(1, "#24183a");
  g.fillStyle = gr; g.fillRect(22, 22, W - 44, H - 44);
  g.strokeStyle = "#d8b25a"; g.lineWidth = 10; g.strokeRect(34, 34, W - 68, H - 68);
  g.lineWidth = 3; g.strokeRect(50, 50, W - 100, H - 100);
  // eigenes Emblem: Fuenfeck mit fuenf Farbpunkten
  const cx = W / 2, cy = H / 2, R = 130;
  g.beginPath();
  for (let k = 0; k <= 5; k++) { const a = -Math.PI / 2 + (k * 2 * Math.PI) / 5; k ? g.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R) : g.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); }
  g.strokeStyle = "#d8b25a"; g.lineWidth = 8; g.stroke();
  ["#F8E7B9", "#B3CEEA", "#A69F9D", "#EB9F82", "#C4D3CA"].forEach((col, k) => {
    const a = -Math.PI / 2 + (k * 2 * Math.PI) / 5;
    g.fillStyle = col; g.beginPath(); g.arc(cx + Math.cos(a) * R, cy + Math.sin(a) * R, 30, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#2a1d3a"; g.lineWidth = 5; g.stroke();
  });
  g.fillStyle = "#d8b25a"; g.beginPath(); g.arc(cx, cy, 26, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export async function buildCards(scene, ctx) {
  const { SPEC, TL } = ctx;
  const L = SPEC.lines;
  const n = SPEC.cards.length;
  const shape = roundedRect(CARD_W, CARD_H, 0.032);
  const gFront = faceGeo(shape, false), gBack = faceGeo(shape, true);
  const gEdge = new THREE.ExtrudeGeometry(shape, { depth: CARD_T, bevelEnabled: false, curveSegments: 5 });
  gEdge.translate(0, 0, -CARD_T / 2);
  const edgeMat = new THREE.MeshStandardMaterial({ color: "#151018", roughness: 0.6 });
  const noCap = new THREE.MeshBasicMaterial({ visible: false });
  const backTex = backTexture();
  // Phong statt Physical: Glanz wie Klarlack, aber deutlich billiger in Software-GL
  const backMat = new THREE.MeshPhongMaterial({ map: backTex, specular: "#3a3a3a", shininess: 40 });

  // Kartenplaetze auf der Matte
  const fin = new Set(SPEC.finCards || []);
  const nb = n - fin.size;
  const two = nb >= 5;
  const gap = two ? 0.72 : nb <= 3 ? 0.74 : 0.64;
  const rowZ = two ? -0.56 : fin.size ? -0.38 : -0.2;
  const backN = two ? Math.ceil(nb / 2) : nb;
  const frontM = nb - backN + (fin.size ? 1 : 0);
  let bi = 0;
  const slots = SPEC.cards.map((_, i) => {
    // zwei Reihen: Finisher quer rechts in der vorderen Reihe (weiter vorn laege er unter der Sprechblase)
    if (fin.has(i)) return two ? new THREE.Vector3(((frontM - 1) / 2) * gap + 0.02, 0.014, rowZ + 0.98) : new THREE.Vector3(0.04, 0.014, 0.3);
    const k = bi++;
    if (k < backN) return new THREE.Vector3((k - (backN - 1) / 2) * gap, 0.006 + i * 0.0005, rowZ + (k % 2) * 0.03);
    const j = k - backN;
    return new THREE.Vector3((j - (frontM - 1) / 2) * gap - (fin.size ? 0.06 : 0), 0.006 + i * 0.0005, rowZ + 0.98 + (j % 2) * 0.03);
  });
  // Stapel bei zwei Reihen weiter nach rechts (sonst stoesst er an die aeussere Karte der hinteren Reihe)
  const deckPos = two ? new THREE.Vector3(1.4, 0, -0.86) : DECK_POS.clone();
  const slotYaw = SPEC.cards.map((_, i) => (fin.has(i) ? Math.PI / 2 + 0.05 : (hash(i * 5.3) - 0.5) * 0.12));
  const FLAT = (yaw) => new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, yaw, "XYZ"));

  const cards = [];
  for (let i = 0; i < n; i++) {
    const img = await new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = SPEC.cards[i].src; });
    const cv = document.createElement("canvas");
    cv.width = img ? img.naturalWidth : 488; cv.height = img ? img.naturalHeight : 680;
    const g = cv.getContext("2d");
    const plain = () => {
      if (img) g.drawImage(img, 0, 0);
      else {
        g.fillStyle = "#2a2238"; g.fillRect(0, 0, cv.width, cv.height);
        g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
        // Name gemessen: in Zeilen umbrechen (max. 3) und die Schrift verkleinern, bis alles in 84 % der Breite passt
        const maxW = cv.width * 0.84, words = String(SPEC.cards[i].name || "").split(/\s+/);
        let size = 44, lines = [];
        for (; size >= 16; size -= 2) {
          g.font = "bold " + size + "px sans-serif";
          lines = [];
          let cur = "";
          for (const w of words) {
            const tryL = cur ? cur + " " + w : w;
            if (g.measureText(tryL).width <= maxW || !cur) cur = tryL;
            else { lines.push(cur); cur = w; }
          }
          if (cur) lines.push(cur);
          if (lines.length <= 3 && lines.every((l) => g.measureText(l).width <= maxW)) break;
        }
        const lh = size * 1.2;
        lines.forEach((l, k) => g.fillText(l, cv.width / 2, cv.height / 2 + (k - (lines.length - 1) / 2) * lh, maxW));
      }
    };
    plain();
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const front = new THREE.MeshPhongMaterial({ map: tex, specular: "#555555", shininess: 70, emissive: new THREE.Color("#ffffff"), emissiveMap: tex, emissiveIntensity: 0.0 });
    const grp = new THREE.Group();
    const mf = new THREE.Mesh(gFront, front), mb = new THREE.Mesh(gBack, backMat), me = new THREE.Mesh(gEdge, [noCap, edgeMat]);
    [mf, mb, me].forEach((m) => { m.castShadow = true; m.receiveShadow = true; grp.add(m); });
    scene.add(grp);
    // Leuchten unter der Karte (Loop-Schritte)
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(CARD_W * 1.9, CARD_H * 1.7), new THREE.MeshBasicMaterial({ map: glowTex(), color: SPEC.hi, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 }));
    glow.rotation.x = -Math.PI / 2;
    scene.add(glow);
    cards.push({ i, grp, tex, g, cv, img, plain, front, glow, geo: null, key: "" });
  }
  // Stapel bei Arlo
  const deck = new THREE.Group();
  const stack = new THREE.Mesh(new THREE.BoxGeometry(CARD_W, 0.06, CARD_H), [edgeMat, edgeMat, backMat, edgeMat, edgeMat, edgeMat]);
  stack.position.y = 0.03;
  stack.castShadow = stack.receiveShadow = true;
  deck.add(stack);
  deck.position.copy(deckPos);
  deck.rotation.y = -0.25;
  scene.add(deck);

  // Vorhang hinter der gehaltenen Karte: in Karten-Nahaufnahmen (ganze Karte mit Rand) dunkelt er die
  // Figuren dahinter ab, damit am Bildrand keine halben Gesichter ablenken. Weich am Rand (Verlauf).
  const bdTex = (() => {
    const cv = document.createElement("canvas"); cv.width = cv.height = 256;
    const g = cv.getContext("2d");
    const gr = g.createRadialGradient(128, 128, 40, 128, 128, 128);
    gr.addColorStop(0, "rgba(10,6,18,0.98)"); gr.addColorStop(0.8, "rgba(10,6,18,0.97)"); gr.addColorStop(1, "rgba(10,6,18,0)");
    g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
    const tx = new THREE.CanvasTexture(cv); tx.colorSpace = THREE.SRGBColorSpace; return tx;
  })();
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 4.2), new THREE.MeshBasicMaterial({ map: bdTex, transparent: true, depthWrite: false, opacity: 0 }));
  backdrop.renderOrder = 50; // nach Augen-Overlays der Figuren zeichnen (die sonst durchscheinen)
  scene.add(backdrop);
  // Schuerze unter der Karte, naeher an der Kamera: deckt die Tischvorderkante ab, die vor dem Vorhang liegt
  // (Oberkante liegt auf dem Sehstrahl knapp unter der Kartenunterkante, die Karte bleibt frei)
  const skirt = new THREE.Mesh(new THREE.PlaneGeometry(6, 3), new THREE.MeshBasicMaterial({ color: "#0a0612", transparent: true, depthWrite: false, opacity: 0 }));
  skirt.geometry.translate(0, -1.5, 0);
  skirt.renderOrder = 50;
  scene.add(skirt);
  /** 0..1: wie stark gerade eine Karten-Nahaufnahme (ganze Karte / Stop) laeuft - folgt den Kamera-Blenden */
  function closeW(t) {
    let v = 0, card = null;
    SPEC.shots.forEach((s, k) => {
      if (t < s.at) return;
      const on = s.kind === "cardFull" || s.kind === "cardText" || s.kind === "cardStop";
      const w = k === 0 ? 1 : easeInOut((t - s.at) / s.blend);
      v += ((on ? 1 : 0) - v) * w;
      if (on && w > 0) card = s.card;
    });
    return [v, card];
  }
  const deckTop = deckPos.clone().setY(0.065);

  // Textzeilen je Karte (OCR-Rechtecke aus detailKit.cardInfo, in Kartenbruchteilen)
  for (const c of cards) {
    const k = SPEC.cards[c.i];
    const marks = k.marks || [];
    c.geo = { ok: marks.flat().length > 0, marks, box: k.box, focus: k.focus, dark: k.dark };
  }

  const landAt = SPEC.cards.map((_, i) => { const p = SPEC.plays.find((x) => x.card === i); return p ? p.at : 0.3; });
  const popLines = L.map((l, k) => ({ l, k })).filter((x) => x.l.pop != null);

  function liftW(i, t) {
    let w = 0;
    for (const { l, k } of popLines) {
      if (l.pop !== i) continue;
      const prev = L[k - 1], next = L[k + 1];
      const prevOther = prev && prev.pop != null && prev.pop !== i;
      const a = l.start + (prevOther ? -0.25 : SPEC.POP3.LIFT_AT);
      const up = easeInOut((t - a) / (prevOther ? 0.85 : SPEC.POP3.LIFT_DUR));
      const end = l.start + l.dur;
      // folgt direkt eine andere Karte: frueher absenken, damit sich alte und neue Karte nicht stapeln
      const nextOther = next && next.pop != null && next.pop !== i;
      const down = next && next.pop === i ? 0 : easeInOut((t - (end - (nextOther ? 0.55 : 0.12))) / SPEC.POP3.RETURN);
      w = Math.max(w, up * (1 - down));
    }
    return w;
  }
  function glowW(i, t) {
    let w = 0;
    L.forEach((l) => {
      if (l.pop != null || !l.glow || !l.glow.includes(i)) return;
      w = Math.max(w, easeInOut((t - l.start) / 0.35) * easeInOut((l.start + l.dur - t) / 0.35));
    });
    return w;
  }
  /** Versatz der gehaltenen Karte in "cardSplit"-Einstellungen (weich mit der Kamera uebergeblendet):
   *  [x, y, z, yaw] - Karte nach unten und zur Seite der anderen Figur, leicht zur Kamera gedreht */
  const ASPECT = SPEC.W / SPEC.H;
  function splitTarget(s, t) {
    const sg = s.who === "A" ? -1 : 1;
    const e = smooth01(clamp01((t - s.at) / Math.max(0.5, s.dur)));
    const cam = splitCam(s.who, e, ASPECT);
    const p = screenPoint(cam, SPLIT.cardNdc[0] * sg, SPLIT.cardNdc[1], SPLIT.cardDist, ASPECT);
    const d = cam.pos.clone().sub(p);
    // Karte zur Kamera gedreht (Gier + Neigung), Vorderseite zeigt nach +z
    return [p.x - HOLD.x, p.y - HOLD.y, p.z - HOLD.z, Math.atan2(d.x, d.z), -Math.atan2(d.y, Math.hypot(d.x, d.z)) + 0.06];
  }
  function splitOff(t, i) {
    const v = [0, 0, 0, 0, 0];
    SPEC.shots.forEach((s, k) => {
      const st = s.cardAt ?? s.at; // bei verzoegertem Kamera-Schnitt beginnt die Karte frueher
      if (t < st) return;
      const tgt = s.kind === "cardSplit" && s.card === i ? splitTarget(s, t) : [0, 0, 0, 0, 0];
      // Karte gleitet immer (auch wenn die Kamera hart schneidet)
      const w = k === 0 ? 1 : easeInOut((t - st) / Math.max(0.95, s.blend));
      for (let j = 0; j < 5; j++) v[j] += (tgt[j] - v[j]) * w;
    });
    return v;
  }
  function holdQuat(t, i) {
    const o = splitOff(t, i);
    return new THREE.Quaternion().setFromEuler(new THREE.Euler(o[4] - 0.06 + Math.sin(t * 0.55 + i) * 0.015, o[3] + Math.sin(t * 0.42 + i * 2) * 0.03, Math.sin(t * 0.33 + i) * 0.01, "YXZ"));
  }
  function holdPos(t, i) {
    const o = splitOff(t, i);
    return HOLD.clone().add(new THREE.Vector3(o[0] + Math.sin(t * 0.4 + i) * 0.006, o[1] + Math.sin(t * 0.8 + i) * 0.008, o[2]));
  }

  /** Weltlage einer Karte zur Zeit t */
  function cardState(i, t) {
    const land = landAt[i];
    const fly0 = land - SPEC.DEAL_FLIGHT;
    const slot = slots[i], flat = FLAT(slotYaw[i]);
    let pos, quat, visible = true;
    if (t < fly0) { visible = false; pos = deckTop.clone(); quat = flat; }
    else if (t < land) {
      const k = clamp01((t - fly0) / SPEC.DEAL_FLIGHT), e = easeOut(k);
      pos = deckTop.clone().lerp(slot, e);
      pos.y += Math.sin(k * Math.PI) * 0.24;
      // umdrehen (verdeckt -> offen) und leicht drehen
      const flipQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, Math.PI * (1 - smooth01(k * 1.15)), slotYaw[i] + (1 - e) * 0.9, "XYZ"));
      quat = flipQ;
    } else {
      // Landung: kurzes Nachfedern
      const s = t - land;
      pos = slot.clone();
      pos.y += Math.max(0, Math.sin(Math.min(1, s / 0.32) * Math.PI)) * 0.012 * Math.exp(-s * 4);
      quat = flat;
      const gw = glowW(i, t);
      if (gw > 0) {
        const hop = Math.abs(Math.sin(gw * Math.PI * 0.5)) * 0.035 + Math.sin(t * 3.2) * 0.004 * gw;
        pos.y += hop;
        quat = quat.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12 * gw, 0, 0)));
      }
    }
    const w = liftW(i, t);
    if (w > 0) {
      const hp = holdPos(t, i), hq = holdQuat(t, i);
      const pw = easeInOut(w), rw = smooth01(w * 1.1);
      const p = pos.clone().lerp(hp, pw);
      p.y += Math.sin(w * Math.PI) * 0.12;
      p.z += Math.sin(w * Math.PI) * 0.12;
      pos = p;
      quat = quat.clone().slerp(hq, rw);
    }
    return { pos, quat, visible, lift: w, glow: glowW(i, t) };
  }

  // --- Textur-Effekte: Textmarker / How-to-stop-it ---
  function drawFx(c, t) {
    const i = TL.lineAt(t), l = L[i];
    let fx = null;
    if (l.pop === c.i) fx = { line: l, lt: t - l.start };
    else if (i > 0 && L[i - 1].pop === c.i && t - l.start < 0.8) fx = { line: L[i - 1], lt: t - L[i - 1].start };
    let key = "plain";
    let hl = 0, spot = 0, lock = 0;
    if (fx) {
      if (fx.line.stop) { lock = clamp01((fx.lt - SPEC.STOP3.LOCK + 0.35) / 0.35); key = "stop" + lock.toFixed(2); }
      else {
        const marks = c.geo && c.geo.ok ? c.geo.marks.flat() : [];
        hl = clamp01((fx.lt - SPEC.POP3.HL_AT) / SPEC.POP3.HL_DUR) * marks.length;
        spot = clamp01((fx.lt - SPEC.POP3.HL_AT + 0.2) / 0.5);
        key = "hl" + hl.toFixed(2) + spot.toFixed(2);
      }
    }
    if (key === c.key) return;
    c.key = key;
    const g = c.g, W = c.cv.width, H = c.cv.height;
    g.save();
    c.plain();
    if (key.startsWith("hl")) {
      const marks = c.geo.marks.flat();
      const y0 = Math.min(...marks.map((m) => m.y0)), y1 = Math.max(...marks.map((m) => m.y1));
      // Rest der Karte abdunkeln
      if (spot > 0) {
        g.fillStyle = `rgba(10,6,20,${0.42 * spot})`;
        g.beginPath();
        g.rect(0, 0, W, H);
        g.rect(W * 0.04, y0 * H - 6, W * 0.92, (y1 - y0) * H + 12);
        g.fill("evenodd");
      }
      marks.forEach((m, k) => {
        const q = easeOut(clamp01(hl - k));
        if (q <= 0) return;
        const x0 = m.x0 * W - 4, wq = (m.x1 - m.x0) * W * q + 8, yy = m.y0 * H, hh = (m.y1 - m.y0) * H;
        // heller Textkasten: Marker multiplizieren; dunkler: aufhellen (wie detailKit)
        g.globalCompositeOperation = c.geo.dark ? "screen" : "multiply";
        g.fillStyle = c.geo.dark ? "rgba(255,200,40,.55)" : "rgba(255,214,60,.85)";
        g.fillRect(x0, yy, wq, hh);
        g.globalCompositeOperation = "source-over";
        g.fillStyle = "rgba(255,190,40,.9)";
        g.fillRect(x0, yy + hh - 3, wq, 4);
      });
    } else if (key.startsWith("stop")) {
      const e = easeOutBack(lock, 0.7);
      g.fillStyle = `rgba(226,70,58,${0.28 * lock})`;
      g.fillRect(0, 0, W, H);
      if (fx.line.stop.crosshair && lock > 0) {
        const cx = W / 2, cy = H * 0.35, R = W * 0.3 * (1.6 - 0.6 * e);
        g.strokeStyle = `rgba(255,60,50,${lock})`;
        g.lineWidth = W * 0.03;
        g.shadowColor = "rgba(0,0,0,.5)"; g.shadowBlur = 12;
        g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.arc(cx, cy, W * 0.02, 0, Math.PI * 2); g.fillStyle = g.strokeStyle; g.fill();
        [[0, -1], [0, 1], [1, 0], [-1, 0]].forEach(([dx, dy]) => { g.beginPath(); g.moveTo(cx + dx * R * 0.55, cy + dy * R * 0.55); g.lineTo(cx + dx * R * 1.3, cy + dy * R * 1.3); g.stroke(); });
      }
      g.strokeStyle = `rgba(255,80,70,${lock})`;
      g.lineWidth = W * 0.035;
      g.shadowBlur = 0;
      g.strokeRect(0, 0, W, H);
    }
    g.restore();
    c.tex.needsUpdate = true;
  }

  function update(t) {
    for (const c of cards) {
      const s = cardState(c.i, t);
      c.grp.visible = s.visible;
      c.grp.position.copy(s.pos);
      c.grp.quaternion.copy(s.quat);
      c.front.emissiveIntensity = 0.05 * s.lift + 0.25 * s.glow;
      c.glow.position.set(slots[c.i].x, 0.008, slots[c.i].z);
      c.glow.material.opacity = 0.85 * s.glow;
      c.glow.visible = s.glow > 0.01;
      drawFx(c, t);
    }
    const [bw, bc] = closeW(t);
    backdrop.visible = bw > 0.01 && bc != null;
    skirt.visible = backdrop.visible && !!ctx.camPos;
    if (backdrop.visible) {
      const h = holdPos(t, bc);
      backdrop.position.set(h.x, h.y, h.z - 0.35);
      backdrop.material.opacity = bw;
      if (ctx.camPos) {
        const cp = ctx.camPos(t);
        const edge = h.clone().add(new THREE.Vector3(0, -CARD_H / 2 - 0.05, 0));
        const m = cp.clone().lerp(edge, 0.3);
        skirt.position.copy(m);
        skirt.rotation.set(0, Math.atan2(cp.x - m.x, cp.z - m.z), 0);
        skirt.material.opacity = 0.97 * bw;
      }
    }
  }

  /** Weltpunkt der markierten Zeilen einer gehaltenen Karte (fuer die Kamera) */
  function textTarget(i, t) {
    const c = cards[i];
    let fx = 0.5, fy = 0.77, fw = 0.9, fh = 0.3;
    if (c && c.geo) {
      const all = c.geo.ok ? c.geo.marks.flat() : [];
      const y0 = all.length ? Math.min(...all.map((m) => m.y0)) : c.geo.box.y0;
      const y1 = all.length ? Math.max(...all.map((m) => m.y1)) : c.geo.box.y1;
      fy = (y0 + y1) / 2; fh = y1 - y0;
      if (c.geo.focus) { fx = (c.geo.focus.x0 + c.geo.focus.x1) / 2; fw = c.geo.focus.x1 - c.geo.focus.x0; }
    }
    const local = new THREE.Vector3((fx - 0.5) * CARD_W, (0.5 - fy) * CARD_H, 0);
    const p = local.applyQuaternion(holdQuat(t, i)).add(holdPos(t, i));
    return { pos: p, w: fw * CARD_W, h: fh * CARD_H };
  }

  return {
    cards,
    update,
    slotPos: (i) => slots[i].clone(),
    cardPos: (i, t) => cardState(i, t).pos,
    holdPos,
    textTarget,
    deckPos: deckPos.clone(),
  };
}
