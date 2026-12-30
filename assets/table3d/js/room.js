// Spielzimmer: Holztisch mit Spielmatte, Wand mit Regal, Fenster (Nacht, Mond), Mana-Rad,
// Haengelampe (warmes Spotlicht mit weichem Schatten), Wuerfel, Lebenspunkte-Zaehler.
import * as THREE from "three";
import { toon, toonMesh, canvasTex, rng } from "./toon.js";
import { glowTex } from "./characters.js";

// Tisch reicht weit nach vorn: in Zwei-Personen-Bildern fuellt die Tischplatte (mit Wuerfeln, Zaehler) das untere Drittel
export const TABLE = { x0: -1.8, x1: 1.8, z0: -1.02, z1: 2.3, top: 0 };

export function buildRoom(scene, SPEC) {
  const out = {};
  scene.background = new THREE.Color("#1a1222");
  scene.fog = new THREE.Fog("#1a1222", 6.5, 14);

  // --- Licht ---
  // nur zwei Lichter (Software-GL ist fuellratenbegrenzt): Himmel/Boden + Lampe mit Schatten;
  // Randlicht macht das Toon-Material selbst, der Hintergrund ist unbeleuchtet mit eingebackenem Licht
  const hemi = new THREE.HemisphereLight("#ffe6cc", "#4a3660", 1.55);
  scene.add(hemi);
  const lamp = new THREE.SpotLight("#ffd29a", 38, 9, 0.95, 0.75, 1.6);
  lamp.position.set(0, 3.1, -0.35);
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

  // --- Tisch ---
  const T = TABLE;
  const w = T.x1 - T.x0, d = T.z1 - T.z0;
  const woodTex = canvasTex(1024, 512, (g, W, H) => {
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#9a6440");
    gr.addColorStop(1, "#7a4a2e");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    const r = rng(7);
    for (let k = 0; k < 70; k++) {
      const y = r() * H;
      g.strokeStyle = `rgba(${60 + r() * 30},${30 + r() * 20},${15},${0.12 + r() * 0.16})`;
      g.lineWidth = 1 + r() * 3;
      g.beginPath();
      g.moveTo(0, y);
      for (let x = 0; x <= W; x += 64) g.lineTo(x, y + Math.sin(x * 0.01 + k) * 4 + (r() - 0.5) * 3);
      g.stroke();
    }
    // Planken
    for (let k = 1; k < 4; k++) { g.fillStyle = "rgba(40,20,10,.45)"; g.fillRect(0, (k * H) / 4 - 2, W, 4); }
  });
  const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, d), [
    toon("#6e4129"), toon("#6e4129"), new THREE.MeshToonMaterial({ map: woodTex, gradientMap: toon("#fff").gradientMap }), toon("#5a341f"), toon("#7a4a2e"), toon("#7a4a2e"),
  ]);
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

  // Spielmatte (Filz mit Rand)
  const matTex = canvasTex(1024, 512, (g, W, H) => {
    const gr = g.createRadialGradient(W / 2, H / 2, 30, W / 2, H / 2, W * 0.6);
    gr.addColorStop(0, "#2f7158");
    gr.addColorStop(1, "#1b4637");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    const r = rng(3);
    for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(255,255,255,${r() * 0.035})`; g.fillRect(r() * W, r() * H, 1.5, 1.5); }
    g.strokeStyle = "rgba(160,220,190,.35)";
    g.lineWidth = 6;
    g.setLineDash([26, 18]);
    g.strokeRect(24, 24, W - 48, H - 48);
    // dezentes Mana-Symbol in der Mitte
    g.setLineDash([]);
    g.globalAlpha = 0.08;
    g.fillStyle = "#d8f3e6";
    g.beginPath();
    for (let k = 0; k < 5; k++) { const a = -Math.PI / 2 + (k * 2 * Math.PI) / 5; g.moveTo(W / 2 + Math.cos(a) * 120 + 34, H / 2 + Math.sin(a) * 120); g.arc(W / 2 + Math.cos(a) * 120, H / 2 + Math.sin(a) * 120, 34, 0, Math.PI * 2); }
    g.fill();
  });
  const matShape = new THREE.Shape();
  const mw = 2.7, md = 1.12, rr = 0.08;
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

  // --- Wand ---
  const wallTex = canvasTex(1024, 1024, (g, W, H) => {
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#2b2040");
    gr.addColorStop(0.7, "#4a3456");
    gr.addColorStop(1, "#3a2846");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    // eingebackener Lichtkegel der Lampe
    const lg = g.createRadialGradient(W / 2, H * 0.62, 20, W / 2, H * 0.62, W * 0.55);
    lg.addColorStop(0, "rgba(255,190,120,.34)");
    lg.addColorStop(0.5, "rgba(255,160,100,.12)");
    lg.addColorStop(1, "rgba(255,160,100,0)");
    g.fillStyle = lg;
    g.fillRect(0, 0, W, H);
    // Tapete: feine Rauten
    g.strokeStyle = "rgba(255,220,180,.05)";
    g.lineWidth = 3;
    for (let x = -H; x < W; x += 80) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + H, H); g.stroke(); g.beginPath(); g.moveTo(x + H, 0); g.lineTo(x, H); g.stroke(); }
    // Holzvertaefelung unten
    g.fillStyle = "#3a2433";
    g.fillRect(0, H * 0.78, W, H * 0.22);
    g.fillStyle = "rgba(255,210,170,.12)";
    g.fillRect(0, H * 0.78, W, 6);
  });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(9, 6), new THREE.MeshBasicMaterial({ map: wallTex }));
  wall.position.set(0, 1.6, -3.0);
  wall.receiveShadow = true;
  scene.add(wall);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 6), toon("#2a1a1e"));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -1.1, -0.5);
  scene.add(floor);

  // Fenster mit Nachthimmel und Mond
  const winTex = canvasTex(512, 512, (g, W, H) => {
    const gr = g.createLinearGradient(0, 0, 0, H);
    gr.addColorStop(0, "#1c2350");
    gr.addColorStop(1, "#46387a");
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    const r = rng(11);
    for (let i = 0; i < 60; i++) { g.fillStyle = `rgba(255,255,240,${0.4 + r() * 0.6})`; g.beginPath(); g.arc(r() * W, r() * H * 0.85, 1 + r() * 2.2, 0, Math.PI * 2); g.fill(); }
    g.fillStyle = "#fff3c8";
    g.beginPath(); g.arc(W * 0.68, H * 0.3, 62, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#1f2654";
    g.beginPath(); g.arc(W * 0.68 - 30, H * 0.3 - 16, 56, 0, Math.PI * 2); g.fill();
  });
  const win = new THREE.Group();
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), new THREE.MeshBasicMaterial({ map: winTex, fog: false }));
  win.add(pane);
  const frameM = toon("#2a1b2c");
  [[0, 0.68, 1.46, 0.08], [0, -0.68, 1.46, 0.08], [0.68, 0, 0.08, 1.46], [-0.68, 0, 0.08, 1.46], [0, 0, 1.3, 0.05], [0, 0, 0.05, 1.3]].forEach(([x, y, ww, hh]) => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(ww, hh, 0.06), frameM);
    b.position.set(x, y, 0.03);
    win.add(b);
  });
  win.position.set(-1.75, 2.25, -2.95);
  scene.add(win);

  // Mana-Rad (fuenf Farben) als Bild an der Wand
  const MANA = { W: "#F8E7B9", U: "#B3CEEA", B: "#A69F9D", R: "#EB9F82", G: "#C4D3CA" };
  const wheel = new THREE.Group();
  const board = toonMesh(new THREE.BoxGeometry(1.1, 1.1, 0.05), "#2c2238", { outline: false });
  wheel.add(board);
  ["W", "U", "B", "R", "G"].forEach((k, i) => {
    const a = -Math.PI / 2 - (i * 2 * Math.PI) / 5;
    const on = !SPEC.colors.length || SPEC.colors.includes(k);
    const orb = toonMesh(new THREE.SphereGeometry(0.13, 18, 12), MANA[k], { ow: 0.01, emissive: on ? new THREE.Color(MANA[k]).multiplyScalar(0.25) : "#000" });
    orb.position.set(Math.cos(a) * 0.32, -Math.sin(a) * 0.32, 0.08);
    orb.scale.z = 0.5;
    wheel.add(orb);
  });
  wheel.position.set(1.75, 2.3, -2.95);
  scene.add(wheel);

  // Regal mit Buechern und Deckboxen hinter den Figuren
  const shelf = new THREE.Group();
  const plank = new THREE.Mesh(bakedBox(2.4, 0.07, 0.35), bakedMat("#6b4028"));
  shelf.add(plank);
  const r = rng(5);
  const bookCols = ["#8e3b46", "#3d5a8a", "#c7973c", "#46744f", "#6b4a8a", "#b4573a", "#2f6f73"];
  let x = -1.1;
  while (x < 1.1) {
    const bw = 0.06 + r() * 0.07, bh = 0.26 + r() * 0.16;
    const box = r() < 0.18;
    const b = new THREE.Mesh(bakedBox(box ? 0.2 : bw, box ? 0.24 : bh, box ? 0.24 : 0.26), bakedMat(bookCols[Math.floor(r() * bookCols.length)]));
    b.position.set(x + (box ? 0.1 : bw / 2), (box ? 0.24 : bh) / 2 + 0.035, 0);
    if (!box && r() < 0.15) b.rotation.z = 0.25;
    shelf.add(b);
    x += (box ? 0.22 : bw) + 0.008;
  }
  shelf.position.set(0, 1.7, -2.8);
  scene.add(shelf);
  const shelf2 = shelf.clone();
  shelf2.position.set(0.15, 1.05, -2.8);
  shelf2.scale.x = -1;
  scene.add(shelf2);

  // Haengelampe
  const lampG = new THREE.Group();
  const shade = toonMesh(new THREE.ConeGeometry(0.42, 0.34, 28, 1, true), "#2f5a46", { ow: 0.012, side: THREE.DoubleSide });
  shade.position.y = 0.0;
  lampG.add(shade);
  const inner = new THREE.Mesh(new THREE.ConeGeometry(0.41, 0.33, 28, 1, true), new THREE.MeshBasicMaterial({ color: "#ffe2a8", side: THREE.BackSide }));
  lampG.add(inner);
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

  // Requisiten: W20, Lebenszaehler, Kartenstapel (Deck), Kerze
  const d20 = toonMesh(new THREE.IcosahedronGeometry(0.11, 0), "#c7354a", { ow: 0.008 });
  d20.position.set(-1.05, 0.1, 1.15);
  d20.rotation.set(0.4, 0.3, 0.2);
  scene.add(d20);
  const d6 = toonMesh(new THREE.BoxGeometry(0.11, 0.11, 0.11), "#e8e2d4", { outline: false });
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

  return out;
}

/** Box mit eingebackener Schattierung (Vertexfarben: oben hell, vorne mittel, Seiten dunkel) */
function bakedBox(w, h, d) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const n = g.attributes.normal, cols = [];
  for (let i = 0; i < n.count; i++) {
    const ny = n.getY(i), nz = n.getZ(i), nx = n.getX(i);
    const k = ny > 0.5 ? 1.0 : nz > 0.5 ? 0.78 : Math.abs(nx) > 0.5 ? 0.52 : 0.4;
    cols.push(k, k, k);
  }
  g.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
  return g;
}
const bakedCache = new Map();
function bakedMat(color) {
  if (!bakedCache.has(color)) bakedCache.set(color, new THREE.MeshBasicMaterial({ color, vertexColors: true }));
  return bakedCache.get(color);
}
