// Aufbau der beiden Figuren (eigene, prozedurale Chibi-Modelle, keine fremden Assets):
//   A "Wren" – Waldlaeuferin: kupferroter hoher Pferdeschwanz, seitlich gekaemmter Pony, Sommersprossen,
//              gruene Tunika mit goldenem V-Ausschnitt, Kurzumhang mit Blattzacken, Kapuze, Lederarmschienen, Koecher
//   B "Arlo" – Magierin: kinnlanger Bob mit Pony, runde Brille, blaue Robe mit Wickelkragen, Glockenaermel,
//              spitzer Hut mit abknickender Spitze, Stern-Schliesse, Mana-Irrlicht
// Bewegliche Teile (Pferdeschwanz, Umhang, Hutspitze, Bob, Finger) werden in characters.js je Bild gesetzt.
import * as THREE from "three";
import { charMat, charMesh } from "./mat.js";
import { R, dirOf, headPt, headPtAt, headGeo, paramGeo, mergeGeos, strandGeo, tubeGeo } from "./geo.js";
import { makeFace, FACE } from "../face.js";
import { toonMesh } from "../toon.js";

export const HEAD_C = new THREE.Vector3(0, 0.98, 0.02); // Kopfmitte (lokal)
export const NECK = new THREE.Vector3(0, 0.56, 0);
export const UPPER = 0.27, FORE = 0.27;

export const LOOK = {
  A: {
    skin: "#f8d3b4", nose: "#efb594", hair: "#a62f17", iris: "#3f9c5a", irisDark: "#17482a", irisLight: "#a9ecb2", irisGlow: "rgba(200,255,190,.5)",
    brow: "#a3401f", blush: "rgba(255,118,108,.55)", freckles: true, smile: 0.55,
    main: "#3f9a58", dark: "#24603a", trim: "#e8b941", shirt: "#f7f0dc", leather: "#8a5632", leatherDark: "#5e3a22",
  },
  B: {
    skin: "#f1c6a2", nose: "#e2a682", hair: "#2c2a66", iris: "#3a74d8", irisDark: "#15306e", irisLight: "#a6ccff", irisGlow: "rgba(190,225,255,.5)",
    brow: "#2e2668", blush: "rgba(244,112,118,.45)", freckles: false, smile: 0.45,
    main: "#3b6fd2", dark: "#284a9e", trim: "#e2b13c", silver: "#e4ebf6", collar: "#5d8fe6", hat: "#34409a", band: "#b07418",
  },
};

const lerp = (a, b, k) => a + (b - a) * k;
const smooth01 = (x) => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------------------
// Kopf + Haare
// ---------------------------------------------------------------------------

/** Haarkappe auf der Kopfform; der untere Rand reicht je Richtung anders tief (Stirn frei, Nacken bedeckt) */
function hairCapGeo(k, front, side, back) {
  const g = new THREE.SphereGeometry(1, 32, 20);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const th = Math.acos(THREE.MathUtils.clamp(v.y, -1, 1));
    const az = Math.atan2(v.x, v.z);
    const a = Math.abs(az) / Math.PI;
    const lim = a < 0.5 ? lerp(front, side, smooth01(a / 0.5)) : lerp(side, back, smooth01((a - 0.5) / 0.5));
    const d = dirOf(az, (th / Math.PI) * lim);
    headPt(d.x, d.y, d.z, k, v);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Kontrollpunkte einer Straehne ueber die Kopfoberflaeche von (az0, th0) nach (az1, th1);
 * danach optional senkrecht herabhaengend (drop, mit flare nach aussen / curl nach innen) oder
 * mit abstehender Spitze (lift).
 */
function hpath(az0, th0, az1, th1, o = {}) {
  const pts = [];
  const n = 5, k0 = o.k0 ?? 1.0, k1 = o.k1 ?? 1.085;
  for (let k = 0; k <= n; k++) {
    const s = k / n;
    const kk = lerp(k0, k1, Math.min(1, s * 2.5)) + (o.bulge ?? 0.02) * Math.sin(Math.PI * s);
    pts.push(headPtAt(lerp(az0, az1, s), lerp(th0, th1, s), kk));
  }
  const last = pts[n];
  if (o.drop) {
    const out = V3(last.x, 0, last.z).normalize();
    for (let k = 1; k <= 3; k++) {
      const s = k / 3;
      pts.push(last.clone().add(V3(0, -o.drop * s, 0)).addScaledVector(out, (o.flare ?? 0.015) * s - (o.curl ?? 0) * s * s * s));
    }
  } else if (o.lift != null) {
    const dir = last.clone().sub(pts[n - 1]).normalize();
    pts.push(last.clone().addScaledVector(dir, o.tipLen ?? 0.05).addScaledVector(last.clone().normalize(), o.lift));
  }
  return pts;
}

function buildHead(who, L, parts) {
  const head = new THREE.Group();
  const skull = charMesh(headGeo(1, 36, 24, 0, Math.PI * 2, 0, Math.PI), L.skin, { ramp: "soft", rimK: 0.26, ow: 0.012 });
  head.add(skull);
  const face = makeFace(L);
  const faceGeo = headGeo(1.004, 40, 26, Math.PI / 2 - FACE.phiLen / 2, FACE.phiLen, FACE.thetaStart, FACE.thetaLen);
  const faceMesh = new THREE.Mesh(faceGeo, new THREE.MeshBasicMaterial({ map: face.tex, transparent: true, depthWrite: false, color: new THREE.Color(0.97, 0.95, 0.95), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  faceMesh.renderOrder = 2;
  head.add(faceMesh);
  // Stupsnase
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.02, 12, 8), charMat(L.nose, { ramp: "soft", rimK: 0 }));
  nose.scale.set(1.1, 0.8, 0.9);
  nose.position.copy(headPtAt(0, 1.85, 0.985));
  head.add(nose);
  // Ohren (Wren: leicht spitz, Waldlaeuferin)
  for (const sx of [-1, 1]) {
    const ear = charMesh(new THREE.SphereGeometry(0.075, 14, 10), L.skin, { ramp: "soft", ow: 0.008, rimK: 0.2 });
    ear.position.copy(headPtAt(sx * Math.PI / 2, 1.72, 0.97));
    if (who === "A") { ear.scale.set(0.42, 1.3, 0.72); ear.rotation.set(-0.25, 0, -sx * 0.55); }
    else { ear.scale.set(0.45, 0.95, 0.72); }
    head.add(ear);
  }

  const hairO = { sheen: 0.6, rimK: 0.26, ow: 0.009 };
  const strands = [];
  if (who === "A") {
    head.add(charMesh(hairCapGeo(1.055, 1.0, 2.2, 2.75), L.hair, { ...hairO, ow: 0.011 }));
    // seitlich gekaemmter Pony (Scheitel links, Richtung rechts)
    [[0.45, 0.18, -0.8, 1.04, 0.075, 0.03], [0.42, 0.22, -0.5, 1.16, 0.08, 0.015], [0.4, 0.26, -0.18, 1.19, 0.08, 0.012], [0.45, 0.28, 0.14, 1.17, 0.075, 0.012], [0.55, 0.3, 0.45, 1.16, 0.07, 0.015], [0.68, 0.34, 0.76, 1.08, 0.065, 0.02]].forEach(([a0, t0, a1, t1, w, lift]) =>
      strands.push(strandGeo(hpath(a0, t0, a1, t1, { lift, tipLen: 0.045 }), w))
    );
    // Strähnen vor den Ohren, die das Gesicht rahmen
    for (const sx of [-1, 1]) {
      strands.push(strandGeo(hpath(sx * 0.95, 0.55, sx * 1.12, 1.42, { drop: 0.26, curl: 0.05, flare: 0.012 }), 0.06));
      strands.push(strandGeo(hpath(sx * 1.3, 0.55, sx * 1.42, 1.5, { drop: 0.12, flare: 0.02 }), 0.07));
    }
    // nach hinten zum Zopfgummi gekaemmt: vom Oberkopf und vom Nacken
    for (const sx of [-1, 1]) {
      for (const a of [0.55, 1.15]) strands.push(strandGeo(hpath(sx * a, 0.32, sx * (Math.PI - 0.22), 0.82, { k1: 1.075 }), 0.1, { root: 0.8 }));
      for (const a of [1.75, 2.25, 2.7]) strands.push(strandGeo(hpath(sx * a, 2.25, sx * (Math.PI - 0.16), 0.95, { k1: 1.07 }), 0.095, { root: 0.85, tip: 0.6 }));
    }
    strands.push(strandGeo(hpath(Math.PI, 2.35, Math.PI, 1.0, { k1: 1.07 }), 0.095, { root: 0.85, tip: 0.6 }));
    head.add(charMesh(mergeGeos(strands), L.hair, hairO));
    // Pferdeschwanz (bewegt): 4 Straehnen in einem Puffer
    const tie = headPtAt(Math.PI, 0.74, 1.1);
    const tail = [0, 1, 2, 3].map((k) => strandGeo([tie, tie.clone().add(V3(0, 0, -0.1)), tie.clone().add(V3(0, -0.2, -0.2)), tie.clone().add(V3(0, -0.4, -0.2))], [0.085, 0.075, 0.07, 0.06][k], { n: 12, m: 7, root: 0.9, tip: 0.8, flat: 0.6 }));
    const tailGeo = mergeGeos(tail);
    const tailMesh = charMesh(tailGeo, L.hair, { ...hairO, dynamic: true });
    head.add(tailMesh);
    parts.tail = { geo: tailGeo, spec: tail.map((g) => g.userData.strand), tie };
    // goldenes Zopfband
    const band = charMesh(new THREE.TorusGeometry(0.06, 0.024, 8, 18), L.trim, { ow: 0.006, cast: false });
    band.position.copy(tie);
    band.lookAt(tie.clone().add(V3(0, 0.35, -1)));
    head.add(band);
    // Blatt-Haarspange ueber dem linken Ohr
    const clip = new THREE.Group();
    for (const [rz, s] of [[0.5, 1], [-0.2, 0.8]]) {
      const leaf = charMesh(new THREE.SphereGeometry(0.05, 12, 8), "#62c06f", { ow: 0.007, cast: false });
      leaf.scale.set(0.55 * s, 1.35 * s, 0.3);
      leaf.rotation.z = rz;
      leaf.position.x = rz * 0.05;
      clip.add(leaf);
    }
    clip.position.copy(headPtAt(1.05, 0.95, 1.13));
    clip.lookAt(clip.position.clone().multiplyScalar(2));
    head.add(clip);
  } else {
    head.add(charMesh(hairCapGeo(1.055, 1.0, 1.72, 2.25), L.hair, { ...hairO, ow: 0.011 }));
    // stumpfer Pony
    [-0.8, -0.53, -0.27, 0, 0.27, 0.53, 0.8].forEach((az, k) => strands.push(strandGeo(hpath(az * 0.35, 0.3, az, 1.09 + 0.04 * (k % 2), { k1: 1.08 }), 0.068, { tip: 0.7 })));
    head.add(charMesh(mergeGeos(strands), L.hair, hairO));
    // Bob: kinnlang, Spitzen nach innen; eigene Gruppe (schwingt leicht nach)
    const bobS = [];
    for (const sx of [-1, 1]) {
      [[1.0, 0.36], [1.3, 0.32], [1.65, 0.29], [2.0, 0.27], [2.35, 0.25], [2.7, 0.24], [3.0, 0.23]].forEach(([a, drop]) =>
        bobS.push(strandGeo(hpath(sx * a * 0.6, 0.45, sx * a, 1.38, { k1: 1.1, drop, curl: 0.08, flare: 0.025 }), 0.095, { root: 0.8, tip: 0.55, flat: 0.5 }))
      );
    }
    bobS.push(strandGeo(hpath(Math.PI, 0.45, Math.PI, 1.42, { k1: 1.1, drop: 0.22, curl: 0.08 }), 0.1, { root: 0.8, tip: 0.55, flat: 0.5 }));
    const bob = new THREE.Group();
    bob.position.set(0, 0.3, 0);
    const bobMesh = charMesh(mergeGeos(bobS), L.hair, hairO);
    bobMesh.position.set(0, -0.3, 0);
    bob.add(bobMesh);
    head.add(bob);
    parts.bob = bob;
    buildHat(head, L, parts);
    buildGlasses(head);
  }
  return { head, face };
}

function starGeo(r, depth) {
  const s = new THREE.Shape();
  for (let k = 0; k < 10; k++) {
    const a = (k / 10) * Math.PI * 2 + Math.PI / 2, rr = k % 2 ? r * 0.45 : r;
    k ? s.lineTo(Math.cos(a) * rr, Math.sin(a) * rr) : s.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: depth * 0.6, bevelSize: r * 0.08, bevelSegments: 1 });
  g.translate(0, 0, -depth / 2);
  return g;
}

/** Hutkegel: Roehre entlang einer gebogenen Achse; bend (x, z) kippt die Spitze (bewegt) */
export function hatConeFn(bx, bz) {
  const spine = new THREE.CatmullRomCurve3([V3(0, 0, 0), V3(0, 0.2, 0), V3(0.0, 0.35, -0.03), V3(0.07 + bx * 0.6, 0.46, -0.12 + bz * 0.6), V3(0.17 + bx, 0.47, -0.26 + bz)], false, "centripetal");
  const p = new THREE.Vector3(), t = new THREE.Vector3(), n = new THREE.Vector3(), b = new THREE.Vector3();
  return (u, v, out) => {
    const s = Math.min(v, 0.999);
    spine.getPointAt(s, p);
    spine.getTangentAt(s, t);
    n.set(0, 0, 1).addScaledVector(t, -t.z).normalize();
    b.crossVectors(t, n).normalize();
    const r = 0.395 * Math.pow(1 - v, 0.95) + 0.006 + 0.012 * Math.sin(Math.PI * v) * 0.0;
    const a = u * Math.PI * 2;
    out.copy(p).addScaledVector(b, Math.cos(a) * r).addScaledVector(n, Math.sin(a) * r);
  };
}

function buildHat(head, L, parts) {
  const hat = new THREE.Group();
  hat.position.set(0.0, R * 0.68, -0.03);
  hat.rotation.set(-0.16, 0, 0.1);
  head.add(hat);
  const hO = { ow: 0.011, rimK: 0.34 };
  // Krempe: duenner Ring mit welligem, leicht haengendem Rand
  const brim = paramGeo(56, 8, (u, v, out) => {
    const phi = u * Math.PI * 2, a = v * Math.PI * 2;
    const r = 0.465 + 0.165 * Math.cos(a), y0 = 0.016 * Math.sin(a);
    const e = Math.max(0, (r - 0.3) / 0.33);
    const y = y0 - 0.045 * e * e + 0.014 * Math.sin(phi * 3 + 1.2) * e * e;
    out.set(Math.sin(phi) * r, y, Math.cos(phi) * r);
  }, { wrapU: true, wrapV: true, flip: true });
  hat.add(charMesh(brim, L.hat, hO));
  // Kegel (bewegte Spitze)
  const fn0 = hatConeFn(0, 0);
  const cone = paramGeo(28, 16, fn0, { wrapU: true });
  const coneMesh = charMesh(cone, L.hat, { ...hO, dynamic: true });
  hat.add(coneMesh);
  parts.hatCone = cone;
  // Hutband + Stern
  const band = new THREE.LatheGeometry([V3(0.392, 0.015, 0), V3(0.41, 0.02, 0), V3(0.39, 0.1, 0), V3(0.372, 0.105, 0), V3(0.392, 0.015, 0)].map((p) => new THREE.Vector2(p.x, p.y)), 48);
  hat.add(charMesh(band, L.band, { ow: 0.006, cast: false, rimK: 0.15 }));
  const star = charMesh(starGeo(0.065, 0.014), L.trim, { ow: 0.006, cast: false, emissive: "#3a2600" });
  star.position.set(0, 0.065, 0.418);
  star.rotation.x = -0.12;
  hat.add(star);
  parts.hat = hat;
}

function buildGlasses(head) {
  const gl = new THREE.Group();
  const rimM = charMat("#3a2430", { rimK: 0.2 });
  const glint = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.85 });
  const cs = [];
  for (const sx of [-1, 1]) {
    const c = headPtAt(sx * 0.36, 1.64, 1.075);
    const n = headPtAt(sx * 0.3, 1.64, 1).normalize().lerp(V3(0, 0, 1), 0.35).normalize();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.098, 0.0115, 8, 32), rimM);
    ring.position.copy(c);
    ring.quaternion.setFromUnitVectors(V3(0, 0, 1), n);
    gl.add(ring);
    // Glanz auf dem Glas (kleiner Bogen oben aussen)
    const gArc = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.006, 4, 12, 0.9), glint);
    gArc.position.copy(c).addScaledVector(n, 0.004);
    gArc.quaternion.copy(ring.quaternion);
    gArc.rotateZ(sx < 0 ? 1.9 : 1.5);
    gl.add(gArc);
    cs.push(c);
    // Buegel zum Ohr
    const e0 = c.clone().add(V3(sx * 0.095, 0.01, -0.02)), e1 = headPtAt(sx * 1.45, 1.62, 1.04);
    gl.add(new THREE.Mesh(tubeGeo([e0, e0.clone().lerp(e1, 0.5).add(V3(sx * 0.02, 0, 0)), e1], 0.007, { n: 8, m: 5 }), rimM));
  }
  const mid = cs[0].clone().lerp(cs[1], 0.5).add(V3(0, 0.015, 0.012));
  gl.add(new THREE.Mesh(tubeGeo([cs[0].clone().add(V3(0.095, 0.01, 0)), mid, cs[1].clone().add(V3(-0.095, 0.01, 0))], 0.008, { n: 8, m: 5 }), rimM));
  head.add(gl);
}

// ---------------------------------------------------------------------------
// Koerper
// ---------------------------------------------------------------------------

/** Rumpfprofil r(y) (glatter Spline) */
const PROF = new THREE.SplineCurve([[0.12, 0.6], [0.2, 0.56], [0.3, 0.46], [0.345, 0.3], [0.37, 0.05], [0.385, -0.25], [0.36, -0.55]].map(([r, y]) => new THREE.Vector2(r, y)));
const PROF_T = (() => { const a = []; for (let k = 0; k <= 200; k++) a.push(PROF.getPoint(k / 200)); return a; })();
export function torsoR(y) {
  if (y >= PROF_T[0].y) return PROF_T[0].x;
  for (let k = 1; k < PROF_T.length; k++) if (PROF_T[k].y <= y) { const a = PROF_T[k - 1], b = PROF_T[k]; return lerp(a.x, b.x, (a.y - y) / (a.y - b.y)); }
  return PROF_T[PROF_T.length - 1].x;
}
const ZF = 0.9; // Rumpf vorne/hinten etwas flacher
/** Punkt auf dem Rumpf (phi ab vorne um die Hochachse), k = Abstandsfaktor, fold = Faltenstaerke */
export function torsoPt(phi, y, k = 1, out = new THREE.Vector3(), fold = 0) {
  const f = fold ? 1 + fold * Math.cos(phi * 7 + 0.8 * Math.sin(phi * 2)) * smooth01((0.22 - y) / 0.5) : 1;
  const r = torsoR(y) * k * f;
  return out.set(Math.sin(phi) * r, y, Math.cos(phi) * r * ZF);
}

/** Aermel/Unterarm von y=-L/2 (Ellbogen) bis +L/2 (Handgelenk), Radius r0 -> r1, mit Falten */
function sleeveGeo(L, r0, r1, folds, open) {
  return paramGeo(20, 8, (u, v, out) => {
    const phi = u * Math.PI * 2, y = L / 2 - v * L; // v: Handgelenk -> Ellbogen
    const s = 1 - v;
    const r = lerp(r0, r1, Math.pow(s, 1.6)) * (1 + folds * Math.cos(phi * 5 + s * 2) * s);
    out.set(Math.sin(phi) * r, y, Math.cos(phi) * r);
  }, { wrapU: true, flip: !!open });
}

function capsuleDown(r, len, rs = 8) {
  const g = new THREE.CapsuleGeometry(r, len, 3, rs);
  g.translate(0, -len / 2, 0);
  return g;
}

/** Faeustlingshand: Handflaeche, Zeigefinger (2 Glieder), restliche Finger als ein Faeustling (2 Glieder), Daumen (2 Glieder).
 *  Lokal: -y = Fingerrichtung, -z = Handflaeche, Daumen bei x = -side */
function buildHand(skin, side) {
  const o = { ramp: "soft", ow: 0.006, rimK: 0.22, cast: false };
  const hand = new THREE.Group();
  const pg = new THREE.SphereGeometry(1, 16, 12);
  pg.scale(0.064, 0.06, 0.04);
  pg.translate(0, -0.045, 0);
  const palm = charMesh(pg, skin, { ...o, ow: 0.007, cast: true });
  hand.add(palm);
  const seg = (parent, geo, x, y, z) => { const gr = new THREE.Group(); gr.position.set(x, y, z); parent.add(gr); gr.add(charMesh(geo, skin, o)); return gr; };
  const idxG = capsuleDown(0.018, 0.034), idxG2 = capsuleDown(0.017, 0.026);
  const index1 = seg(hand, idxG, -side * 0.032, -0.088, 0.002);
  const index2 = seg(index1, idxG2, 0, -0.036, 0);
  const mitG = capsuleDown(0.02, 0.03); mitG.scale(1.55, 1, 0.95);
  const mitG2 = capsuleDown(0.019, 0.024); mitG2.scale(1.5, 1, 0.92);
  const mit1 = seg(hand, mitG, side * 0.018, -0.086, 0.002);
  const mit2 = seg(mit1, mitG2, 0, -0.032, 0);
  const thG = capsuleDown(0.019, 0.026), thG2 = capsuleDown(0.017, 0.02);
  const thumb1 = seg(hand, thG, -side * 0.05, -0.03, -0.012);
  const thumb2 = seg(thumb1, thG2, 0, -0.028, 0);
  return { hand, palm, index1, index2, mit1, mit2, thumb1, thumb2 };
}

export function buildBody(who) {
  const L = LOOK[who];
  const root = new THREE.Group();
  const hips = new THREE.Group();
  root.add(hips);
  const parts = {};
  const { main, dark, trim } = L;
  const fold = who === "A" ? 0.018 : 0.03;

  // Rumpf mit Falten unterhalb der Brust
  const torso = charMesh(paramGeo(36, 22, (u, v, out) => torsoPt(u * Math.PI * 2, lerp(0.6, -0.55, v), 1, out, fold), { wrapU: true }), main, { ow: 0.012, receive: true });
  hips.add(torso);
  parts.torso = torso;

  if (who === "A") {
    // V-Ausschnitt mit cremefarbenem Hemd und goldenem Saum
    const vA = (y) => 0.04 + 0.3 * smooth01((y - 0.37) / 0.21);
    hips.add(charMesh(paramGeo(12, 8, (u, v, out) => { const y = lerp(0.6, 0.37, v); torsoPt(lerp(-vA(y), vA(y), u), y, 1.006, out); }), L.shirt, { outline: false, cast: false }));
    const vPts = [];
    for (let k = 0; k <= 8; k++) { const y = lerp(0.565, 0.37, k / 8); vPts.push(torsoPt(-vA(y), y, 1.02)); }
    for (let k = 8; k >= 0; k--) { const y = lerp(0.565, 0.37, k / 8); vPts.push(torsoPt(vA(y), y, 1.02)); }
    vPts.splice(9, 1);
    hips.add(charMesh(tubeGeo(vPts, 0.014, { n: 40, m: 6 }), trim, { ow: 0.005, cast: false }));
    // Guertel + Schnalle
    const belt = [];
    for (let k = 0; k < 24; k++) belt.push(torsoPt((k / 24) * Math.PI * 2, 0.06, 1.015));
    hips.add(charMesh(tubeGeo(belt, 0.028, { closed: true, n: 48, m: 6, flat: 0.45, up: () => V3(0, 1, 0) }), L.leather, { ow: 0.006, cast: false }));
    const buckle = charMesh(new THREE.BoxGeometry(0.075, 0.06, 0.02), trim, { ow: 0.005, cast: false });
    buckle.position.copy(torsoPt(0, 0.06, 1.05));
    hips.add(buckle);
    // Kurzumhang (vorne offen, Blattzacken am Saum), bewegt sich leicht
    const capeFn = (sway) => (u, v, out) => {
      const phi = lerp(0.62, Math.PI * 2 - 0.62, u);
      const leaf = Math.pow(0.5 + 0.5 * Math.cos(phi * 6), 3);
      const hemY = 0.3 - 0.075 * leaf;
      const y = lerp(0.575, hemY, v);
      const r = lerp(0.19, 0.47, Math.pow(v, 0.62));
      const sw = v * v;
      out.set(Math.sin(phi) * r + sway[0] * sw, y + sway[1] * sw * Math.abs(Math.cos(phi)), Math.cos(phi) * r * 0.95 + sway[2] * sw);
    };
    const capeGeo = paramGeo(40, 7, capeFn([0, 0, 0]));
    hips.add(charMesh(capeGeo, dark, { ow: 0.01, side: THREE.DoubleSide, dynamic: true, rimK: 0.3 }));
    parts.cape = { geo: capeGeo, fn: capeFn };
    // Kapuze im Nacken
    const hood = charMesh(new THREE.SphereGeometry(0.2, 20, 14), dark, { ow: 0.01 });
    hood.scale.set(1.25, 0.62, 0.8);
    hood.position.set(0, 0.56, -0.27);
    hood.rotation.x = 0.35;
    hips.add(hood);
    const hoodRim = charMesh(new THREE.TorusGeometry(0.19, 0.018, 6, 28), trim, { ow: 0.005, cast: false });
    hoodRim.scale.set(1.2, 0.75, 1);
    hoodRim.position.set(0, 0.62, -0.24);
    hoodRim.rotation.x = -1.1;
    hips.add(hoodRim);
    // Kragen + Blattbrosche
    const collar = charMesh(new THREE.TorusGeometry(0.165, 0.03, 10, 30), trim, { ow: 0.006, cast: false });
    collar.rotation.x = Math.PI / 2;
    collar.position.y = 0.575;
    hips.add(collar);
    const brooch = new THREE.Group();
    for (const [rz, x] of [[0.55, -0.02], [-0.55, 0.02]]) {
      const leaf = charMesh(new THREE.SphereGeometry(0.045, 12, 8), trim, { ow: 0.006, cast: false, emissive: "#2a1a00" });
      leaf.scale.set(0.6, 1.3, 0.35);
      leaf.rotation.z = rz;
      leaf.position.x = x;
      brooch.add(leaf);
    }
    brooch.position.set(-0.19, 0.53, 0.13);
    brooch.rotation.set(-0.5, -0.8, 0);
    hips.add(brooch);
    // Koecher hinter der rechten Schulter
    const quiver = new THREE.Group();
    quiver.add(charMesh(new THREE.CylinderGeometry(0.085, 0.072, 0.55, 16), L.leather, { ow: 0.01 }));
    for (const y of [0.25, -0.22]) {
      const ring = charMesh(new THREE.TorusGeometry(y > 0 ? 0.086 : 0.074, 0.014, 6, 18), trim, { ow: 0.005, cast: false });
      ring.rotation.x = Math.PI / 2;
      ring.position.y = y;
      quiver.add(ring);
    }
    [[-0.035, 0.02, "#f0e6d0"], [0.035, -0.015, "#d24b3c"], [0.0, 0.04, "#f0e6d0"]].forEach(([x, z, c], k) => {
      const shaft = toonMesh(new THREE.CylinderGeometry(0.007, 0.007, 0.2, 5), "#6b4a2e", { outline: false, cast: false });
      shaft.position.set(x, 0.34 + k * 0.02, z);
      quiver.add(shaft);
      const fl = charMesh(new THREE.ConeGeometry(0.032, 0.11, 4), c, { ow: 0.005, cast: false });
      fl.position.set(x, 0.45 + k * 0.02, z);
      fl.rotation.y = 0.6;
      quiver.add(fl);
    });
    quiver.position.set(-0.2, 0.42, -0.27);
    quiver.rotation.set(-0.25, 0, 0.5);
    hips.add(quiver);
  } else {
    // Wickelkragen (vorne offen), heller blau mit Silberrand
    const colFn = (u, v, out) => {
      const phi = lerp(0.42, Math.PI * 2 - 0.42, u);
      const y = lerp(0.6, 0.47, v), r = lerp(0.17, 0.36, Math.pow(v, 0.8));
      out.set(Math.sin(phi) * r, y + 0.012 * Math.sin(phi * 4) * v, Math.cos(phi) * r * 0.93);
    };
    hips.add(charMesh(paramGeo(36, 5, colFn), L.collar, { ow: 0.009, side: THREE.DoubleSide, rimK: 0.3 }));
    const colEdge = [];
    for (let k = 0; k <= 30; k++) { const p = new THREE.Vector3(); colFn(k / 30, 1, p); colEdge.push(p); }
    hips.add(charMesh(tubeGeo(colEdge, 0.012, { n: 48, m: 5 }), L.silver, { ow: 0.004, cast: false }));
    // gekreuzte Revers (Silber) bis zur Schliesse
    for (const sx of [-1, 1]) {
      const pts = [];
      for (let k = 0; k <= 6; k++) { const y = lerp(0.52, 0.14, k / 6); pts.push(torsoPt(sx * lerp(0.4, 0.0, smooth01(k / 6)), y, 1.018)); }
      pts.push(torsoPt(0, -0.1, 1.02));
      hips.add(charMesh(tubeGeo(pts, 0.022, { n: 24, m: 6, flat: 0.35, up: (p) => V3(p.x, 0, p.z / ZF).normalize() }), L.silver, { ow: 0.005, cast: false }));
    }
    const star = charMesh(starGeo(0.06, 0.016), "#f0c040", { ow: 0.006, cast: false, emissive: "#3a2600" });
    star.position.copy(torsoPt(0, 0.17, 1.07));
    star.rotation.x = -0.15;
    hips.add(star);
    // Kapuze im Nacken (mit Zipfel)
    const hood = charMesh(new THREE.SphereGeometry(0.2, 20, 14), dark, { ow: 0.01 });
    hood.scale.set(1.25, 0.62, 0.8);
    hood.position.set(0, 0.54, -0.27);
    hood.rotation.x = 0.35;
    hips.add(hood);
    const tip = charMesh(new THREE.ConeGeometry(0.09, 0.26, 14), dark, { ow: 0.009 });
    tip.position.set(0, 0.36, -0.4);
    tip.rotation.x = Math.PI - 0.45;
    hips.add(tip);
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
  const { head, face } = buildHead(who, L, parts);
  head.position.copy(HEAD_C).sub(NECK);
  neck.add(head);

  // Arme
  const arms = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Vector3(side * 0.28, 0.4, 0.0);
    const sh = charMesh(new THREE.SphereGeometry(0.092, 14, 10), main, { ow: 0.01 });
    sh.position.copy(shoulder);
    hips.add(sh);
    const upper = charMesh(new THREE.CapsuleGeometry(0.074, UPPER, 4, 12), main, { ow: 0.01 });
    hips.add(upper);
    let fore;
    if (who === "B") {
      // Glockenaermel: aussen Robe, innen dunkel, Silbersaum
      const g = sleeveGeo(FORE + 0.02, 0.078, 0.125, 0.05, false);
      fore = charMesh(g, main, { ow: 0.009 });
      const inner = new THREE.Mesh(g, charMat(L.dark, { side: THREE.BackSide, rimK: 0 }));
      inner.scale.set(0.985, 1, 0.985);
      fore.add(inner);
      const cuff = charMesh(new THREE.TorusGeometry(0.125, 0.012, 6, 24), L.silver, { ow: 0.004, cast: false });
      cuff.rotation.x = Math.PI / 2;
      cuff.position.y = (FORE + 0.02) / 2;
      fore.add(cuff);
    } else {
      // Lederarmschiene mit Goldring
      fore = charMesh(new THREE.CapsuleGeometry(0.068, FORE, 4, 12), L.leather, { ow: 0.009 });
      for (const y of [FORE / 2 - 0.02, -FORE / 2 + 0.06]) {
        const ring = charMesh(new THREE.TorusGeometry(0.071, 0.013, 6, 20), y > 0 ? trim : L.leatherDark, { ow: 0.004, cast: false });
        ring.rotation.x = Math.PI / 2;
        ring.position.y = y;
        fore.add(ring);
      }
    }
    hips.add(fore);
    const h = buildHand(L.skin, side);
    hips.add(h.hand);
    arms.push({ side, shoulder, upper, fore, ...h });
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
