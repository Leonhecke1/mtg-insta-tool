// Zwei eigene Chibi-Figuren, prozedural gebaut (keine fremden Modelle):
//   A "Wren" – Waldlaeuferin: kupferroter Pferdeschwanz, gruene Tunika mit goldenem Saum,
//              Kragen-Cape, Blatt-Brosche, Koecher mit Pfeilen hinter der Schulter
//   B "Arlo" – Magier: indigo Struwwelhaar, runde Brille, manablaue Robe mit Kapuze im Nacken,
//              silberner Kragen, goldene Stern-Schliesse, weite Aermel, kleines Mana-Irrlicht
// Bewegung: Atmen, Nicken auf betonten Silben, Blick (Kopf + Augen) zum Sprecher/zur Karte/
// zur Kamera, Gesten mit Zwei-Gelenk-IK, Lippensynchron (Rhubarb), Blinzeln. Reine Funktion von t.
import * as THREE from "three";
import { toon, toonMesh } from "./toon.js";
import { makeFace, FACE, VISEME } from "./face.js";
import { clamp01, lerp, easeInOut, easeOut, smooth01, hash, noise1, fbm, trailVec, window01 } from "./util.js";

const R = 0.42; // Kopfradius
const HEAD_C = new THREE.Vector3(0, 0.98, 0.02); // Kopfmitte (lokal)
const NECK = new THREE.Vector3(0, 0.56, 0);
const UPPER = 0.27, FORE = 0.27;

const LOOK = {
  A: { skin: "#f6cfae", hair: "#b9461f", hairDark: "#93361a", iris: "#3f9c5a", irisDark: "#1d5a33", irisLight: "#9be0a8", brow: "#9a3c1f", blush: "rgba(255,120,110,.55)", freckles: true, smile: 0.55 },
  B: { skin: "#e9b892", hair: "#2f3470", hairDark: "#1f2350", iris: "#3a74d8", irisDark: "#1a3a80", irisLight: "#9cc4ff", brow: "#1f2350", blush: "rgba(240,110,110,.38)", freckles: false, smile: 0.45 },
};

const sph = (x, y, z) => new THREE.Vector3(Math.sin(x) * Math.sin(y), Math.cos(y), Math.cos(x) * Math.sin(y)).multiplyScalar(z);

/** Lock (Haarstraehne) auf der Kopfoberflaeche: az = Winkel ab vorne, th = ab oben */
let _lockGeo = null;
/** Straehne: Tropfenform mit spitzem Ende (unten), oben rund */
function lockGeo() {
  if (_lockGeo) return _lockGeo;
  const g = new THREE.SphereGeometry(1, 14, 12);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y < 0) { const f = 1 + y * 0.88; p.setX(i, p.getX(i) * f); p.setZ(i, p.getZ(i) * f); }
  }
  g.computeVertexNormals();
  _lockGeo = g;
  return g;
}
function lock(parent, color, az, th, len, wid, o = {}) {
  const geo = lockGeo();
  const m = toonMesh(geo, color, { ow: 0.12, rimK: 0.25, receive: false });
  const rr = R * (o.r ?? 1.05);
  const p = sph(az, th, rr);
  const nrm = p.clone().normalize();
  const down = new THREE.Vector3(Math.sin(az) * Math.cos(th), -Math.sin(th), Math.cos(az) * Math.cos(th)).normalize();
  const dir = down.clone().multiplyScalar(o.up ? -1 : 1);
  if (o.curl) dir.addScaledVector(nrm, o.curl).normalize();
  if (o.twist) dir.applyAxisAngle(nrm, o.twist);
  const X = new THREE.Vector3().crossVectors(dir, nrm).normalize();
  const Z = new THREE.Vector3().crossVectors(X, dir).normalize();
  const mat = new THREE.Matrix4().makeBasis(X, dir, Z);
  m.quaternion.setFromRotationMatrix(mat);
  m.position.copy(p).addScaledVector(dir, len * 0.42).addScaledVector(nrm, -wid * 0.08);
  m.scale.set(wid / 2, len / 2, (wid / 2) * (o.flat ?? 0.5));
  // Konturbreite unabhaengig von der Skalierung ungefaehr gleich
  parent.add(m);
  return m;
}

/** Haarkappe: Kugel, deren unterer Rand je Richtung anders tief reicht (Stirn frei, Nacken bedeckt) */
function hairCap(color, front = 1.08, side = 1.75, back = 2.35) {
  const geo = new THREE.SphereGeometry(R * 1.065, 40, 24);
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const r = v.length();
    const th = Math.acos(THREE.MathUtils.clamp(v.y / r, -1, 1));
    const az = Math.atan2(v.x, v.z);
    const a = Math.abs(az) / Math.PI; // 0 vorne .. 1 hinten
    const lim = a < 0.5 ? lerp(front, side, smooth01(a / 0.5)) : lerp(side, back, smooth01((a - 0.5) / 0.5));
    const th2 = (th / Math.PI) * lim;
    v.set(Math.sin(az) * Math.sin(th2), Math.cos(th2), Math.cos(az) * Math.sin(th2)).multiplyScalar(r);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return toonMesh(geo, color, { ow: 0.012, rimK: 0.3, receive: false });
}

function buildBody(who) {
  const L = LOOK[who];
  const root = new THREE.Group();
  const hips = new THREE.Group();
  root.add(hips);
  const parts = {};

  const main = who === "A" ? "#3e9b57" : "#3a6fd0";
  const dark = who === "A" ? "#2b7443" : "#2a52a3";
  const trim = who === "A" ? "#e2b13c" : "#dfe6f2";

  // Oberkoerper (Drehkoerper)
  const prof = [[0.0, -0.55], [0.36, -0.55], [0.385, -0.25], [0.37, 0.05], [0.33, 0.3], [0.27, 0.45], [0.15, 0.55], [0.0, 0.57]].map(([r, y]) => new THREE.Vector2(r, y));
  const torso = toonMesh(new THREE.LatheGeometry(prof, 36), main, { ow: 0.012 });
  hips.add(torso);
  parts.torso = torso;
  // Kragen / Saum
  const collar = toonMesh(new THREE.TorusGeometry(0.15, 0.045, 10, 28), trim, { ow: 0.008 });
  collar.rotation.x = Math.PI / 2;
  collar.position.y = 0.535;
  hips.add(collar);

  if (who === "A") {
    // Kragen-Cape (dunkleres Gruen) mit goldenem Rand
    const cp = [[0.17, 0.56], [0.27, 0.5], [0.37, 0.38], [0.42, 0.24], [0.43, 0.2]].map(([r, y]) => new THREE.Vector2(r, y));
    const cape = toonMesh(new THREE.LatheGeometry(cp, 36), dark, { ow: 0.012, side: THREE.DoubleSide });
    hips.add(cape);
    const hem = toonMesh(new THREE.TorusGeometry(0.43, 0.022, 8, 40), trim, { ow: 0.006 });
    hem.rotation.x = Math.PI / 2;
    hem.position.y = 0.2;
    hips.add(hem);
    // Blatt-Brosche
    const leaf = toonMesh(new THREE.SphereGeometry(0.06, 12, 8), "#e9c048", { ow: 0.008 });
    leaf.scale.set(0.75, 1.25, 0.4);
    leaf.rotation.z = 0.6;
    leaf.position.set(0.0, 0.45, 0.26);
    hips.add(leaf);
    // Koecher hinter der rechten Schulter mit Pfeilfedern
    const quiver = new THREE.Group();
    const qb = toonMesh(new THREE.CylinderGeometry(0.085, 0.075, 0.55, 16), "#8a5632", { ow: 0.01 });
    quiver.add(qb);
    const qr = toonMesh(new THREE.TorusGeometry(0.085, 0.016, 6, 18), trim, { ow: 0.005 });
    qr.rotation.x = Math.PI / 2;
    qr.position.y = 0.27;
    quiver.add(qr);
    [[-0.03, 0.02, "#e8e1d0"], [0.035, -0.02, "#d24b3c"], [0.0, 0.04, "#e8e1d0"]].forEach(([x, z, c], k) => {
      const shaft = toonMesh(new THREE.CylinderGeometry(0.008, 0.008, 0.22, 6), "#6b4a2e", { outline: false });
      shaft.position.set(x, 0.36 + k * 0.02, z);
      quiver.add(shaft);
      const fl = toonMesh(new THREE.ConeGeometry(0.035, 0.12, 4), c, { ow: 0.006 });
      fl.position.set(x, 0.46 + k * 0.02, z);
      fl.rotation.y = 0.6;
      quiver.add(fl);
    });
    quiver.position.set(-0.2, 0.42, -0.25);
    quiver.rotation.set(-0.25, 0, 0.5);
    hips.add(quiver);
  } else {
    // Kapuze im Nacken
    const hood = toonMesh(new THREE.SphereGeometry(0.3, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.62), dark, { ow: 0.012, side: THREE.DoubleSide });
    hood.scale.set(1.15, 0.75, 0.9);
    hood.rotation.x = -2.0;
    hood.position.set(0, 0.5, -0.2);
    hips.add(hood);
    const tip = toonMesh(new THREE.ConeGeometry(0.11, 0.3, 14), dark, { ow: 0.01 });
    tip.position.set(0, 0.22, -0.36);
    tip.rotation.x = Math.PI - 0.5;
    hips.add(tip);
    // Robensaum vorne (silberne Leiste) + Stern-Schliesse
    const band = toonMesh(new THREE.BoxGeometry(0.07, 0.5, 0.03), trim, { outline: false });
    band.position.set(0, 0.22, 0.345);
    band.rotation.x = -0.18;
    hips.add(band);
    const star = toonMesh(new THREE.OctahedronGeometry(0.06), "#f0c040", { ow: 0.007, emissive: "#3a2600" });
    star.position.set(0, 0.47, 0.25);
    star.scale.set(1, 1.2, 0.5);
    hips.add(star);
  }

  // Stuhllehne hinter der Figur
  const chair = new THREE.Group();
  const wood = "#6b3f26";
  for (const sx of [-1, 1]) {
    const post = toonMesh(new THREE.CylinderGeometry(0.035, 0.04, 0.95, 10), wood, { ow: 0.008 });
    post.position.set(sx * 0.36, -0.05, -0.44);
    chair.add(post);
    const knob = toonMesh(new THREE.SphereGeometry(0.05, 12, 8), "#7d4a2c", { ow: 0.008 });
    knob.position.set(sx * 0.36, 0.44, -0.44);
    chair.add(knob);
  }
  const rail = toonMesh(new THREE.CapsuleGeometry(0.04, 0.7, 4, 10), wood, { ow: 0.008 });
  rail.rotation.z = Math.PI / 2;
  rail.position.set(0, 0.32, -0.45);
  chair.add(rail);
  root.add(chair);

  // Kopf
  const neck = new THREE.Group();
  neck.position.copy(NECK);
  hips.add(neck);
  const head = new THREE.Group();
  head.position.copy(HEAD_C).sub(NECK);
  neck.add(head);
  const skull = toonMesh(new THREE.SphereGeometry(R, 40, 28), L.skin, { ow: 0.012, rimK: 0.28, receive: false });
  skull.scale.set(1.07, 0.95, 1.0);
  head.add(skull);
  const face = makeFace(L);
  const faceGeo = new THREE.SphereGeometry(R * 1.004, 48, 32, Math.PI / 2 - FACE.phiLen / 2, FACE.phiLen, FACE.thetaStart, FACE.thetaLen);
  const faceMesh = new THREE.Mesh(faceGeo, new THREE.MeshBasicMaterial({ map: face.tex, transparent: true, depthWrite: false, color: new THREE.Color(0.97, 0.95, 0.95) }));
  faceMesh.scale.copy(skull.scale);
  faceMesh.renderOrder = 2;
  head.add(faceMesh);
  // Nase (kleiner Punkt) und Ohren
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 8), toon(who === "A" ? "#eab08e" : "#d99c76"));
  nose.position.copy(sph(0, 1.83, R * 1.0)).multiply(skull.scale);
  head.add(nose);
  for (const sx of [-1, 1]) {
    const ear = toonMesh(new THREE.SphereGeometry(0.075, 14, 10), L.skin, { ow: 0.008 });
    ear.scale.set(0.5, 1, 0.75);
    ear.position.set(sx * R * 1.04, -0.04, 0.0);
    if (who === "A") { ear.scale.set(0.45, 1.25, 0.7); ear.rotation.z = -sx * 0.5; ear.position.y = 0.0; }
    head.add(ear);
  }

  // Haare
  const hairRoot = new THREE.Group();
  head.add(hairRoot);
  if (who === "A") {
    const cap = hairCap(L.hair, 1.02, 1.8, 2.3);
    cap.scale.set(1.07, 0.97, 1.02);
    hairRoot.add(cap);
    const S = new THREE.Group();
    S.scale.set(1.07, 0.97, 1.02);
    hairRoot.add(S);
    // Pony seitlich gekaemmt
    [[-0.62, 0.98, 0.2, 0.16, 0.35], [-0.3, 0.94, 0.19, 0.17, 0.25], [0.05, 0.92, 0.18, 0.17, 0.12], [0.38, 0.94, 0.18, 0.16, -0.1], [0.72, 1.02, 0.2, 0.15, -0.2], [-0.98, 1.15, 0.3, 0.14, 0.1], [1.0, 1.15, 0.3, 0.14, -0.1]].forEach(
      ([az, th, len, wid, tw]) => lock(S, L.hair, az, th, len, wid, { twist: tw, curl: 0.12 })
    );
    // Seitenstraehnen
    [-1, 1].forEach((sx) => lock(S, L.hair, sx * 1.35, 1.45, 0.38, 0.12, { curl: 0.05 }));
    // Pferdeschwanz (Kette, schwingt nach)
    const tail = new THREE.Group();
    tail.position.set(0, 0.26, -R * 0.9);
    head.add(tail);
    const segs = [];
    let parent = tail;
    [0.1, 0.11, 0.1, 0.085, 0.06].forEach((r, k) => {
      const g = new THREE.Group();
      g.position.set(0, k === 0 ? 0 : -0.1, k === 0 ? 0 : -0.02);
      parent.add(g);
      const s = toonMesh(new THREE.SphereGeometry(r, 16, 12), L.hair, { ow: 0.01 });
      s.scale.set(1, 1.35, 0.95);
      s.position.y = -0.06;
      g.add(s);
      segs.push(g);
      parent = g;
    });
    const tie = toonMesh(new THREE.TorusGeometry(0.07, 0.025, 8, 16), "#e2b13c", { ow: 0.006 });
    tie.position.set(0, 0.27, -R * 0.88);
    tie.rotation.x = 0.4;
    head.add(tie);
    // Blatt-Haarspange
    const clip = toonMesh(new THREE.SphereGeometry(0.06, 12, 8), "#57b86a", { ow: 0.008 });
    clip.scale.set(0.6, 1.3, 0.35);
    clip.position.copy(sph(-1.05, 0.95, R * 1.1));
    clip.rotation.set(0.3, -0.9, 0.9);
    head.add(clip);
    parts.tail = segs;
  } else {
    const cap = hairCap(L.hair, 1.0, 1.7, 2.25);
    cap.scale.set(1.08, 0.99, 1.03);
    hairRoot.add(cap);
    const S = new THREE.Group();
    S.scale.set(1.08, 0.99, 1.03);
    hairRoot.add(S);
    // Struwwel-Pony + Spitzen nach oben
    [[-0.7, 1.0, 0.18, 0.15, 0.4], [-0.35, 0.94, 0.17, 0.16, 0.2], [0.0, 0.92, 0.17, 0.16, -0.15], [0.35, 0.94, 0.17, 0.16, -0.3], [0.68, 1.01, 0.18, 0.15, -0.45]].forEach(
      ([az, th, len, wid, tw]) => lock(S, L.hair, az, th, len, wid, { twist: tw, curl: 0.18 })
    );
    // Bob: lange Seitenstraehnen bis zum Kinn (andere Silhouette als Wrens Pferdeschwanz)
    [-1, 1].forEach((sx) => {
      lock(S, L.hair, sx * 1.38, 1.4, 0.46, 0.15, { curl: -0.12 * sx });
      lock(S, L.hair, sx * 1.9, 1.5, 0.44, 0.15, { curl: 0.05 });
      lock(S, L.hair, sx * 2.5, 1.55, 0.38, 0.16, { curl: 0.0 });
    });
    lock(S, L.hair, Math.PI, 1.55, 0.36, 0.18, { curl: 0.0 });
    // Spitzer Zauberhut mit breiter Krempe, Band und Stern; Spitze knickt nach hinten-aussen ab
    const hat = new THREE.Group();
    hat.position.set(0.0, R * 0.66, -0.02);
    hat.rotation.set(-0.16, 0, 0.1);
    head.add(hat);
    const hatC = "#28306f", hatBand = "#e2b13c";
    const brim = toonMesh(new THREE.CylinderGeometry(0.6, 0.62, 0.03, 48), hatC, { ow: 0.012, rimK: 0.3, receive: false });
    hat.add(brim);
    const coneG = new THREE.LatheGeometry(
      Array.from({ length: 9 }, (_, k) => { const u = k / 8; return new THREE.Vector2(0.37 * Math.pow(1 - u, 0.85) + 0.02, u * 0.42); }),
      36
    );
    const cone = toonMesh(coneG, hatC, { ow: 0.012, rimK: 0.3, receive: false });
    cone.position.y = 0.01;
    hat.add(cone);
    const band = toonMesh(new THREE.CylinderGeometry(0.335, 0.37, 0.07, 36, 1, true), hatBand, { ow: 0.006, receive: false, side: THREE.DoubleSide });
    band.position.y = 0.05;
    hat.add(band);
    const tip = new THREE.Group();
    tip.position.set(0, 0.42, 0);
    tip.rotation.set(-0.7, 0, -0.5);
    hat.add(tip);
    const tipM = toonMesh(new THREE.ConeGeometry(0.075, 0.26, 16), hatC, { ow: 0.01, receive: false });
    tipM.position.y = 0.11;
    tip.add(tipM);
    const star = toonMesh(new THREE.OctahedronGeometry(0.06, 0), hatBand, { ow: 0.006, receive: false });
    star.scale.set(1, 1, 0.45);
    star.position.set(0, 0.17, 0.3);
    star.rotation.x = -0.35;
    hat.add(star);
    // runde Brille
    const gl = new THREE.Group();
    const rimM = toon("#2a1d24");
    for (const sx of [-1, 1]) {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.012, 8, 28), rimM);
      const p = sph(sx * 0.37, 1.62, R * 1.07);
      ring.position.set(p.x * 1.07, p.y * 0.95, p.z);
      ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), ring.position.clone().normalize());
      gl.add(ring);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.3, 6), rimM);
      arm.rotation.x = Math.PI / 2;
      arm.position.set(sx * R * 1.0, p.y * 0.95, 0.12);
      arm.rotation.y = sx * 0.12;
      gl.add(arm);
    }
    const bridge = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.008, 6, 12, Math.PI), rimM);
    const pb = sph(0, 1.6, R * 1.07);
    bridge.position.set(0, pb.y * 0.95 - 0.012, pb.z + 0.002);
    gl.add(bridge);
    head.add(gl);
  }

  // Arme
  const skinM = L.skin;
  const arms = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Vector3(side * 0.28, 0.4, 0.0);
    const sh = toonMesh(new THREE.SphereGeometry(0.095, 14, 10), main, { ow: 0.01 });
    sh.position.copy(shoulder);
    hips.add(sh);
    const upper = toonMesh(new THREE.CapsuleGeometry(0.075, UPPER, 4, 12), main, { ow: 0.01 });
    hips.add(upper);
    let fore;
    if (who === "B") {
      fore = toonMesh(new THREE.CylinderGeometry(0.078, 0.135, FORE, 16, 1, true), main, { ow: 0.01, side: THREE.DoubleSide });
      const cuff = toonMesh(new THREE.TorusGeometry(0.133, 0.018, 6, 20), trim, { ow: 0.006 });
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = -FORE / 2;
      fore.add(cuff);
    } else {
      fore = toonMesh(new THREE.CapsuleGeometry(0.068, FORE, 4, 12), dark, { ow: 0.01 });
      const cuff = toonMesh(new THREE.TorusGeometry(0.07, 0.02, 6, 20), trim, { ow: 0.006 });
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = -FORE / 2 + 0.02;
      fore.add(cuff);
    }
    hips.add(fore);
    const hand = new THREE.Group();
    const palm = toonMesh(new THREE.SphereGeometry(0.075, 16, 12), skinM, { ow: 0.009 });
    hand.add(palm);
    const thumb = toonMesh(new THREE.SphereGeometry(0.03, 10, 8), skinM, { ow: 0.006 });
    thumb.position.set(-side * 0.055, -0.02, 0.03);
    hand.add(thumb);
    const finger = toonMesh(new THREE.CapsuleGeometry(0.022, 0.07, 4, 8), skinM, { ow: 0.006 });
    finger.position.set(0, -0.095, 0.01);
    hand.add(finger);
    hips.add(hand);
    arms.push({ side, shoulder, upper, fore, hand, palm, finger, thumb });
  }

  // B: kleines Mana-Irrlicht
  if (who === "B") {
    const wisp = new THREE.Group();
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.05, 14, 10), new THREE.MeshBasicMaterial({ color: "#bfe0ff" }));
    wisp.add(core);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: "#5aa6ff", transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    halo.scale.set(0.42, 0.42, 1);
    wisp.add(halo);
    root.add(wisp);
    parts.wisp = wisp;
  }

  return { root, hips, neck, head, face, arms, parts };
}

let _glow = null;
export function glowTex() {
  if (_glow) return _glow;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, "rgba(255,255,255,1)");
  gr.addColorStop(0.25, "rgba(255,255,255,.55)");
  gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  _glow = new THREE.CanvasTexture(c);
  return _glow;
}

// ---------------------------------------------------------------------------
// Bewegung
// ---------------------------------------------------------------------------

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

function ik(S, T, l1, l2, pole) {
  const d0 = _v.subVectors(T, S);
  let d = d0.length();
  const dir = d0.clone().normalize();
  const dd = Math.max(Math.abs(l1 - l2) + 0.01, Math.min(l1 + l2 - 0.002, d));
  const Tc = S.clone().addScaledVector(dir, dd);
  d = dd;
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const p = pole.clone().addScaledVector(dir, -pole.dot(dir)).normalize();
  const E = S.clone().addScaledVector(dir, a).addScaledVector(p, h);
  return { E, T: Tc };
}

function placeSeg(mesh, A, B) {
  mesh.position.addVectors(A, B).multiplyScalar(0.5);
  _w.subVectors(B, A).normalize();
  mesh.quaternion.setFromUnitVectors(_up, _w);
}

export function buildCharacters(scene, ctx) {
  const { SPEC, TL } = ctx;
  const L = SPEC.lines;
  const seats = {
    A: { pos: new THREE.Vector3(-0.8, 0, -1.3), yaw: 0.3 },
    B: { pos: new THREE.Vector3(0.8, 0, -1.3), yaw: -0.3 },
  };
  const chars = {};
  for (const who of ["A", "B"]) {
    const c = buildBody(who);
    c.who = who;
    c.seat = seats[who];
    c.root.position.copy(c.seat.pos);
    c.root.rotation.y = c.seat.yaw;
    scene.add(c.root);
    chars[who] = c;
  }
  const other = (w) => (w === "A" ? "B" : "A");
  const toLocal = (who, p) => {
    const s = seats[who];
    const x = p.x - s.pos.x, z = p.z - s.pos.z, cs = Math.cos(-s.yaw), sn = Math.sin(-s.yaw);
    return new THREE.Vector3(x * cs + z * sn, p.y - s.pos.y, -x * sn + z * cs);
  };
  const headWorld = (who) => {
    const s = seats[who];
    return new THREE.Vector3(s.pos.x + Math.sin(s.yaw) * 0.02, s.pos.y + HEAD_C.y, s.pos.z + Math.cos(s.yaw) * 0.02);
  };

  // --- Sprechen ---
  const speakingAt = (who, t) => { const i = TL.lineAt(t), l = L[i]; if (l.who !== who) return 0; const lt = t - l.start - 0.1; return lt >= -0.05 && lt <= l.voice + 0.05 ? 1 : 0; };
  /** 0..1, weich ein-/ausgeblendet um die Sprechzeit jeder Zeile (stetig, kein Springen) */
  const speakW = (who, t) => {
    let s = 0;
    for (const l of L) if (l.who === who && t > l.start - 0.4 && t < l.start + l.voice + 0.8) s = Math.max(s, window01(t, l.start + 0.02, l.start + 0.1 + l.voice + 0.1, 0.3, 0.4));
    return s;
  };

  function mouthAt(who, t) {
    const i = TL.lineAt(t), l = L[i];
    if (l.who !== who) return VISEME.X;
    const cues = SPEC.mouth[i];
    if (cues && cues.length) {
      let k = -1;
      for (let j = 0; j < cues.length; j++) if (t >= cues[j][0] && t < cues[j][1]) { k = j; break; }
      if (k < 0) return VISEME.X;
      const cur = VISEME[cues[k][2]] ?? VISEME.X;
      const prev = k > 0 && Math.abs(cues[k - 1][1] - cues[k][0]) < 0.02 ? VISEME[cues[k - 1][2]] ?? VISEME.X : VISEME.X;
      const f = smooth01((t - cues[k][0]) / 0.075);
      return { open: lerp(prev.open, cur.open, f), wide: lerp(prev.wide, cur.wide, f), round: lerp(prev.round, cur.round, f) };
    }
    if (!speakingAt(who, t)) return VISEME.X;
    const o = Math.abs(Math.sin(t * 11.5)) * (0.5 + 0.5 * noise1(t * 3));
    return { open: o * 0.8, wide: 0.5, round: 0.1 };
  }

  /** Betonte Silben (weit offene Mundform nach geschlossener) -> Nick-Impulse */
  const emph = { A: [], B: [] };
  L.forEach((l, i) => {
    const cues = SPEC.mouth[i] || [];
    let lastClosed = true, lastAt = -9;
    cues.forEach((c) => {
      const open = "DCH".includes(c[2]);
      if (open && lastClosed && c[0] - lastAt > 0.32) { emph[l.who].push([c[0], 0.6 + 0.4 * hash(c[0] * 13.1)]); lastAt = c[0]; }
      lastClosed = "AXB".includes(c[2]);
    });
  });
  const bump = (x, w = 0.2) => (x <= 0 ? 0 : (x / w) * Math.exp(1 - x / w));
  function nodAt(who, t) {
    let s = 0, yaw = 0;
    for (const [at, k] of emph[who]) {
      const x = t - at;
      if (x < 0) break;
      if (x > 1.2) continue;
      const b = bump(x) * k;
      s += b;
      yaw += b * (hash(at * 7.7) - 0.5);
    }
    return [Math.min(1.4, s), yaw];
  }

  // --- Blinzeln ---
  const blinks = { A: [], B: [] };
  for (const who of ["A", "B"]) {
    let t = 0.6 + hash(who === "A" ? 3 : 9) * 1.5, k = 0;
    while (t < SPEC.total + 2) { blinks[who].push(t); t += 2.0 + 2.6 * hash(k * 3.3 + (who === "A" ? 1 : 50)); k++; if (hash(k * 1.7) < 0.18) blinks[who].push(t - 0.32); }
    blinks[who].sort((a, b) => a - b);
  }
  const blinkAt = (who, t) => { let b = 0; for (const at of blinks[who]) { const x = (t - at) / 0.17; if (x > 0 && x < 1) b = Math.max(b, x < 0.4 ? x / 0.4 : 1 - (x - 0.4) / 0.6); } return easeInOut(b); };

  // --- Blickziel (Welt) ---
  /** Blickziel als Schluessel (wechselt sprunghaft); der Punkt dazu kann sich bewegen */
  function lookKey(who, t) {
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    const me = l.who === who;
    // Austeilen: alle schauen auf die landenden Karten
    for (const p of SPEC.plays) if (t > p.at - 0.6 && t < p.at + 0.15) return "slot:" + p.card;
    if (l.pop != null) {
      if (!me) return "card:" + l.pop;
      return lt < 0.4 ? "head:" + other(who) : lt < l.dur * 0.62 ? "card:" + l.pop : "cam";
    }
    if (l.glow && l.glow.length) return me ? (lt < 1.0 ? "slot:" + l.glow[0] : "cam") : lt < 0.5 ? "head:" + l.who : "slot:" + l.glow[0];
    if (me) {
      // kurzer Blick zur anderen Figur bei Sprecherwechsel, sonst zur Kamera (zum Zuschauer)
      const turn = i > 0 && L[i - 1].who !== who;
      if (turn && lt < 0.55) return "head:" + other(who);
      if (l.gesture === "think") return "think";
      return "cam";
    }
    return "head:" + l.who;
  }
  function keyPoint(who, key, t) {
    const [k, a] = key.split(":");
    if (k === "cam") return ctx.camPos(t);
    if (k === "head") return headWorld(a);
    if (k === "card") return ctx.cardPos(+a, t);
    if (k === "slot") return ctx.slotPos(+a);
    return new THREE.Vector3(seats[who].pos.x * 0.6, 2.2, 0.5);
  }
  // Wechselzeitpunkte vorab (Raster 1/60 s); dazwischen wird weich uebergeblendet (reine Funktion von t)
  const gazeSegs = { A: [], B: [] };
  for (const who of ["A", "B"]) {
    let last = null;
    for (let t = 0; t <= SPEC.total + 0.5; t += 1 / 60) {
      const k = lookKey(who, t);
      if (k !== last) { gazeSegs[who].push({ at: t, key: k }); last = k; }
    }
  }
  const GAZE_BLEND = 0.7;
  const lookSmooth = (who, t) => {
    const segs = gazeSegs[who];
    let j0 = 0;
    for (let j = 0; j < segs.length && segs[j].at <= t - GAZE_BLEND * 2.5; j++) j0 = j;
    const p = keyPoint(who, segs[j0].key, t).clone();
    for (let j = j0 + 1; j < segs.length && segs[j].at <= t; j++) {
      const w = easeInOut((t - segs[j].at) / GAZE_BLEND);
      if (w > 0) p.lerp(keyPoint(who, segs[j].key, t), w);
    }
    return p;
  };

  /** Kopf-Drehung (lokal): [yaw, pitch, roll] und Rest fuer die Augen */
  function headPose(who, t) {
    const tgt = toLocal(who, lookSmooth(who, t)).sub(HEAD_C);
    const yawT = Math.atan2(tgt.x, tgt.z), pitchT = -Math.atan2(tgt.y, Math.hypot(tgt.x, tgt.z));
    const yaw = THREE.MathUtils.clamp(yawT * 0.72, -0.75, 0.75), pitch = THREE.MathUtils.clamp(pitchT * 0.7, -0.4, 0.35);
    const [nod, nyaw] = nodAt(who, t);
    const sp = speakW(who, t);
    const idle = fbm(t * 0.2 + (who === "A" ? 0 : 20));
    return {
      yaw: yaw + nyaw * 0.05 + idle * 0.035,
      pitch: pitch + nod * 0.05 + fbm(t * 0.17 + 5) * 0.02,
      roll: fbm(t * 0.14 + (who === "A" ? 11 : 31)) * 0.045 + sp * 0.02 * Math.sin(t * 0.9) + (who === "A" ? 0.04 : -0.03),
      eye: [THREE.MathUtils.clamp((yawT - yaw) * 1.6, -1, 1), THREE.MathUtils.clamp((pitchT - pitch) * 1.8, -1, 1)],
    };
  }

  // --- Gesten: Handziele (lokal) ---
  function handTargets(who, t) {
    const c = chars[who];
    const inw = who === "A" ? 1 : -1;
    const ph = who === "A" ? 0 : 2.3;
    const drift = (k) => fbm(t * 0.18 + ph + k) * 0.018;
    const restIn = new THREE.Vector3(inw * 0.24 + drift(1), 0.075, 0.42 + drift(2));
    const restOut = new THREE.Vector3(-inw * 0.33 + drift(3), 0.075, 0.36 + drift(4));
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    let gin = null, gout = null, w = 0;
    // B teilt aus: aeussere Hand zum Stapel, Schnipsen je Karte
    if (who === "B" && SPEC.plays.length) {
      const a = SPEC.plays[0].at - SPEC.DEAL_FLIGHT - 0.35, z = SPEC.plays[SPEC.plays.length - 1].at + 0.1;
      const k = easeInOut((t - a) / 0.6) * easeInOut((z + 0.6 - t) / 0.6);
      if (k > 0) {
        const deck = toLocal(who, ctx.deckPos);
        let flick = 0;
        for (const p of SPEC.plays) { const x = t - (p.at - SPEC.DEAL_FLIGHT); if (x > -0.25 && x < 0.45) flick = Math.max(flick, Math.sin(clamp01((x + 0.25) / 0.7) * Math.PI)); }
        const tgt = deck.clone().add(new THREE.Vector3(-0.05 + flick * -0.08, 0.08 + flick * 0.06, -0.02 + flick * 0.03));
        restOut.lerp(tgt, k);
      }
    }
    if (l.who === who && l.gesture) {
      // Gesten ruhiger: laenger ein-/ausblenden, kleinere Ausschlaege, langsames Wippen
      w = easeInOut(lt / 0.75) * easeInOut((l.dur - lt) / 0.65);
      const g = l.gesture, wob = Math.sin(t * 2.4) * 0.01;
      const toward = (p, reach) => { const sh = c.arms.find((a) => a.side === inw).shoulder; const d = toLocal(who, p).sub(sh); d.setLength(Math.min(reach, d.length())); return sh.clone().add(d); };
      if (g === "wait") gin = new THREE.Vector3(inw * 0.38, 0.76 + Math.sin(lt * 6) * 0.015 * clamp01(1.5 - lt), 0.24);
      else if (g === "point") gin = l.pop != null ? toward(ctx.cardPos(l.pop, t), 0.5) : new THREE.Vector3(inw * 0.3, 0.62 + wob, 0.42);
      else if (g === "tap") {
        const gi = l.glow && l.glow.length ? l.glow[0] : null;
        const tg = gi != null ? toward(ctx.slotPos(gi), 0.56) : new THREE.Vector3(inw * 0.2, 0.1, 0.5);
        tg.y += Math.abs(Math.sin(lt * 3.4)) * 0.03;
        gin = tg;
      } else if (g === "think") gin = new THREE.Vector3(inw * 0.2, 0.6, 0.4);
      else if (g === "cheer") { const b = Math.sin(lt * 4.5) * 0.02; gin = new THREE.Vector3(inw * 0.36, 0.98 + b, 0.16); gout = new THREE.Vector3(-inw * 0.36, 0.98 - b, 0.16); }
      else if (g === "ask") { gin = new THREE.Vector3(inw * 0.38, 0.38 + wob, 0.38); gout = new THREE.Vector3(-inw * 0.38, 0.38 - wob, 0.38); }
      else if (g === "present") gin = new THREE.Vector3(inw * 0.42, 0.36 + wob, 0.42);
    }
    // Zuhoerer bei "How to stop it" / Ergebnis: Haende zusammen, leicht vorgebeugt
    const tin = gin ? restIn.clone().lerp(gin, w) : restIn;
    const tout = gout ? restOut.clone().lerp(gout, w) : restOut;
    return [tin, tout];
  }
  const handTrail = (who, t, k) => {
    const v = trailVec((x) => { const p = handTargets(who, x)[k]; return [p.x, p.y, p.z]; }, t, 0.3, 7);
    return new THREE.Vector3(v[0], v[1], v[2]);
  };
  /** Handhaltung + Staerke (0..1, weich): "point" (Zeigefinger), "open" (gespreizt), "rest" */
  function handPose(who, t, inner) {
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    if (l.who !== who || !l.gesture) return ["rest", 0];
    const w = easeInOut((lt - 0.15) / 0.5) * easeInOut((l.dur - 0.25 - lt) / 0.5);
    const g = l.gesture;
    if (inner) return [g === "point" || g === "tap" ? "point" : g === "think" ? "rest" : "open", w];
    return [g === "cheer" || g === "ask" ? "open" : "rest", w];
  }

  // --- Ausdruck ---
  function expression(who, t) {
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    const me = l.who === who;
    const e = { smile: LOOK[who].smile, brow: 0, frown: 0, happy: 0, surprise: 0 };
    const win = easeInOut(lt / 0.5) * easeInOut((l.dur - lt) / 0.5);
    if (me && l.ask) e.brow = 0.75 * win;
    if (me && l.gesture === "wait") { e.surprise = win * clamp01(1.6 - lt); e.brow = Math.max(e.brow, win); }
    if (me && l.gesture === "think") { e.frown = 0.6 * win; e.brow = 0.2 * win; e.smile = 0.1; }
    if (l.gesture === "cheer" && lt > 0.25) e.happy = me ? 1 : 0;
    if (l.head === "result") { if (!me) { e.surprise = win; e.brow = win; } else e.smile = 1; }
    if (l.head === "stop" && me) { e.frown = 0.4 * win; e.smile = 0.2; }
    if (!me && l.pop != null) e.brow = 0.35 * win;
    return e;
  }

  function update(t) {
    for (const who of ["A", "B"]) {
      const c = chars[who];
      const sp = speakW(who, t);
      const i = TL.lineAt(t), l = L[i], lt = t - l.start;
      // Koerper: atmen, beim Sprechen vorbeugen, bei "cheer" huepfen
      const breath = Math.sin(t * 1.5 + (who === "A" ? 0 : 1.7));
      const cheer = l.gesture === "cheer" && l.who === who ? easeInOut(lt / 0.5) * Math.abs(Math.sin(lt * 4.8)) : 0;
      const resultJolt = l.head === "result" ? Math.exp(-Math.max(0, lt - 0.35) * 3.5) * (lt > 0.35 ? 1 : 0) : 0;
      c.hips.position.y = breath * 0.005 + cheer * 0.028 + resultJolt * 0.018;
      c.hips.rotation.x = 0.05 * sp + fbm(t * 0.13 + (who === "A" ? 3 : 8)) * 0.018 + (l.pop != null && l.who !== who ? 0.04 : 0);
      c.hips.rotation.z = fbm(t * 0.11 + (who === "A" ? 13 : 4)) * 0.02 + (who === "A" ? -1 : 1) * 0.02 * sp;
      c.hips.rotation.y = (who === "A" ? 1 : -1) * 0.06 * (1 - sp) * (l.who !== who ? 1 : 0);
      c.parts.torso.scale.set(1 + breath * 0.008, 1 + breath * 0.012, 1 + breath * 0.008);
      // Kopf
      const hp = headPose(who, t);
      c.neck.rotation.set(hp.pitch * 0.35, hp.yaw * 0.3, hp.roll * 0.3);
      c.head.rotation.set(hp.pitch * 0.65, hp.yaw * 0.7, hp.roll * 0.7, "YXZ");
      // Gesicht
      const e = expression(who, t);
      const m = mouthAt(who, t);
      c.face.draw({ blink: e.happy > 0.5 ? 0 : blinkAt(who, t), look: hp.eye, mouth: m, smile: e.smile, brow: e.brow, frown: e.frown, happy: e.happy, surprise: e.surprise });
      // Pferdeschwanz schwingt nach (Differenz der Kopfdrehung)
      if (c.parts.tail) {
        const hp2 = headPose(who, t - 0.12), hp3 = headPose(who, t - 0.24);
        const dy = hp.yaw - hp2.yaw, dp = hp.pitch - hp2.pitch, dy2 = hp2.yaw - hp3.yaw;
        c.parts.tail.forEach((g, k) => {
          g.rotation.z = THREE.MathUtils.clamp((dy * 2.2 + dy2 * 1.2) * (k + 1) * 0.35, -0.5, 0.5) + Math.sin(t * 1.6 - k * 0.6) * 0.03;
          g.rotation.x = (k === 0 ? 0.7 : 0.12) + THREE.MathUtils.clamp(dp * 2.5 * (k + 1) * 0.3, -0.3, 0.3) - cheer * 0.12 * (k + 1) * 0.3 + (c.hips.position.y - 0) * 2;
        });
      }
      // Irrlicht kreist um Arlo
      if (c.parts.wisp) {
        const a = t * 1.1;
        c.parts.wisp.position.set(0.62 + Math.cos(a) * 0.12, 1.2 + Math.sin(t * 1.7) * 0.07, -0.1 + Math.sin(a) * 0.12);
        c.parts.wisp.children[1].material.opacity = 0.75 + 0.25 * Math.sin(t * 5.1);
      }
    }
    // Arme erst nach der Koerperhaltung (Schulter folgt der Huefte)
    for (const who of ["A", "B"]) {
      const c = chars[who];
      const inw = who === "A" ? 1 : -1;
      c.root.updateMatrixWorld(true);
      c.arms.forEach((a) => {
        const inner = a.side === inw;
        const tgtLocal = handTrail(who, t, inner ? 0 : 1);
        // Ziel vom Wurzel- in den Hueftraum
        const T = c.hips.worldToLocal(c.root.localToWorld(tgtLocal.clone()));
        const pole = new THREE.Vector3(a.side * 0.9, -0.7, -0.4);
        const { E, T: Tc } = ik(a.shoulder, T, UPPER + 0.03, FORE + 0.06, pole);
        const dirU = E.clone().sub(a.shoulder).normalize();
        placeSeg(a.upper, a.shoulder.clone().addScaledVector(dirU, 0.0), E);
        const dirF = Tc.clone().sub(E).normalize();
        const wrist = E.clone().addScaledVector(dirF, FORE);
        placeSeg(a.fore, E, wrist);
        const [pose, pw] = handPose(who, t, inner);
        a.hand.position.copy(wrist).addScaledVector(dirF, 0.06);
        // Hand zeigt in Unterarmrichtung (-y der Hand = Fingerrichtung)
        _q.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dirF);
        a.hand.quaternion.copy(_q);
        // Finger waechst heraus / Hand oeffnet sich weich statt umzuschalten
        const fw = pose === "point" ? pw : 0, ow = pose === "open" ? pw : 0;
        a.finger.visible = fw > 0.02;
        a.finger.scale.set(1, Math.max(0.05, fw), 1);
        a.finger.position.y = -0.06 - 0.035 * fw;
        a.palm.scale.set(lerp(1, 1.12, ow), lerp(0.95, 1.08, ow), lerp(1, 0.8, ow));
        a.thumb.position.set(-a.side * lerp(0.05, 0.07, ow), lerp(-0.01, -0.03, ow), 0.03);
      });
    }
  }

  return { chars, update, headWorld, seats };
}
