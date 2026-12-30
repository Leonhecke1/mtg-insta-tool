// Geometrie-Helfer fuer die Figuren: Parameterflaechen, Haarstraehnen (abgeflachte, spitz
// zulaufende Roehren entlang einer Kurve), Zusammenfuehren, Kopfform. Alles deterministisch.
import * as THREE from "three";

export const R = 0.42; // Kopfradius
const smooth01 = (x) => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };

/** Richtung (az ab vorne um die Hochachse, th ab oben) */
export const dirOf = (az, th) => new THREE.Vector3(Math.sin(az) * Math.sin(th), Math.cos(th), Math.cos(az) * Math.sin(th));

/**
 * Kopfform: Einheitsrichtung -> Punkt (Kopfmitte = 0). Breiter Chibi-Schaedel, volle Wangen,
 * schmaler zulaufendes, leicht spitzes Kinn. k = Radiusfaktor (Haarschichten > 1).
 */
export function headPt(x, y, z, k = 1, out = new THREE.Vector3()) {
  const low = smooth01((-y - 0.1) / 0.9);
  const front = smooth01((z + 0.15) / 1.0);
  let X = x * (1 - 0.15 * low * front);
  let Z = z;
  const cheek = Math.exp(-((y + 0.32) * (y + 0.32)) / 0.05) * smooth01(z / 0.7);
  X *= 1 + 0.045 * cheek;
  Z *= 1 + 0.03 * cheek;
  if (Z < 0) Z *= 1.05; // runder Hinterkopf
  const Y = y - 0.06 * low * front * front;
  return out.set(X * 1.07, Y * 0.95, Z).multiplyScalar(R * k);
}
export const headPtAt = (az, th, k = 1) => { const d = dirOf(az, th); return headPt(d.x, d.y, d.z, k); };

/** Kugel-Geometrie (Kappe oder ganz) auf die Kopfform verformen */
export function headGeo(k, ws, hs, phiStart, phiLen, thStart, thLen) {
  const g = new THREE.SphereGeometry(1, ws, hs, phiStart, phiLen, thStart, thLen);
  const p = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    headPt(v.x, v.y, v.z, k, v);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Parameterflaeche fn(u, v, out) mit u, v in [0, 1], nu x nv Zellen.
 * wrapU/wrapV: geschlossen (keine Naht, glatte Normalen).
 */
export function paramGeo(nu, nv, fn, o = {}) {
  const cu = o.wrapU ? nu : nu + 1, cv = o.wrapV ? nv : nv + 1;
  const pos = new Float32Array(cu * cv * 3);
  const v3 = new THREE.Vector3();
  for (let j = 0; j < cv; j++)
    for (let i = 0; i < cu; i++) {
      fn(i / nu, j / nv, v3);
      pos.set([v3.x, v3.y, v3.z], (j * cu + i) * 3);
    }
  const idx = [];
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const a = j * cu + i, b = j * cu + ((i + 1) % cu), c = ((j + 1) % cv) * cu + i, d = ((j + 1) % cv) * cu + ((i + 1) % cu);
      if (o.flip) idx.push(a, b, c, b, d, c);
      else idx.push(a, c, b, b, c, d);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.userData.param = { nu, nv, cu, cv, fn };
  return g;
}
/** Parameterflaeche neu auswerten (fuer bewegte Teile), Normalen neu */
export function refreshParam(g, fn) {
  const { nu, nv, cu, cv } = g.userData.param;
  const p = g.attributes.position, v3 = new THREE.Vector3();
  for (let j = 0; j < cv; j++) for (let i = 0; i < cu; i++) { fn(i / nu, j / nv, v3); p.setXYZ(j * cu + i, v3.x, v3.y, v3.z); }
  p.needsUpdate = true;
  g.computeVertexNormals();
}

/** Mehrere (indizierte) Geometrien zu einer zusammenfuehren (nur position + index) */
export function mergeGeos(list) {
  let nv = 0, ni = 0;
  list.forEach((g) => { nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; });
  const pos = new Float32Array(nv * 3);
  const idx = new (nv > 65535 ? Uint32Array : Uint16Array)(ni);
  let ov = 0, oi = 0;
  list.forEach((g) => {
    const p = g.attributes.position;
    pos.set(p.array.subarray(0, p.count * 3), ov * 3);
    if (g.index) for (let k = 0; k < g.index.count; k++) idx[oi++] = g.index.getX(k) + ov;
    else for (let k = 0; k < p.count; k++) idx[oi++] = k + ov;
    ov += p.count;
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeVertexNormals();
  return g;
}

/**
 * Haarstraehne: Roehre entlang der Punkte pts (Wurzel -> Spitze), Querschnitt linsenfoermig
 * (aussen gewoelbt, innen flacher), Breite w mit Profil (schwillt an, laeuft spitz zu).
 * outward(p): Richtung "weg vom Kopf" fuer die Ausrichtung des flachen Querschnitts.
 */
export function strandGeo(pts, w, o = {}) {
  const N = o.n ?? 10, M = o.m ?? 6;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array((N + 1) * M * 3), 3));
  const idx = [];
  for (let j = 0; j < N; j++)
    for (let i = 0; i < M; i++) {
      const a = j * M + i, b = j * M + ((i + 1) % M), c = (j + 1) * M + i, d = (j + 1) * M + ((i + 1) % M);
      idx.push(a, c, b, b, c, d);
    }
  g.setIndex(idx);
  g.userData.strand = { N, M, w, flat: o.flat ?? 0.42, tip: o.tip ?? 1, root: o.root ?? 0.7, outward: o.outward };
  setStrand(g, pts);
  return g;
}

const _t = new THREE.Vector3(), _n = new THREE.Vector3(), _b = new THREE.Vector3(), _p = new THREE.Vector3();
/** Straehnen-Geometrie fuer neue Kontrollpunkte setzen (offset/anzahl: Teil eines zusammengefuehrten Puffers) */
export function setStrand(g, pts, attr = g.attributes.position, base = 0, spec = g.userData.strand) {
  const { N, M, w, flat, tip, root } = spec;
  const curve = pts.isCurve ? pts : new THREE.CatmullRomCurve3(pts, false, "centripetal");
  for (let j = 0; j <= N; j++) {
    const u = j / N;
    curve.getPointAt(Math.min(u, 0.999), _p);
    curve.getTangentAt(Math.min(u, 0.999), _t);
    if (spec.outward) spec.outward(_p, _n);
    else _n.copy(_p).normalize();
    _n.addScaledVector(_t, -_n.dot(_t)).normalize();
    _b.crossVectors(_t, _n).normalize();
    // Breitenprofil: Wurzel schmaler, Bauch bei ~30 %, spitzes Ende
    const prof = u < 0.3 ? root + (1 - root) * smooth01(u / 0.3) : Math.pow(Math.max(0, 1 - (u - 0.3) / 0.7), 0.75 * tip);
    const ww = Math.max(0.0015, w * prof), th = ww * flat;
    for (let i = 0; i < M; i++) {
      const a = (i / M) * Math.PI * 2;
      const cs = Math.cos(a), sn = Math.sin(a);
      const off = sn > 0 ? sn * th : sn * th * 0.35;
      attr.setXYZ(base + j * M + i, _p.x + _b.x * cs * ww + _n.x * off, _p.y + _b.y * cs * ww + _n.y * off, _p.z + _b.z * cs * ww + _n.z * off);
    }
  }
  attr.needsUpdate = true;
}

/** Roehre konstanter Dicke (Saeume, Riemen): pts, Radius r, Querschnitt-Skalierung sy (flach) */
export function tubeGeo(pts, r, o = {}) {
  const curve = pts.isCurve ? pts : new THREE.CatmullRomCurve3(pts, !!o.closed, "centripetal");
  const N = o.n ?? 24, M = o.m ?? 6;
  return paramGeo(o.closed ? N : N, M, (u, v, out) => {
    const uu = o.closed ? u % 1 : Math.min(u, 0.999);
    curve.getPointAt(uu, _p);
    curve.getTangentAt(uu, _t);
    if (o.up) _n.copy(o.up(_p)); else _n.set(0, 1, 0);
    _n.addScaledVector(_t, -_n.dot(_t)).normalize();
    _b.crossVectors(_t, _n).normalize();
    const a = v * Math.PI * 2;
    out.copy(_p).addScaledVector(_b, Math.cos(a) * r).addScaledVector(_n, Math.sin(a) * r * (o.flat ?? 1));
  }, { wrapU: !!o.closed, wrapV: true, flip: true });
}
