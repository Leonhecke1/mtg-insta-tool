// Spielzimmer: Holztisch mit Spielmatte, Wand mit Regalen, Fenster mit Nachthimmel (eigene
// Tiefenebenen: Himmel, Huegel, funkelnde Sterne), Vorhaenge, Mana-Rad, Haengelampe (warmes
// Spotlicht mit weichem Schatten), Staub im Lichtkegel, Kerze, Wuerfel, Lebenspunkte-Zaehler.
//
// Software-GL ist fuellraten- und drawcall-begrenzt: alles Statische im Hintergrund (Regale,
// Buecher, Fensterrahmen, Vorhaenge, Mana-Rad) ist EIN Mesh mit eingebackener Beleuchtung
// (Vertexfarben, MeshBasicMaterial); Wand, Holz und Filz haben Licht, Schatten und
// Umgebungsverdeckung in der Textur. Bewegt wird nur, was billig ist (Punkte, ein Sprite).
// Alles ist eine reine Funktion der Zeit: update(t).
import * as THREE from "three";
import { toon, toonMesh, canvasTex, rng } from "./toon.js";
import { glowTex } from "./characters.js";
import { noise1, clamp01 } from "./util.js";

// Tisch reicht weit nach vorn: in Zwei-Personen-Bildern fuellt die Tischplatte (mit Wuerfeln, Zaehler) das untere Drittel
export const TABLE = { x0: -1.8, x1: 1.8, z0: -1.02, z1: 2.3, top: 0 };

const BG = "#1a1222";
const LAMP_POS = new THREE.Vector3(0, 3.1, -0.35);
const WALL_Z = -3.0;
const WIN = { x: -1.75, y: 2.25, s: 1.24 }; // Fensteroeffnung (Mitte, Seitenlaenge)

export function buildRoom(scene, SPEC) {
  const out = {};
  scene.background = new THREE.Color(BG);
  scene.fog = new THREE.Fog(BG, 6.5, 14);

  // --- Licht ---
  // nur drei billige Lichter: Himmel/Boden, Lampe mit Schatten, schwaches Fuelllicht von vorn;
  // Randlicht (warm oben, kuehl seitlich) macht das Toon-Material selbst
  const hemi = new THREE.HemisphereLight("#ffe6cc", "#4a3660", 1.55);
  scene.add(hemi);
  const lamp = new THREE.SpotLight("#ffd29a", 38, 9, 0.95, 0.75, 1.6);
  lamp.position.copy(LAMP_POS);
  lamp.target.position.set(0, 0, -0.45);
  lamp.castShadow = true;
  lamp.shadow.mapSize.set(1024, 1024);
  lamp.shadow.camera.near = 1.0;
  lamp.shadow.camera.far = 5.0;
  lamp.shadow.bias = -0.0006;
  lamp.shadow.normalBias = 0.02;
  lamp.shadow.radius = 4;
  scene.add(lamp, lamp.target);
  out.lamp = lamp;
  const fill = new THREE.DirectionalLight("#ffe8d0", 0.45);
  fill.position.set(0.8, 2.2, 4);
  scene.add(fill);

  buildTable(scene);
  buildWall(scene);
  const bake = new Baker();
  buildWindow(scene, bake, out);
  buildShelves(bake, out);
  buildManaWheel(bake, SPEC);
  const bg = bake.mesh();
  scene.add(bg);
  out.bg = bg;
  buildLamp(scene, out);
  buildDust(scene, out);
  buildProps(scene);

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 6), toon("#2a1a1e"));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -1.1, -0.5);
  scene.add(floor);

  out.update = (t) => {
    out.timeU.value = t;
    // Kerze: kaum merkliches Flackern (langsames Rauschen, +-6 %)
    const f = 1 + 0.06 * noise1(t * 1.3) + 0.025 * noise1(t * 3.7 + 9);
    out.flame.scale.set(0.052 * (1 + 0.04 * noise1(t * 2.1 + 3)), 0.11 * f, 1);
    out.candleGlow.material.opacity = 0.5 * f;
  };
  return out;
}

// ---------------------------------------------------------------------------
// Eingebackene Beleuchtung: viele statische Teile -> ein Mesh, ein Drawcall
// ---------------------------------------------------------------------------

const _c = new THREE.Color(), _p = new THREE.Vector3(), _n = new THREE.Vector3(), _l = new THREE.Vector3();
const AMB = new THREE.Color(0.62, 0.55, 0.78); // Umgebungslicht: kuehles Violett
const WARM = new THREE.Color(1.0, 0.82, 0.6); // Lampenlicht
const HAZE = new THREE.Color(BG);

class Baker {
  constructor() { this.pos = []; this.col = []; }
  /**
   * geo in lokalen Koordinaten, Matrix -> Welt. o.amb (0.5), o.lit (1.05): Anteile Umgebung/Lampe,
   * o.ao(p, n) -> Faktor (Umgebungsverdeckung), o.glow: Eigenleuchten (0..1), o.haze: Dunst (Tiefe).
   */
  add(geo, color, mtx, o = {}) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    g.applyMatrix4(mtx);
    const P = g.attributes.position, N = g.attributes.normal;
    const base = new THREE.Color(color);
    const amb = o.amb ?? 0.5, lit = o.lit ?? 1.05, haze = o.haze ?? 0.12, glow = o.glow ?? 0;
    for (let i = 0; i < P.count; i++) {
      _p.fromBufferAttribute(P, i);
      _n.fromBufferAttribute(N, i).normalize();
      _l.subVectors(LAMP_POS, _p);
      const d2 = _l.lengthSq();
      _l.normalize();
      const ndl = Math.max(0, _n.dot(_l));
      const fall = 1 / (1 + 0.09 * d2);
      // drei weiche Stufen wie das Toon-Material, aber ohne harte Kanten (Hintergrund = leicht "unscharf")
      const s = smoothStep(0.05, 0.35, ndl) * 0.55 + smoothStep(0.45, 0.8, ndl) * 0.45;
      const ao = o.ao ? o.ao(_p, _n) : 1;
      const kAmb = amb * (0.75 + 0.25 * Math.max(0, _n.y) + 0.12 * Math.max(0, _n.z));
      const kLit = lit * s * fall * 2.2;
      _c.setRGB(
        base.r * (AMB.r * kAmb + WARM.r * kLit) * ao + glow * base.r,
        base.g * (AMB.g * kAmb + WARM.g * kLit) * ao + glow * base.g,
        base.b * (AMB.b * kAmb + WARM.b * kLit) * ao + glow * base.b
      );
      _c.lerp(HAZE, haze);
      this.pos.push(_p.x, _p.y, _p.z);
      this.col.push(_c.r, _c.g, _c.b);
    }
    g.dispose();
  }
  box(w, h, d, color, x, y, z, o = {}) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(o.rx ?? 0, o.ry ?? 0, o.rz ?? 0)), new THREE.Vector3(1, 1, 1));
    this.add(new THREE.BoxGeometry(w, h, d), color, m, o);
  }
  mesh() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true }));
    m.matrixAutoUpdate = false;
    return m;
  }
}
const smoothStep = (a, b, x) => { const k = clamp01((x - a) / (b - a)); return k * k * (3 - 2 * k); };
const M = (x, y, z, rx = 0, ry = 0, rz = 0, s = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), typeof s === "number" ? new THREE.Vector3(s, s, s) : s);

// ---------------------------------------------------------------------------
// Tisch und Spielmatte
// ---------------------------------------------------------------------------

function buildTable(scene) {
  const T = TABLE;
  const w = T.x1 - T.x0, d = T.z1 - T.z0;
  // Holz: Planken (laengs x) mit eigener Toenung, Maserung mit Aesten, Fugen, zu den Kanten dunkler
  const woodTex = canvasTex(1024, 1024, (g, W, H) => {
    const r = rng(7);
    const planks = 8;
    for (let k = 0; k < planks; k++) {
      const y0 = (k * H) / planks, ph = H / planks;
      const tone = [[150, 98, 64], [140, 90, 58], [156, 104, 70], [134, 86, 56], [146, 96, 62], [152, 101, 66], [138, 89, 57], [148, 97, 63]][k];
      g.fillStyle = `rgb(${tone[0]},${tone[1]},${tone[2]})`;
      g.fillRect(0, y0, W, ph);
      // Maserung: lange, leicht wellige Linien
      for (let i = 0; i < 26; i++) {
        const yy = y0 + r() * ph;
        g.strokeStyle = `rgba(${70 + r() * 30},${36 + r() * 18},18,${0.08 + r() * 0.14})`;
        g.lineWidth = 0.8 + r() * 2.4;
        g.beginPath();
        const amp = 2 + r() * 4, fr = 0.004 + r() * 0.008, off = r() * 100;
        for (let x = -10; x <= W + 10; x += 16) g.lineTo(x, yy + Math.sin(x * fr + off) * amp);
        g.stroke();
      }
      // Ast mit Ringen
      if (r() < 0.7) {
        const ax = 80 + r() * (W - 160), ay = y0 + ph * (0.3 + r() * 0.4);
        for (let ring = 5; ring >= 1; ring--) {
          g.strokeStyle = `rgba(70,36,18,${0.1 + 0.05 * (5 - ring)})`;
          g.lineWidth = 1.5;
          g.beginPath();
          g.ellipse(ax, ay, ring * 9, ring * 3.2, 0, 0, Math.PI * 2);
          g.stroke();
        }
        g.fillStyle = "rgba(60,30,14,.45)";
        g.beginPath(); g.ellipse(ax, ay, 6, 2.4, 0, 0, Math.PI * 2); g.fill();
      }
      // Fuge + Lichtkante
      g.fillStyle = "rgba(38,18,9,.55)";
      g.fillRect(0, y0, W, 3);
      g.fillStyle = "rgba(255,220,170,.08)";
      g.fillRect(0, y0 + 3, W, 2);
      // Stossfuge irgendwo in der Planke
      const jx = r() * W;
      g.fillStyle = "rgba(38,18,9,.4)";
      g.fillRect(jx, y0, 3, ph);
    }
    // eingebackene Umgebungsverdeckung zu den Tischkanten
    const v = g.createRadialGradient(W / 2, H * 0.28, W * 0.18, W / 2, H * 0.4, W * 0.85);
    v.addColorStop(0, "rgba(20,8,4,0)");
    v.addColorStop(1, "rgba(20,8,4,.42)");
    g.fillStyle = v;
    g.fillRect(0, 0, W, H);
  });
  woodTex.anisotropy = 4;
  const woodMat = new THREE.MeshToonMaterial({ map: woodTex, gradientMap: toon("#fff").gradientMap });
  const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), [toon("#6e4129"), toon("#6e4129"), woodMat, toon("#5a341f"), toon("#7a4a2e"), toon("#7a4a2e")]);
  top.position.set((T.x0 + T.x1) / 2, -0.05, (T.z0 + T.z1) / 2);
  top.receiveShadow = true;
  scene.add(top);
  // vordere Kante (abgerundet)
  const lip = toonMesh(new THREE.CapsuleGeometry(0.06, w - 0.1, 4, 12), "#8a5636", { ow: 0.01 });
  lip.rotation.z = Math.PI / 2;
  lip.position.set(0, -0.04, T.z1);
  scene.add(lip);
  const apron = new THREE.Mesh(new THREE.BoxGeometry(w - 0.1, 0.5, d - 0.2), toon("#4a2a18"));
  apron.position.set(0, -0.35, (T.z0 + T.z1) / 2);
  scene.add(apron);

  // Spielmatte: Filz mit eigenem, zurueckhaltendem Motiv (Mondsichel-Kreis, Sternbilder, Ecken-Ornamente)
  const mw = 2.7, md = 1.12, rr = 0.08;
  const matTex = canvasTex(1024, 425, (g, W, H) => {
    const gr = g.createRadialGradient(W / 2, H / 2, 30, W / 2, H / 2, W * 0.62);
    gr.addColorStop(0, "#2f7158");
    gr.addColorStop(1, "#1a4536");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    const r = rng(3);
    // Filzstruktur: feine helle und dunkle Fasern
    for (let i = 0; i < 14000; i++) {
      const lt = r() < 0.5;
      g.fillStyle = lt ? `rgba(220,255,235,${r() * 0.04})` : `rgba(0,20,10,${r() * 0.06})`;
      const a = r() * Math.PI, l = 1 + r() * 3;
      g.save(); g.translate(r() * W, r() * H); g.rotate(a); g.fillRect(-l / 2, 0, l, 1); g.restore();
    }
    const ink = "rgba(190,240,215,";
    // Mitte: Kreis mit Mondsichel und fuenf Punkten (eigenes Motiv)
    const cx = W / 2, cy = H / 2;
    g.strokeStyle = ink + ".10)";
    g.lineWidth = 3;
    g.beginPath(); g.arc(cx, cy, 128, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 1.5;
    g.beginPath(); g.arc(cx, cy, 116, 0, Math.PI * 2); g.stroke();
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      g.beginPath(); g.moveTo(cx + Math.cos(a) * 116, cy + Math.sin(a) * 116); g.lineTo(cx + Math.cos(a) * (k % 2 ? 108 : 100), cy + Math.sin(a) * (k % 2 ? 108 : 100)); g.stroke();
    }
    g.fillStyle = ink + ".09)";
    for (let k = 0; k < 5; k++) {
      const a = -Math.PI / 2 + (k * 2 * Math.PI) / 5;
      g.beginPath(); g.arc(cx + Math.cos(a) * 150, cy + Math.sin(a) * 150, 9, 0, Math.PI * 2); g.fill();
    }
    g.save();
    g.beginPath(); g.arc(cx, cy, 58, 0, Math.PI * 2); g.arc(cx + 24, cy - 12, 52, 0, Math.PI * 2, true); g.fill("evenodd");
    g.restore();
    // Sternbilder (ein paar verbundene Punkte) links und rechts
    const constel = (pts) => {
      g.strokeStyle = ink + ".07)"; g.lineWidth = 1.5;
      g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke();
      g.fillStyle = ink + ".12)";
      pts.forEach(([x, y]) => { g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fill(); });
    };
    constel([[150, 120], [210, 160], [260, 140], [300, 210], [250, 270]]);
    constel([[760, 300], [820, 250], [880, 280], [910, 200]]);
    // Ecken-Ornamente
    g.strokeStyle = ink + ".14)"; g.lineWidth = 2.5;
    [[44, 44, 1, 1], [W - 44, 44, -1, 1], [44, H - 44, 1, -1], [W - 44, H - 44, -1, -1]].forEach(([x, y, sx, sy]) => {
      g.beginPath(); g.moveTo(x, y + sy * 46); g.quadraticCurveTo(x, y, x + sx * 46, y); g.stroke();
      g.beginPath(); g.arc(x + sx * 14, y + sy * 14, 4, 0, Math.PI * 2); g.stroke();
    });
    // genaehter Rand
    g.strokeStyle = "rgba(170,225,198,.32)";
    g.lineWidth = 4;
    g.setLineDash([18, 12]);
    g.strokeRect(22, 22, W - 44, H - 44);
    g.setLineDash([]);
  });
  const matShape = new THREE.Shape();
  matShape.moveTo(-mw / 2 + rr, -md / 2);
  matShape.lineTo(mw / 2 - rr, -md / 2); matShape.quadraticCurveTo(mw / 2, -md / 2, mw / 2, -md / 2 + rr);
  matShape.lineTo(mw / 2, md / 2 - rr); matShape.quadraticCurveTo(mw / 2, md / 2, mw / 2 - rr, md / 2);
  matShape.lineTo(-mw / 2 + rr, md / 2); matShape.quadraticCurveTo(-mw / 2, md / 2, -mw / 2, md / 2 - rr);
  matShape.lineTo(-mw / 2, -md / 2 + rr); matShape.quadraticCurveTo(-mw / 2, -md / 2, -mw / 2 + rr, -md / 2);
  const matGeo = new THREE.ShapeGeometry(matShape, 6);
  const uv = matGeo.attributes.uv, mp = matGeo.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, mp.getX(i) / mw + 0.5, mp.getY(i) / md + 0.5);
  const mat = new THREE.Mesh(matGeo, new THREE.MeshToonMaterial({ map: matTex, gradientMap: toon("#fff").gradientMap }));
  mat.rotation.x = -Math.PI / 2;
  mat.position.set(0, 0.003, -0.22);
  mat.receiveShadow = true;
  scene.add(mat);
}

// ---------------------------------------------------------------------------
// Wand (mit Fensteroeffnung): Tapete, Vertaefelung, Licht und Schatten eingebacken
// ---------------------------------------------------------------------------

const WALL = { x0: -4.5, x1: 4.5, y0: -1.4, y1: 4.6 };
function buildWall(scene) {
  const W = 1536, H = 1024;
  const px = (x) => ((x - WALL.x0) / (WALL.x1 - WALL.x0)) * W;
  const py = (y) => (1 - (y - WALL.y0) / (WALL.y1 - WALL.y0)) * H;
  const S = W / (WALL.x1 - WALL.x0); // Pixel je Meter
  const tex = canvasTex(W, H, (g) => {
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#1f1832");
    gr.addColorStop(py(2.6) / H, "#3c2b52");
    gr.addColorStop(py(1.0) / H, "#4a3458");
    gr.addColorStop(1, "#3a2846");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    // Tapete: kleine vierzackige Sterne und Punkte im versetzten Raster (eigenes Muster)
    const step = 0.3 * S;
    for (let row = 0, y = 0; y < H + step; row++, y += step * 0.866) {
      for (let x = row % 2 ? step / 2 : 0; x < W + step; x += step) {
        g.fillStyle = "rgba(255,226,190,.055)";
        g.beginPath();
        const a = step * 0.16, b = step * 0.045;
        g.moveTo(x, y - a); g.quadraticCurveTo(x + b, y - b, x + a, y); g.quadraticCurveTo(x + b, y + b, x, y + a);
        g.quadraticCurveTo(x - b, y + b, x - a, y); g.quadraticCurveTo(x - b, y - b, x, y - a);
        g.fill();
        g.fillStyle = "rgba(255,226,190,.04)";
        g.beginPath(); g.arc(x + step / 2, y, step * 0.025, 0, Math.PI * 2); g.fill();
      }
    }
    // feine senkrechte Streifen
    g.fillStyle = "rgba(0,0,0,.035)";
    for (let x = 0; x < W; x += step / 2) g.fillRect(x, 0, 2, H);
    // Vertaefelung unten (unter der Tischkante meist verdeckt) mit Leiste
    const wy = py(0.62);
    g.fillStyle = "#38222f";
    g.fillRect(0, wy, W, H - wy);
    g.fillStyle = "rgba(0,0,0,.18)";
    for (let x = px(-4.3); x < W; x += 0.9 * S) g.fillRect(x, wy + 0.12 * S, 0.74 * S, 0.5 * S);
    g.fillStyle = "#5a3a40";
    g.fillRect(0, wy - 0.05 * S, W, 0.07 * S);
    g.fillStyle = "rgba(255,210,170,.16)";
    g.fillRect(0, wy - 0.05 * S, W, 3);
    // weiche Schatten der Regalbretter und des Mana-Rads (Lampe oben vorn -> Schatten nach unten)
    g.save();
    g.filter = "blur(9px)";
    g.fillStyle = "rgba(12,6,16,.42)";
    SHELVES.forEach((s) => g.fillRect(px(s.x - s.w / 2 + 0.03), py(s.y - 0.02), s.w * S, 0.2 * S));
    g.fillStyle = "rgba(12,6,16,.32)";
    g.fillRect(px(1.75 - 0.5), py(2.85 - 0.1), 1.05 * S, 1.12 * S);
    // Fensterbank-Schatten und Vorhang-Schatten
    g.fillRect(px(WIN.x - 0.78), py(WIN.y - WIN.s / 2 - 0.08), 1.56 * S, 0.14 * S);
    g.restore();
    // eingebackener Lichtkegel der Lampe
    const lg = g.createRadialGradient(px(0), py(1.75), 10, px(0), py(1.75), 2.7 * S);
    lg.addColorStop(0, "rgba(255,190,120,.36)");
    lg.addColorStop(0.45, "rgba(255,160,100,.14)");
    lg.addColorStop(1, "rgba(255,160,100,0)");
    g.fillStyle = lg;
    g.fillRect(0, 0, W, H);
    // kuehles Mondlicht um das Fenster
    const mg = g.createRadialGradient(px(WIN.x), py(WIN.y), WIN.s * 0.4 * S, px(WIN.x), py(WIN.y), 1.5 * S);
    mg.addColorStop(0, "rgba(130,150,255,.13)");
    mg.addColorStop(1, "rgba(130,150,255,0)");
    g.fillStyle = mg;
    g.fillRect(0, 0, W, H);
    // Umgebungsverdeckung: zur Decke und zu den Seiten dunkler
    const top = g.createLinearGradient(0, 0, 0, py(3.0));
    top.addColorStop(0, "rgba(8,4,14,.55)");
    top.addColorStop(1, "rgba(8,4,14,0)");
    g.fillStyle = top;
    g.fillRect(0, 0, W, py(3.0));
    const side = g.createLinearGradient(0, 0, W, 0);
    side.addColorStop(0, "rgba(8,4,14,.45)");
    side.addColorStop(0.25, "rgba(8,4,14,0)");
    side.addColorStop(0.75, "rgba(8,4,14,0)");
    side.addColorStop(1, "rgba(8,4,14,.45)");
    g.fillStyle = side;
    g.fillRect(0, 0, W, H);
  });
  const shape = new THREE.Shape();
  shape.moveTo(WALL.x0, WALL.y0); shape.lineTo(WALL.x1, WALL.y0); shape.lineTo(WALL.x1, WALL.y1); shape.lineTo(WALL.x0, WALL.y1); shape.lineTo(WALL.x0, WALL.y0);
  const h = WIN.s / 2, hole = new THREE.Path();
  hole.moveTo(WIN.x - h, WIN.y - h); hole.lineTo(WIN.x - h, WIN.y + h); hole.lineTo(WIN.x + h, WIN.y + h); hole.lineTo(WIN.x + h, WIN.y - h); hole.lineTo(WIN.x - h, WIN.y - h);
  shape.holes.push(hole);
  const geo = new THREE.ShapeGeometry(shape, 1);
  const uv = geo.attributes.uv, p = geo.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (p.getX(i) - WALL.x0) / (WALL.x1 - WALL.x0), (p.getY(i) - WALL.y0) / (WALL.y1 - WALL.y0));
  const wall = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex }));
  wall.position.z = WALL_Z;
  scene.add(wall);
}

// ---------------------------------------------------------------------------
// Fenster: Himmel und Huegel liegen HINTER der Wand (echte Parallaxe), Sterne funkeln langsam
// ---------------------------------------------------------------------------

function buildWindow(scene, bake, out) {
  const h = WIN.s / 2, depth = 0.3;
  // Laibung (innen), Rahmen, Sprossen, Fensterbank
  const jamb = "#2a1e36";
  bake.box(WIN.s + 0.02, 0.04, depth, jamb, WIN.x, WIN.y + h + 0.02, WALL_Z - depth / 2, { amb: 0.35, haze: 0.18 });
  bake.box(WIN.s + 0.02, 0.04, depth, jamb, WIN.x, WIN.y - h - 0.02, WALL_Z - depth / 2, { amb: 0.5, haze: 0.18 });
  bake.box(0.04, WIN.s, depth, jamb, WIN.x - h - 0.02, WIN.y, WALL_Z - depth / 2, { amb: 0.42, haze: 0.18 });
  bake.box(0.04, WIN.s, depth, jamb, WIN.x + h + 0.02, WIN.y, WALL_Z - depth / 2, { amb: 0.42, haze: 0.18 });
  const fr = "#3b2838";
  const zf = WALL_Z + 0.03;
  bake.box(WIN.s + 0.2, 0.1, 0.06, fr, WIN.x, WIN.y + h + 0.05, zf);
  bake.box(0.1, WIN.s + 0.1, 0.06, fr, WIN.x - h - 0.05, WIN.y, zf);
  bake.box(0.1, WIN.s + 0.1, 0.06, fr, WIN.x + h + 0.05, WIN.y, zf);
  bake.box(WIN.s + 0.36, 0.06, 0.22, "#5a3a40", WIN.x, WIN.y - h - 0.03, WALL_Z + 0.09);
  // Sprossen etwas hinter der Wandflaeche (in der Laibung)
  const zm = WALL_Z - 0.12;
  bake.box(WIN.s, 0.045, 0.04, fr, WIN.x, WIN.y, zm, { amb: 0.4 });
  bake.box(0.045, WIN.s, 0.04, fr, WIN.x, WIN.y, zm, { amb: 0.4 });
  // kleiner Kaktus auf der Fensterbank (vor dem Mond-Hintergrund als Silhouette)
  bake.add(new THREE.CylinderGeometry(0.07, 0.055, 0.1, 10), "#b4573a", M(WIN.x + 0.38, WIN.y - h + 0.05, WALL_Z + 0.08));
  bake.add(new THREE.CapsuleGeometry(0.04, 0.12, 3, 8), "#4f8a5a", M(WIN.x + 0.38, WIN.y - h + 0.2, WALL_Z + 0.08));
  bake.add(new THREE.CapsuleGeometry(0.025, 0.05, 3, 6), "#4f8a5a", M(WIN.x + 0.43, WIN.y - h + 0.22, WALL_Z + 0.08, 0, 0, -0.9));

  // Vorhaenge (Faltenwurf per Normalen eingebacken) und Stange
  const rodY = WIN.y + h + 0.22;
  bake.add(new THREE.CylinderGeometry(0.018, 0.018, WIN.s + 1.0, 8), "#c7973c", M(WIN.x, rodY, WALL_Z + 0.12, 0, 0, Math.PI / 2), { lit: 1.3 });
  [-1, 1].forEach((sx) => {
    bake.add(new THREE.SphereGeometry(0.04, 10, 8), "#c7973c", M(WIN.x + sx * (WIN.s / 2 + 0.5), rodY, WALL_Z + 0.12), { lit: 1.3 });
    const cw = 0.36, ch = 1.62;
    const cg = new THREE.PlaneGeometry(cw, ch, 18, 12);
    const cp = cg.attributes.position;
    for (let i = 0; i < cp.count; i++) {
      const x = cp.getX(i), y = cp.getY(i);
      const v = (ch / 2 - y) / ch; // 0 oben .. 1 unten
      // Raffung bei 60 % Hoehe: zur Wandseite zusammengezogen
      const gather = 1 - 0.45 * Math.exp(-Math.pow((v - 0.62) / 0.16, 2));
      const xx = (x - sx * cw / 2) * gather + sx * cw / 2;
      cp.setXYZ(i, xx, y, Math.sin((x / cw) * Math.PI * 7 + sx) * 0.035 * (0.6 + 0.6 * v) + 0.02);
    }
    cg.computeVertexNormals();
    const cx = WIN.x + sx * (WIN.s / 2 + 0.3);
    bake.add(cg, "#8a3442", M(cx, rodY - ch / 2 - 0.02, WALL_Z + 0.1), { lit: 1.1, ao: (p) => 0.75 + 0.25 * clamp01((p.y - (rodY - ch)) / 0.5) });
    // Raffhalter
    bake.box(0.17, 0.035, 0.09, "#c7973c", cx + sx * 0.085, rodY - ch * 0.62, WALL_Z + 0.13, { lit: 1.3 });
  });

  // Himmel: Verlauf, Mond mit Schein, zarte Wolken (eingebacken)
  const skyTex = canvasTex(512, 512, (g, W, H) => {
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#141a44");
    gr.addColorStop(0.55, "#2b2a6a");
    gr.addColorStop(1, "#5a3f80");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    const mx = W * 0.6, my = H * 0.33, mr = 34;
    const halo = g.createRadialGradient(mx, my, mr * 0.8, mx, my, mr * 4.2);
    halo.addColorStop(0, "rgba(255,240,200,.35)");
    halo.addColorStop(1, "rgba(255,240,200,0)");
    g.fillStyle = halo;
    g.fillRect(0, 0, W, H);
    // Mondsichel: Scheibe minus versetzte Scheibe (eigene Ebene, damit der Verlauf durchscheint)
    const mc = document.createElement("canvas");
    mc.width = mc.height = 128;
    const m = mc.getContext("2d");
    m.fillStyle = "#fff1c4";
    m.beginPath(); m.arc(64, 64, mr, 0, Math.PI * 2); m.fill();
    m.globalCompositeOperation = "destination-out";
    m.beginPath(); m.arc(64 - 17, 64 - 9, mr * 0.88, 0, Math.PI * 2); m.fill();
    g.drawImage(mc, mx - 64, my - 64);
    // Wolkenschleier
    g.save();
    g.filter = "blur(6px)";
    g.fillStyle = "rgba(200,190,255,.09)";
    [[0.25, 0.5, 120, 14], [0.7, 0.58, 150, 12], [0.45, 0.66, 110, 10]].forEach(([x, y, rw, rh]) => { g.beginPath(); g.ellipse(x * W, y * H, rw, rh, 0, 0, Math.PI * 2); g.fill(); });
    g.restore();
  });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 3.2), new THREE.MeshBasicMaterial({ map: skyTex, fog: false }));
  sky.position.set(WIN.x, WIN.y + 0.1, WALL_Z - 0.75);
  scene.add(sky);
  // Huegel mit Tannen und einem erleuchteten Fenster in der Ferne
  const hillTex = canvasTex(512, 256, (g, W, H) => {
    const r = rng(21);
    const ridge = (base, amp, col, seed) => {
      g.fillStyle = col;
      g.beginPath(); g.moveTo(0, H);
      for (let x = 0; x <= W; x += 8) g.lineTo(x, base + Math.sin(x * 0.012 + seed) * amp + Math.sin(x * 0.031 + seed * 2) * amp * 0.4);
      g.lineTo(W, H); g.fill();
    };
    ridge(H * 0.42, 14, "#2a2756", 1);
    ridge(H * 0.6, 12, "#1b1a3e", 4);
    g.fillStyle = "#151332";
    for (let k = 0; k < 14; k++) {
      const x = r() * W, b = H * 0.62 + Math.sin(x * 0.012 + 4) * 12, th = 20 + r() * 26;
      g.beginPath(); g.moveTo(x, b - th); g.lineTo(x + th * 0.32, b + 4); g.lineTo(x - th * 0.32, b + 4); g.fill();
    }
    // Haeuschen mit warmem Fenster
    const hx = W * 0.3, hy = H * 0.52;
    g.fillStyle = "#1b1a3e";
    g.fillRect(hx, hy, 26, 18);
    g.beginPath(); g.moveTo(hx - 4, hy); g.lineTo(hx + 13, hy - 12); g.lineTo(hx + 30, hy); g.fill();
    g.fillStyle = "#ffc874";
    g.fillRect(hx + 9, hy + 6, 7, 6);
  });
  hillTex.anisotropy = 1;
  const hills = new THREE.Mesh(new THREE.PlaneGeometry(3.0, 1.5), new THREE.MeshBasicMaterial({ map: hillTex, fog: false, transparent: false, alphaTest: 0.5 }));
  hills.position.set(WIN.x, WIN.y - 0.62, WALL_Z - 0.4);
  scene.add(hills);
  // Sterne: ein Punkte-Drawcall, langsames Funkeln aus der Zeit (uTime)
  out.timeU = { value: 0 };
  const r = rng(11), sp = [], ph = [];
  for (let i = 0; i < 46; i++) {
    let x, y;
    do { x = (r() - 0.5) * 2.2; y = (r() - 0.3) * 1.5; } while (Math.hypot(x - 0.3, y - 0.45) < 0.32);
    sp.push(WIN.x + x, WIN.y + 0.1 + y, WALL_Z - 0.72);
    ph.push(r() * 6.28, 0.4 + r() * 0.9, 1.4 + r() * 2.2);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
  sg.setAttribute("ph", new THREE.Float32BufferAttribute(ph, 3));
  const stars = new THREE.Points(sg, new THREE.ShaderMaterial({
    uniforms: { uTime: out.timeU },
    vertexShader: `attribute vec3 ph; uniform float uTime; varying float vA;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        vA = 0.55 + 0.45 * sin(uTime * ph.y + ph.x); gl_PointSize = ph.z * (8.0 / -mv.z) * (0.75 + 0.25 * vA); }`,
    fragmentShader: `varying float vA; void main() { vec2 d = gl_PointCoord - 0.5; float a = 1.0 - smoothstep(0.0, 0.5, length(d)); gl_FragColor = vec4(vec3(1.0, 0.97, 0.88) * a * vA, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  }));
  stars.frustumCulled = false;
  scene.add(stars);
}

// ---------------------------------------------------------------------------
// Regale: Buecher (Hoehen, Farben, Ruecken-Baender), Stapel, Deckboxen, Pflanze, Kerze
// ---------------------------------------------------------------------------

const SHELVES = [{ x: 0.2, y: 1.7, w: 1.9 }, { x: 0.3, y: 1.05, w: 1.9 }];
const BOOK_COLS = ["#8e3b46", "#3d5a8a", "#c7973c", "#46744f", "#6b4a8a", "#b4573a", "#2f6f73", "#d8c8a0", "#5a3a2a", "#7a8a9a"];
const DECK_COLS = ["#e8dcb8", "#3d6fb0", "#3a3236", "#b84a3a", "#3f8a55", "#a7822f"];

function buildShelves(bake, out) {
  const z = WALL_Z + 0.2;
  SHELVES.forEach((s, si) => {
    const r = rng(5 + si * 13);
    const x0 = s.x - s.w / 2, x1 = s.x + s.w / 2;
    bake.box(s.w + 0.08, 0.06, 0.36, "#6b4028", s.x, s.y, z, { lit: 1.2 });
    // Konsolen
    [x0 + 0.15, x1 - 0.15].forEach((bx) => bake.box(0.05, 0.16, 0.22, "#4e2e1e", bx, s.y - 0.11, z - 0.06));
    const by = s.y + 0.03;
    // Bodennahe Verdeckung: Buecher unten dunkler
    const aoBook = (p) => 0.62 + 0.38 * clamp01((p.y - by) / 0.3);
    let x = x0 + 0.06;
    let item = 0;
    while (x < x1 - 0.1) {
      const roll = r();
      item++;
      if (si === 0 && item === 9) {
        // Kerze in Messinghalter (Flamme: Sprite, siehe update)
        bake.add(new THREE.CylinderGeometry(0.06, 0.07, 0.025, 14), "#c7973c", M(x + 0.08, by + 0.012, z + 0.04), { lit: 1.3 });
        bake.add(new THREE.CylinderGeometry(0.03, 0.03, 0.16, 12), "#f1e4c8", M(x + 0.08, by + 0.105, z + 0.04), { glow: 0.12 });
        out.candleAt = new THREE.Vector3(x + 0.08, by + 0.235, z + 0.04);
        x += 0.2;
      } else if (si === 0 && item === 4) {
        // Topfpflanze
        bake.add(new THREE.CylinderGeometry(0.08, 0.06, 0.13, 12), "#b4573a", M(x + 0.09, by + 0.065, z));
        for (let k = 0; k < 7; k++) {
          const a = (k / 7) * Math.PI * 2;
          bake.add(new THREE.SphereGeometry(0.06, 8, 6), k % 2 ? "#4f8a5a" : "#3f7550", M(x + 0.09 + Math.cos(a) * 0.05, by + 0.17 + (k % 3) * 0.03, z + Math.sin(a) * 0.05, 0, a, 0.5, new THREE.Vector3(0.7, 1.3, 0.5)));
        }
        x += 0.2;
      } else if (roll < 0.14) {
        // Deckbox mit Deckel-Kante und Etikett
        const c = DECK_COLS[Math.floor(r() * DECK_COLS.length)];
        bake.box(0.17, 0.22, 0.2, c, x + 0.085, by + 0.11, z);
        bake.box(0.175, 0.03, 0.205, "#20161c", x + 0.085, by + 0.19, z, { amb: 0.4 });
        bake.box(0.1, 0.05, 0.005, "#efe6d0", x + 0.085, by + 0.1, z + 0.1);
        x += 0.19;
      } else if (roll < 0.24) {
        // liegender Stapel
        let yy = by;
        const n = 2 + Math.floor(r() * 3);
        for (let k = 0; k < n; k++) {
          const th = 0.035 + r() * 0.025, bw = 0.2 + r() * 0.06;
          bake.box(bw, th, 0.24, BOOK_COLS[Math.floor(r() * BOOK_COLS.length)], x + 0.13 + (r() - 0.5) * 0.02, yy + th / 2, z, { ry: (r() - 0.5) * 0.2, ao: aoBook });
          yy += th;
        }
        x += 0.28;
      } else {
        // stehendes Buch, ab und zu angelehnt; Ruecken mit Baendern
        const bw = 0.045 + r() * 0.06, bh = 0.24 + r() * 0.17;
        const c = BOOK_COLS[Math.floor(r() * BOOK_COLS.length)];
        const lean = r() < 0.1 ? 0.22 : 0;
        const cx = x + bw / 2 + (lean ? Math.sin(lean) * bh * 0.5 : 0);
        const cy = by + (lean ? Math.cos(lean) * bh : bh) / 2;
        bake.box(bw, bh, 0.25, c, cx, cy, z, { rz: -lean, ao: aoBook });
        if (!lean && r() < 0.6) {
          const band = r() < 0.5 ? "#d8b45a" : "#20161c";
          bake.box(bw + 0.004, 0.012, 0.004, band, cx, by + bh * 0.82, z + 0.126, { lit: 1.3 });
          bake.box(bw + 0.004, 0.012, 0.004, band, cx, by + bh * 0.16, z + 0.126, { lit: 1.3 });
          if (bw > 0.07) bake.box(bw * 0.55, 0.05, 0.004, "#efe2c0", cx, by + bh * 0.55, z + 0.126, { amb: 0.4 });
        }
        x += bw + (lean ? Math.sin(lean) * bh + 0.01 : 0.006);
      }
    }
  });
}

function buildManaWheel(bake, SPEC) {
  // Bild mit goldenem Rahmen, fuenf Mana-Kugeln (aktive leuchten leicht)
  const MANA = { W: "#f3dc98", U: "#78aee6", B: "#8a7f8c", R: "#e57a5e", G: "#79b98a" };
  const cx = 1.75, cy = 2.3, z = WALL_Z + 0.04;
  bake.box(1.16, 1.16, 0.04, "#a7822f", cx, cy, z, { lit: 1.3 });
  bake.box(1.04, 1.04, 0.05, "#2c2238", cx, cy, z + 0.01, { amb: 0.55 });
  bake.add(new THREE.TorusGeometry(0.32, 0.012, 6, 40), "#a7822f", M(cx, cy, z + 0.04), { lit: 1.2 });
  ["W", "U", "B", "R", "G"].forEach((k, i) => {
    const a = -Math.PI / 2 - (i * 2 * Math.PI) / 5;
    const on = !SPEC.colors.length || SPEC.colors.includes(k);
    bake.add(new THREE.SphereGeometry(0.13, 18, 12), MANA[k], M(cx + Math.cos(a) * 0.32, cy - Math.sin(a) * 0.32, z + 0.08, 0, 0, 0, new THREE.Vector3(1, 1, 0.5)), { glow: on ? 0.1 : 0, amb: on ? 0.42 : 0.3, lit: on ? 0.75 : 0.5, haze: on ? 0.08 : 0.25 });
  });
}

// ---------------------------------------------------------------------------
// Lampe, Staub im Lichtkegel, Kerzenflamme
// ---------------------------------------------------------------------------

function buildLamp(scene, out) {
  const lampG = new THREE.Group();
  const shade = toonMesh(new THREE.ConeGeometry(0.42, 0.34, 28, 1, true), "#2f5a46", { ow: 0.012, side: THREE.DoubleSide });
  lampG.add(shade);
  const inner = new THREE.Mesh(new THREE.ConeGeometry(0.41, 0.33, 28, 1, true), new THREE.MeshBasicMaterial({ color: "#ffe2a8", side: THREE.BackSide }));
  lampG.add(inner);
  const brass = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.014, 6, 32), toon("#c7973c"));
  brass.rotation.x = Math.PI / 2;
  brass.position.y = -0.17;
  lampG.add(brass);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12), new THREE.MeshBasicMaterial({ color: "#fff4d6" }));
  bulb.position.y = -0.14;
  lampG.add(bulb);
  const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 2.5, 6), toon("#1a1216"));
  cord.position.y = 1.4;
  lampG.add(cord);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: "#ffcf8a", transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.7 }));
  halo.scale.set(1.3, 1.3, 1);
  halo.position.y = -0.18;
  lampG.add(halo);
  lampG.position.set(0, 3.35, -0.35);
  scene.add(lampG);
  out.lampG = lampG;

  // Kerze auf dem Regal: Flamme (Sprite) + Schein
  if (!out.candleAt) out.candleAt = new THREE.Vector3(0.9, 1.97, WALL_Z + 0.24);
  const flame = new THREE.Sprite(new THREE.SpriteMaterial({ map: flameTex(), color: "#ffffff", transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  flame.position.copy(out.candleAt);
  flame.center.set(0.5, 0.15);
  flame.position.y -= 0.03;
  scene.add(flame);
  out.flame = flame;
  const cglow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color: "#ffb35a", transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.5 }));
  cglow.position.copy(out.candleAt);
  cglow.scale.set(0.5, 0.5, 1);
  scene.add(cglow);
  out.candleGlow = cglow;
}

function flameTex() {
  const c = document.createElement("canvas");
  c.width = 32; c.height = 64;
  const g = c.getContext("2d");
  const gr = g.createRadialGradient(16, 44, 1, 16, 40, 26);
  gr.addColorStop(0, "rgba(255,255,230,1)");
  gr.addColorStop(0.35, "rgba(255,200,90,.9)");
  gr.addColorStop(1, "rgba(255,120,30,0)");
  g.fillStyle = gr;
  g.beginPath();
  g.moveTo(16, 2); g.quadraticCurveTo(30, 36, 16, 60); g.quadraticCurveTo(2, 36, 16, 2);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Staubkoernchen im Lichtkegel: ein Punkte-Drawcall, sehr langsame Drift (reine Funktion von uTime) */
function buildDust(scene, out) {
  const r = rng(99), pos = [], ph = [];
  const N = 56;
  for (let i = 0; i < N; i++) {
    const y = 0.35 + r() * 2.3; // Hoehe ueber dem Tisch
    const rad = (3.1 - y) * 0.75 * Math.sqrt(r()); // Kegel unter der Lampe
    const a = r() * Math.PI * 2;
    pos.push(LAMP_POS.x + Math.cos(a) * rad, y, -0.45 + Math.sin(a) * rad * 0.9 - 0.35);
    ph.push(r() * 6.28, 0.6 + r() * 1.4, r());
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("ph", new THREE.Float32BufferAttribute(ph, 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { uTime: out.timeU },
    vertexShader: `attribute vec3 ph; uniform float uTime; varying float vA;
      void main() {
        vec3 p = position;
        float t = uTime;
        // langsames Schweben: ~2 cm/s seitlich, sehr langsames Sinken mit Rueckkehr (periodisch, kein Sprung)
        p.x += sin(t * 0.21 * ph.y + ph.x) * 0.09 + sin(t * 0.07 + ph.x * 2.0) * 0.05;
        p.z += cos(t * 0.17 * ph.y + ph.x * 1.3) * 0.07;
        p.y += sin(t * 0.11 + ph.x * 3.0) * 0.12;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        // im Kegel hell, zum Rand und nach unten (vom Licht weg) schwaecher; Glitzern sehr langsam
        float rr = length(p.xz - vec2(${LAMP_POS.x.toFixed(2)}, -0.8)) / max(0.15, (3.1 - p.y) * 0.75);
        vA = (1.0 - smoothstep(0.35, 1.0, rr)) * (0.45 + 0.55 * sin(t * 0.5 * ph.y + ph.x * 5.0) * sin(t * 0.5 * ph.y + ph.x * 5.0)) * (0.5 + 0.5 * ph.z);
        gl_PointSize = clamp(26.0 / -mv.z, 2.5, 7.0);
      }`,
    fragmentShader: `varying float vA; void main() { float d = length(gl_PointCoord - 0.5); float a = 1.0 - smoothstep(0.1, 0.5, d); gl_FragColor = vec4(vec3(1.0, 0.86, 0.62) * a * vA * 0.7, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });
  const dust = new THREE.Points(g, m);
  dust.frustumCulled = false;
  dust.renderOrder = 5;
  scene.add(dust);
  out.dust = dust;
}

// ---------------------------------------------------------------------------
// Requisiten auf dem Tisch: W20, W6, Lebenszaehler
// ---------------------------------------------------------------------------

function buildProps(scene) {
  const d20 = toonMesh(new THREE.IcosahedronGeometry(0.11, 0), "#c7354a", { ow: 0.008 });
  d20.position.set(-1.05, 0.1, 1.15);
  d20.rotation.set(0.4, 0.3, 0.2);
  scene.add(d20);
  // W6 mit Augen (Textur je Seite: 1..6)
  const pipMats = [1, 6, 2, 5, 3, 4].map((n) => {
    const tex = canvasTex(64, 64, (g) => {
      g.fillStyle = "#ece6d8"; g.fillRect(0, 0, 64, 64);
      g.fillStyle = n === 1 ? "#c7354a" : "#2a1d24";
      const P = { 1: [[32, 32]], 2: [[18, 18], [46, 46]], 3: [[16, 16], [32, 32], [48, 48]], 4: [[18, 18], [46, 18], [18, 46], [46, 46]], 5: [[16, 16], [48, 16], [32, 32], [16, 48], [48, 48]], 6: [[18, 14], [46, 14], [18, 32], [46, 32], [18, 50], [46, 50]] }[n];
      P.forEach(([x, y]) => { g.beginPath(); g.arc(x, y, n === 1 ? 9 : 6, 0, Math.PI * 2); g.fill(); });
    }, { aniso: 1 });
    return new THREE.MeshToonMaterial({ map: tex, gradientMap: toon("#fff").gradientMap });
  });
  const d6 = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.11), pipMats);
  d6.castShadow = true;
  d6.position.set(-0.72, 0.055, 1.45);
  d6.rotation.y = 0.5;
  scene.add(d6);
  const counter = new THREE.Group();
  const cbody = toonMesh(new THREE.CylinderGeometry(0.11, 0.12, 0.06, 24), "#3a2c48", { ow: 0.008 });
  counter.add(cbody);
  const lifeTex = canvasTex(128, 128, (g) => { g.fillStyle = "#3a2c48"; g.fillRect(0, 0, 128, 128); g.fillStyle = "#ffd84a"; g.font = "900 70px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("40", 64, 68); });
  const face = new THREE.Mesh(new THREE.CircleGeometry(0.1, 24), new THREE.MeshBasicMaterial({ map: lifeTex }));
  face.rotation.x = -Math.PI / 2;
  face.position.y = 0.031;
  counter.add(face);
  counter.position.set(1.05, 0.03, 1.3);
  counter.rotation.y = -0.4;
  scene.add(counter);

  // Tasse Kakao vorn rechts (fuellt die leere Tischflaeche unter der Sprechblase)
  const mug = new THREE.Group();
  const body = toonMesh(new THREE.CylinderGeometry(0.1, 0.09, 0.19, 20, 1, true), "#d9c6a2", { ow: 0.008, side: THREE.DoubleSide });
  mug.add(body);
  const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.1015, 0.098, 0.035, 20, 1, true), toon("#3e9b57"));
  stripe.position.y = 0.035;
  mug.add(stripe);
  const cocoa = new THREE.Mesh(new THREE.CircleGeometry(0.092, 20), new THREE.MeshBasicMaterial({ color: "#4a2a1a" }));
  cocoa.rotation.x = -Math.PI / 2;
  cocoa.position.y = 0.07;
  mug.add(cocoa);
  const handle = toonMesh(new THREE.TorusGeometry(0.05, 0.016, 8, 16, Math.PI * 1.3), "#d9c6a2", { ow: 0.006 });
  handle.position.set(0.1, 0.0, 0);
  handle.rotation.z = -Math.PI * 0.65;
  mug.add(handle);
  mug.position.set(0.52, 0.095, 1.72);
  mug.rotation.y = -0.5;
  scene.add(mug);
  // ein paar Glas-Zaehlsteine vorn links (ein Mesh, Farben je Vertex)
  const r = rng(42), parts = [];
  const beadCols = ["#6fb4e8", "#e86f7a", "#7ad08a", "#e8c86f", "#b48ae8"];
  for (let k = 0; k < 6; k++) {
    const g = new THREE.SphereGeometry(0.032, 10, 6).toNonIndexed();
    g.scale(1, 0.5, 1);
    g.translate(-0.5 + (r() - 0.5) * 0.24, 0.016, 1.95 + (r() - 0.5) * 0.16);
    const col = new THREE.Color(beadCols[k % beadCols.length]);
    g.setAttribute("color", new THREE.Float32BufferAttribute(new Array(g.attributes.position.count).fill(0).flatMap(() => [col.r, col.g, col.b]), 3));
    parts.push(g);
  }
  const bg = new THREE.BufferGeometry();
  ["position", "normal", "color"].forEach((a) => {
    const arr = [];
    parts.forEach((g) => arr.push(...g.attributes[a].array));
    bg.setAttribute(a, new THREE.Float32BufferAttribute(arr, 3));
  });
  const beadMat = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: toon("#fff").gradientMap, emissive: new THREE.Color("#202030") });
  const beads = toonMesh(bg, "#fff", { material: beadMat, ow: 0.005 });
  scene.add(beads);

  // weiche Kontaktschatten unter den Requisiten (vorn reicht der Lampenschatten kaum hin):
  // alle in einem Mesh, eine Textur, ein Drawcall
  const blobTex = canvasTex(64, 64, (g) => {
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, "rgba(0,0,0,1)");
    gr.addColorStop(0.5, "rgba(0,0,0,.55)");
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
  }, { aniso: 1 });
  const blobs = [[-1.05, 1.17, 0.17, 0.17], [-0.72, 1.46, 0.13, 0.13], [1.05, 1.31, 0.2, 0.2], [0.53, 2.0, 0.2, 0.18], [-0.5, 1.95, 0.26, 0.18]];
  const bp = [], buv = [];
  blobs.forEach(([x, z, rx, rz]) => {
    const q = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
    q.forEach(([u, v]) => { bp.push(x + u * rx, 0.004, z - v * rz); buv.push((u + 1) / 2, (v + 1) / 2); });
  });
  const blobGeo = new THREE.BufferGeometry();
  blobGeo.setAttribute("position", new THREE.Float32BufferAttribute(bp, 3));
  blobGeo.setAttribute("uv", new THREE.Float32BufferAttribute(buv, 2));
  const blobMesh = new THREE.Mesh(blobGeo, new THREE.MeshBasicMaterial({ map: blobTex, color: "#1a0a04", transparent: true, opacity: 0.55, depthWrite: false }));
  blobMesh.renderOrder = -1;
  scene.add(blobMesh);
}
