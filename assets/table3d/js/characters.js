// Zwei eigene Chibi-Figuren (Modelle: chars/build.js). Hier die Bewegung, alles reine Funktion von t:
// ruhiges Atmen und Gewichtsverlagerung, Nicken auf betonten Silben, Blick (Kopf + Augen) zum
// Sprecher/zur Karte/zur Kamera, langsame, kleine Gesten mit Zwei-Gelenk-IK und Handhaltungen,
// Lippensynchron (Rhubarb), Blinzeln, Mimik aus dem Ton der Zeile (froh, ueberrascht, nachdenklich,
// verschmitzt, neugierig), Nachschwingen von Pferdeschwanz, Umhang, Bob und Hutspitze.
import * as THREE from "three";
import { VISEME } from "./face.js";
import { clamp01, lerp, easeInOut, smooth01, hash, noise1, fbm, trail, trailVec, window01 } from "./util.js";
import { buildBody, glowTex, HEAD_C, UPPER, FORE, LOOK, hatConeFn } from "./chars/build.js";
import { setStrand, refreshParam } from "./chars/geo.js";

export { glowTex };

const _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0), _m = new THREE.Matrix4();

function ik(S, T, l1, l2, pole) {
  const d0 = new THREE.Vector3().subVectors(T, S);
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

/** Fingerkruemmung je Haltung: [Zeige1, Zeige2, Faeustling1, Faeustling2, Daumen, Spreizen] */
const HAND = {
  rest: [0.45, 0.5, 0.6, 0.65, 0.35, 0.0],
  open: [0.06, 0.08, 0.12, 0.14, 0.05, 0.18],
  point: [0.0, 0.02, 1.45, 1.5, 0.95, 0.0],
  fist: [1.35, 1.45, 1.45, 1.5, 1.0, 0.0],
};

/** Mimik-Voreinstellungen fuer Standbilder (debugExpr) */
const PRESET = {
  neutral: {},
  warm: { warm: 1 },
  happy: { happy: 1 },
  joy: { happy: 1, joy: 1 },
  surprise: { surprise: 1 },
  think: { think: 1 },
  smug: { smug: 1 },
  curious: { curious: 1 },
};
const MOODS = ["warm", "happy", "joy", "surprise", "think", "smug", "curious"];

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
  const texts = L.map((l, i) => ((SPEC.caps && SPEC.caps[i]) || []).flat().map((x) => x.w).join(" ").toLowerCase());

  // --- Sprechen ---
  const speakingAt = (who, t) => { const i = TL.lineAt(t), l = L[i]; if (l.who !== who) return 0; const lt = t - l.start - 0.1; return lt >= -0.05 && lt <= l.voice + 0.05 ? 1 : 0; };
  /** 0..1, weich ein-/ausgeblendet um die Sprechzeit jeder Zeile (stetig, kein Springen) */
  const speakW = (who, t) => {
    let s = 0;
    for (const l of L) if (l.who === who && t > l.start - 0.6 && t < l.start + l.voice + 1.0) s = Math.max(s, window01(t, l.start + 0.02, l.start + 0.1 + l.voice + 0.1, 0.4, 0.55));
    return s;
  };

  function mouthAt(who, t) {
    const i = TL.lineAt(t), l = L[i];
    if (l.who !== who) return null;
    const cues = SPEC.mouth[i];
    if (cues && cues.length) {
      let k = -1;
      for (let j = 0; j < cues.length; j++) if (t >= cues[j][0] && t < cues[j][1]) { k = j; break; }
      if (k < 0) return null;
      const cur = VISEME[cues[k][2]] ?? VISEME.X;
      const prev = k > 0 && Math.abs(cues[k - 1][1] - cues[k][0]) < 0.02 ? VISEME[cues[k - 1][2]] ?? VISEME.X : VISEME.X;
      const f = smooth01((t - cues[k][0]) / 0.08);
      return { open: lerp(prev.open, cur.open, f), wide: lerp(prev.wide, cur.wide, f), round: lerp(prev.round, cur.round, f) };
    }
    if (!speakingAt(who, t)) return null;
    const o = Math.abs(Math.sin(t * 9.5)) * (0.5 + 0.5 * noise1(t * 3));
    return { open: o * 0.7, wide: 0.5, round: 0.1 };
  }

  /** Betonte Silben (weit offene Mundform nach geschlossener) -> Nick-Impulse */
  const emph = { A: [], B: [] };
  L.forEach((l, i) => {
    const cues = SPEC.mouth[i] || [];
    let lastClosed = true, lastAt = -9;
    cues.forEach((c) => {
      const open = "DCH".includes(c[2]);
      if (open && lastClosed && c[0] - lastAt > 0.5) { emph[l.who].push([c[0], 0.6 + 0.4 * hash(c[0] * 13.1)]); lastAt = c[0]; }
      lastClosed = "AXB".includes(c[2]);
    });
  });
  const bump = (x, w = 0.22) => (x <= 0 ? 0 : (x / w) * Math.exp(1 - x / w));
  function nodAt(who, t) {
    let s = 0, yaw = 0;
    for (const [at, k] of emph[who]) {
      const x = t - at;
      if (x < 0) break;
      if (x > 1.3) continue;
      const b = bump(x) * k;
      s += b;
      yaw += b * (hash(at * 7.7) - 0.5);
    }
    return [Math.min(1.3, s), yaw];
  }

  // --- Blinzeln ---
  const blinks = { A: [], B: [] };
  for (const who of ["A", "B"]) {
    let t = 0.6 + hash(who === "A" ? 3 : 9) * 1.5, k = 0;
    while (t < SPEC.total + 2) { blinks[who].push(t); t += 2.4 + 2.8 * hash(k * 3.3 + (who === "A" ? 1 : 50)); k++; if (hash(k * 1.7) < 0.15) blinks[who].push(t - 0.36); }
    blinks[who].sort((a, b) => a - b);
  }
  const blinkAt = (who, t) => { let b = 0; for (const at of blinks[who]) { const x = (t - at) / 0.2; if (x > 0 && x < 1) b = Math.max(b, x < 0.4 ? x / 0.4 : 1 - (x - 0.4) / 0.6); } return easeInOut(b); };

  // --- Mimik aus dem Ton der Zeile ---
  /** Stimmung einer Zeile fuer `who` zur Zeilenzeit lt (Gewichte 0..1) */
  function lineMood(i, who, lt) {
    const l = L[i], me = l.who === who, txt = texts[i] || "";
    const m = {};
    const add = (k, v) => (m[k] = Math.min(1, (m[k] ?? 0) + v));
    const excited = /!|never stops|infinite|forever|wins?\b/.test(txt);
    if (me) {
      const g = l.gesture;
      if (g === "wait") { add("surprise", 1 - 0.65 * smooth01((lt - 0.9) / 0.9)); add("curious", 0.6); }
      else if (g === "ask") add("curious", 1);
      else if (g === "think") { add("think", 1); }
      else if (g === "cheer") { add("happy", 1); add("joy", window01(lt, 0.35, l.dur - 0.25, 0.35, 0.3)); }
      else if (g === "present") {
        if (l.head === "result") { add("happy", 0.75); add("smug", 0.3); }
        else if (l.fin) { add("smug", 0.6); add("warm", 0.4); }
        else { add("warm", 0.7); add("smug", 0.15); }
      } else add("warm", 0.6);
      if (l.stop) add("smug", 0.7);
      if (excited && g !== "think") add("happy", 0.35);
      if (l.ask && g !== "think" && g !== "ask") add("curious", 0.45);
    } else {
      add("warm", 0.35);
      if (l.head === "result") { add("surprise", 1 - smooth01((lt - 1.1) / 1.0)); add("happy", 0.7 * smooth01((lt - 0.8) / 1.0)); }
      if (l.pop != null) add("curious", 0.35);
      if (l.gesture === "cheer") add("happy", 0.6);
      if (l.gesture === "think" || l.gesture === "ask") add("smug", 0.45);
      if (l.gesture === "wait") { add("warm", 0.4); add("smug", 0.2); }
    }
    return m;
  }
  const forced = { A: "", B: "" };
  /** Stimmung zur Zeit t: weicher Uebergang von der vorigen Zeile (0,7 s) */
  function moodAt(who, t) {
    if (forced[who]) { const p = PRESET[forced[who]] || {}; const m = {}; MOODS.forEach((k) => (m[k] = p[k] ?? 0)); return m; }
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    const cur = lineMood(i, who, lt);
    const prev = i > 0 ? lineMood(i - 1, who, L[i - 1].dur) : {};
    const k = easeInOut((lt + 0.15) / 0.7);
    const m = {};
    MOODS.forEach((n) => (m[n] = lerp(prev[n] ?? 0, cur[n] ?? 0, k)));
    return m;
  }

  // --- Blickziel (Welt) ---
  function lookKey(who, t) {
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    const me = l.who === who;
    for (const p of SPEC.plays) if (t > p.at - 0.6 && t < p.at + 0.15) return "slot:" + p.card;
    if (l.pop != null) {
      if (!me) return "card:" + l.pop;
      return lt < 0.5 ? "head:" + other(who) : lt < l.dur * 0.62 ? "card:" + l.pop : "cam";
    }
    if (l.glow && l.glow.length) return me ? (lt < 1.0 ? "slot:" + l.glow[0] : "cam") : lt < 0.6 ? "head:" + l.who : "slot:" + l.glow[0];
    if (me) {
      const turn = i > 0 && L[i - 1].who !== who;
      if (turn && lt < 0.6) return "head:" + other(who);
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

  /** Kopf-Drehung (lokal): yaw, pitch, roll und Rest fuer die Augen */
  function headPose(who, t, mood) {
    const tgt = toLocal(who, lookSmooth(who, t)).sub(HEAD_C);
    const yawT = Math.atan2(tgt.x, tgt.z), pitchT = -Math.atan2(tgt.y, Math.hypot(tgt.x, tgt.z));
    const yaw = THREE.MathUtils.clamp(yawT * 0.7, -0.72, 0.72), pitch = THREE.MathUtils.clamp(pitchT * 0.65, -0.38, 0.32);
    const [nod, nyaw] = nodAt(who, t);
    const sp = speakW(who, t);
    const ph = who === "A" ? 0 : 20;
    const m = mood || moodAt(who, t);
    const tilt = (who === "A" ? 1 : -1);
    return {
      yaw: yaw + nyaw * 0.05 + fbm(t * 0.22 + ph) * 0.04,
      pitch: pitch + nod * 0.05 + fbm(t * 0.17 + 5 + ph) * 0.025 - m.smug * 0.04 - m.think * 0.05 + m.curious * 0.02,
      roll: fbm(t * 0.14 + 11 + ph) * 0.045 + sp * 0.02 * Math.sin(t * 0.7) + tilt * (0.035 + m.curious * 0.08 - m.think * 0.06 + m.smug * 0.04),
      eye: [THREE.MathUtils.clamp((yawT - yaw) * 1.6, -1, 1), THREE.MathUtils.clamp((pitchT - pitch) * 1.8, -1, 1)],
    };
  }

  // --- Gesten: Handziele (lokal) ---
  function handTargets(who, t) {
    const c = chars[who];
    const inw = who === "A" ? 1 : -1;
    const ph = who === "A" ? 0 : 2.3;
    const drift = (k) => fbm(t * 0.18 + ph + k) * 0.015;
    const restIn = new THREE.Vector3(inw * 0.23 + drift(1), 0.075, 0.42 + drift(2));
    const restOut = new THREE.Vector3(-inw * 0.32 + drift(3), 0.075, 0.37 + drift(4));
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    let gin = null, gout = null, w = 0;
    // B teilt aus: aeussere Hand zum Stapel, sanfter Schwung je Karte
    if (who === "B" && SPEC.plays.length) {
      const a = SPEC.plays[0].at - SPEC.DEAL_FLIGHT - 0.5, z = SPEC.plays[SPEC.plays.length - 1].at + 0.15;
      const k = easeInOut((t - a) / 0.5) * easeInOut((z + 0.55 - t) / 0.55);
      if (k > 0) {
        const deck = toLocal(who, ctx.deckPos);
        let flick = 0;
        for (const p of SPEC.plays) { const x = t - (p.at - SPEC.DEAL_FLIGHT); if (x > -0.25 && x < 0.4) flick = Math.max(flick, Math.sin(clamp01((x + 0.25) / 0.65) * Math.PI)); }
        const tgt = deck.clone().add(new THREE.Vector3(-0.05 - flick * 0.08, 0.08 + flick * 0.06, -0.02 + flick * 0.03));
        restOut.lerp(tgt, k);
      }
    }
    if (l.who === who && l.gesture) {
      const ramp = Math.min(0.75, l.dur * 0.35);
      w = easeInOut(lt / ramp) * easeInOut((l.dur - lt) / ramp);
      const g = l.gesture, wob = Math.sin(t * 1.5) * 0.012;
      const toward = (p, reach) => { const sh = c.arms.find((a) => a.side === inw).shoulder; const d = toLocal(who, p).sub(sh); d.setLength(Math.min(reach, d.length())); return sh.clone().add(d); };
      if (g === "wait") gin = new THREE.Vector3(inw * 0.36, 0.72 + Math.sin(lt * 2.2) * 0.012, 0.26);
      else if (g === "point") gin = l.pop != null ? toward(ctx.cardPos(l.pop, t), 0.46) : new THREE.Vector3(inw * 0.28, 0.55 + wob, 0.44);
      else if (g === "tap") {
        const gi = l.glow && l.glow.length ? l.glow[0] : null;
        const tg = gi != null ? toward(ctx.slotPos(gi), 0.54) : new THREE.Vector3(inw * 0.2, 0.1, 0.5);
        tg.y += Math.abs(Math.sin(lt * 2.4)) * 0.03;
        gin = tg;
      } else if (g === "think") gin = new THREE.Vector3(inw * 0.09, 0.6, 0.36);
      else if (g === "cheer") { const b = Math.sin(lt * 3.0) * 0.018; gin = new THREE.Vector3(inw * 0.42, 0.92 + b, 0.18); gout = new THREE.Vector3(-inw * 0.42, 0.92 - b, 0.18); }
      else if (g === "ask") { gin = new THREE.Vector3(inw * 0.4, 0.36 + wob, 0.4); gout = new THREE.Vector3(-inw * 0.4, 0.36 - wob, 0.4); }
      else if (g === "present") gin = new THREE.Vector3(inw * 0.45, 0.34 + wob, 0.42);
    }
    const tin = gin ? restIn.clone().lerp(gin, w) : restIn;
    const tout = gout ? restOut.clone().lerp(gout, w) : restOut;
    return [tin, tout];
  }
  /** geglaettete Handbahn: gewichtetes Mittel ueber die letzten 0,4 s (kein Ruckeln, weiche Ankunft) */
  const handTrail = (who, t, k) => {
    const v = trailVec((x) => { const p = handTargets(who, x)[k]; return [p.x, p.y, p.z]; }, t, 0.4, 8);
    return new THREE.Vector3(v[0], v[1], v[2]);
  };
  /** Handhaltung (Gewichte) + gewuenschte Handflaechen-Normale (lokal) */
  function handPose(who, t, inner, side) {
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    const res = { rest: 1, open: 0, point: 0, fist: 0, palm: new THREE.Vector3(-side * 0.35, -1, 0.05).normalize() };
    if (l.who !== who || !l.gesture) return res;
    const ramp = Math.min(0.5, l.dur * 0.25);
    const w = easeInOut((lt - 0.15) / ramp) * easeInOut((l.dur - 0.25 - lt) / ramp);
    const g = l.gesture;
    let pose = "rest", palm = null;
    if (inner) {
      if (g === "point" || g === "tap") { pose = "point"; palm = new THREE.Vector3(-side * 0.5, -0.8, 0.1); }
      else if (g === "think") { pose = "fist"; palm = new THREE.Vector3(-side * 0.6, 0.2, -0.6); }
      else if (g === "wait") { pose = "open"; palm = new THREE.Vector3(0, 0.1, 1); }
      else if (g === "cheer") { pose = "open"; palm = new THREE.Vector3(side * 0.2, 0.1, 1); }
      else { pose = "open"; palm = new THREE.Vector3(side * 0.35, 0.85, 0.35); }
    } else if (g === "cheer") { pose = "open"; palm = new THREE.Vector3(side * 0.2, 0.1, 1); }
    else if (g === "ask") { pose = "open"; palm = new THREE.Vector3(side * 0.35, 0.85, 0.35); }
    if (pose === "rest") return res;
    res.rest = 1 - w;
    res[pose] = w;
    res.palm.lerp(palm.normalize(), w).normalize();
    return res;
  }

  // Nachschwingen: Abweichung einer Groesse von ihrem gleitenden Mittel (stetig, ohne Zustand)
  const lagOf = (fn, t, span) => trail(fn, t, span, 6) - fn(t);

  function update(t) {
    for (const who of ["A", "B"]) {
      const c = chars[who];
      const sp = speakW(who, t);
      const i = TL.lineAt(t), l = L[i], lt = t - l.start;
      const mood = moodAt(who, t);
      const ph = who === "A" ? 0 : 1.7;
      // Koerper: langsames Atmen (~4,5 s), Gewichtsverlagerung (~13 s), beim Sprechen leicht vorgebeugt
      const breath = Math.sin(t * 1.4 + ph);
      const shift = Math.sin(t * 0.48 + ph * 2.1) * 0.7 + fbm(t * 0.11 + ph) * 0.3;
      const cheer = l.gesture === "cheer" && l.who === who ? easeInOut(lt / 0.5) * Math.max(0, Math.sin(lt * 4.0)) * Math.exp(-lt * 0.5) : 0;
      const resultJolt = l.head === "result" && l.who !== who ? Math.exp(-Math.max(0, lt - 0.4) * 3.5) * smooth01((lt - 0.25) / 0.15) : 0;
      c.hips.position.y = breath * 0.005 + cheer * 0.025 + resultJolt * 0.018;
      c.hips.position.x = shift * 0.008;
      c.hips.rotation.x = 0.04 * sp + fbm(t * 0.13 + (who === "A" ? 3 : 8)) * 0.018 + (l.pop != null && l.who !== who ? 0.03 : 0) - mood.smug * 0.03 + mood.curious * 0.02;
      c.hips.rotation.z = shift * 0.02 + (who === "A" ? -1 : 1) * 0.015 * sp;
      c.hips.rotation.y = (who === "A" ? 1 : -1) * 0.05 * (1 - sp) * (l.who !== who ? 1 : 0);
      c.parts.torso.scale.set(1 + breath * 0.007, 1 + breath * 0.01, 1 + breath * 0.007);
      // Kopf
      const hp = headPose(who, t, mood);
      c.neck.rotation.set(hp.pitch * 0.35, hp.yaw * 0.3, hp.roll * 0.3);
      c.head.rotation.set(hp.pitch * 0.65 - breath * 0.006, hp.yaw * 0.7, hp.roll * 0.7, "YXZ");
      // Gesicht
      const face = faceParams(who, t, mood, hp, sp);
      c.face.draw(face);

      // Nachschwingen der Haare/Kleidung aus der Kopf- bzw. Hueftbewegung
      const yawF = (x) => headPose(who, x).yaw, pitchF = (x) => headPose(who, x).pitch + chars[who].hips.position.y * 0;
      if (c.parts.tail) {
        const ly = lagOf(yawF, t, 0.45), lp = lagOf(pitchF, t, 0.45), ly2 = lagOf(yawF, t, 0.8);
        const bob = cheer * 0.25 + resultJolt * 0.2;
        const idle = Math.sin(t * 0.9 + 0.5) * 0.04 + fbm(t * 0.3 + 4) * 0.03;
        setTail(c.parts.tail, ly * 2.2 + ly2 * 1.2 + idle, lp * 1.6 + bob, t);
      }
      if (c.parts.cape) {
        const lz = lagOf((x) => Math.sin(x * 0.48 + ph * 2.1) * 0.02, t, 0.6), lx = lagOf((x) => 0.04 * speakW(who, x), t, 0.6);
        const sway = [lz * 6 + Math.sin(t * 0.9) * 0.004, cheer * 0.012, -lx * 2 + breath * 0.004];
        refreshParam(c.parts.cape.geo, c.parts.cape.fn(sway));
      }
      if (c.parts.bob) {
        c.parts.bob.rotation.z = THREE.MathUtils.clamp(lagOf(yawF, t, 0.5) * 0.6, -0.06, 0.06) + Math.sin(t * 0.8) * 0.006;
        c.parts.bob.rotation.x = THREE.MathUtils.clamp(lagOf(pitchF, t, 0.5) * 0.5, -0.05, 0.05);
      }
      if (c.parts.hatCone) {
        const bx = THREE.MathUtils.clamp(lagOf(yawF, t, 0.6) * 0.5, -0.08, 0.08) + Math.sin(t * 0.7 + 1) * 0.01;
        const bz = THREE.MathUtils.clamp(lagOf(pitchF, t, 0.6) * 0.4, -0.06, 0.06) + resultJolt * 0.0;
        refreshParam(c.parts.hatCone, hatConeFn(bx, bz));
      }
      // Irrlicht kreist langsam um Arlo
      if (c.parts.wisp) {
        const a = t * 0.75;
        c.parts.wisp.position.set(0.62 + Math.cos(a) * 0.12, 1.2 + Math.sin(t * 1.1) * 0.06, -0.1 + Math.sin(a) * 0.12);
        c.parts.wisp.children[1].material.opacity = 0.8 + 0.2 * Math.sin(t * 2.6);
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
        const T = c.hips.worldToLocal(c.root.localToWorld(tgtLocal.clone()));
        const pole = new THREE.Vector3(a.side * 0.9, -0.7, -0.4);
        const { E, T: Tc } = ik(a.shoulder, T, UPPER + 0.03, FORE + 0.06, pole);
        placeSeg(a.upper, a.shoulder, E);
        const dirF = Tc.clone().sub(E).normalize();
        const wrist = E.clone().addScaledVector(dirF, FORE);
        placeSeg(a.fore, E, wrist);
        a.hand.position.copy(wrist).addScaledVector(dirF, 0.035);
        // Handhaltung: weiche Mischung der Fingerkruemmungen, Handflaeche in die gewuenschte Richtung
        const P = handPose(who, t, inner, a.side);
        const f = [0, 0, 0, 0, 0, 0];
        for (const k of ["rest", "open", "point", "fist"]) if (P[k]) HAND[k].forEach((v, j) => (f[j] += v * P[k]));
        const fingers = dirF.clone();
        if (P.rest > 0) fingers.y -= 0.35 * P.rest; // ruhende Hand: Finger leicht nach unten
        fingers.normalize();
        const Y = fingers.clone().negate();
        const Z = P.palm.clone().negate();
        Z.addScaledVector(Y, -Z.dot(Y));
        if (Z.lengthSq() < 1e-4) Z.set(0, 0, 1).addScaledVector(Y, -Y.z);
        Z.normalize();
        const X = new THREE.Vector3().crossVectors(Y, Z);
        _m.makeBasis(X, Y, Z);
        a.hand.quaternion.setFromRotationMatrix(_m);
        a.index1.rotation.set(f[0], 0, a.side * f[5] * -0.6);
        a.index2.rotation.x = f[1];
        a.mit1.rotation.set(f[2], 0, a.side * f[5] * 0.4);
        a.mit2.rotation.x = f[3];
        a.thumb1.rotation.set(0.25 + f[4] * 0.55, a.side * f[4] * 0.4, a.side * (0.85 - f[4] * 0.55));
        a.thumb2.rotation.x = 0.2 + f[4] * 0.6;
      });
    }
  }

  /** Pferdeschwanz: Achse aus Segmenten, Pendel (yaw = seitlich, pitch = vor/zurueck); 4 Straehnen gefaechert */
  const _tailPts = Array.from({ length: 6 }, () => new THREE.Vector3());
  function setTail(T, yaw, pitch) {
    const lens = [0.1, 0.14, 0.15, 0.15, 0.13];
    _tailPts[0].copy(T.tie);
    let a = -0.35; // Start: nach hinten und etwas nach oben
    for (let k = 0; k < lens.length; k++) {
      a += 0.42 + THREE.MathUtils.clamp(pitch, -0.5, 0.5) * 0.18 * (k + 1) * 0.5;
      const yw = THREE.MathUtils.clamp(yaw, -0.9, 0.9) * 0.22 * (k + 1);
      const d = new THREE.Vector3(Math.sin(yw) * Math.cos(a), -Math.sin(a), -Math.cos(yw) * Math.cos(a));
      _tailPts[k + 1].copy(_tailPts[k]).addScaledVector(d, lens[k]);
    }
    const spine = new THREE.CatmullRomCurve3(_tailPts, false, "centripetal");
    const fan = [[0.0, 0.035, 1.0], [-0.045, -0.01, 0.92], [0.045, -0.01, 0.95], [0.0, -0.05, 0.85]];
    const attr = T.geo.attributes.position;
    let base = 0;
    const p = new THREE.Vector3(), tg = new THREE.Vector3(), side = new THREE.Vector3(), nrm = new THREE.Vector3();
    T.spec.forEach((spec, k) => {
      const [sx, sy, len] = fan[k];
      const pts = [];
      for (let j = 0; j <= 6; j++) {
        const u = (j / 6) * len;
        spine.getPointAt(Math.min(u, 0.999), p);
        spine.getTangentAt(Math.min(u, 0.999), tg);
        side.set(1, 0, 0).addScaledVector(tg, -tg.x).normalize();
        nrm.crossVectors(tg, side).normalize();
        const spread = Math.sin(Math.min(1, u * 1.25) * Math.PI) * 1.0 + 0.25;
        pts.push(p.clone().addScaledVector(side, sx * spread).addScaledVector(nrm, sy * spread));
      }
      setStrand(null, pts, attr, base, spec);
      base += (spec.N + 1) * spec.M;
    });
    T.geo.computeVertexNormals();
  }

  /** Gesichtsparameter aus Stimmung, Blick und Mund */
  function faceParams(who, t, m, hp, sp) {
    const Lk = LOOK[who];
    const side = who === "A" ? -1 : 1; // Seite fuer einseitige Brauen/Schmunzeln
    const smile = THREE.MathUtils.clamp(0.28 + (Lk.smile - 0.45) + 0.35 * m.warm + 0.55 * m.happy + 0.2 * m.smug - 0.35 * m.think - 0.3 * m.surprise - 0.1 * m.curious, -0.25, 1);
    const up = 0.12 + 0.55 * m.curious + 0.9 * m.surprise + 0.25 * m.happy - 0.08 * m.smug;
    const bL = up + (side < 0 ? m.think * 0.55 + m.smug * 0.35 : -m.think * 0.25 - m.smug * 0.1);
    const bR = up + (side > 0 ? m.think * 0.55 + m.smug * 0.35 : -m.think * 0.25 - m.smug * 0.1);
    const inBase = 0.25 * m.surprise + 0.2 * m.curious + 0.1 * m.happy - 0.15 * m.smug;
    const iL = inBase - (side > 0 ? m.think * 0.45 : 0), iR = inBase - (side < 0 ? m.think * 0.45 : 0);
    // Mund: beim Sprechen die Mundform aus dem Lippensync, sonst die Ruheform der Stimmung
    const rest = {
      open: 0.26 * m.surprise + 0.22 * m.joy + 0.06 * m.curious,
      wide: 0.35 + 0.4 * m.happy - 0.2 * m.surprise,
      round: m.surprise * 0.9,
    };
    const vis = mouthAt(who, t);
    const mouth = vis || rest;
    // Blick: nachdenklich nach oben zur Seite
    const look = [lerp(hp.eye[0], -side * 0.55, m.think * 0.6), lerp(hp.eye[1], -0.75, m.think * 0.6)];
    const blink = blinkAt(who, t);
    return {
      blink: m.joy > 0.5 ? 0 : Math.max(blink, clamp01(m.joy * 2)),
      look,
      mouth,
      smile,
      smirk: m.smug * 0.85 * (side > 0 ? 1 : -1),
      brow: [bL, bR],
      browIn: [iL, iR],
      lidTop: 0.04 + 0.3 * m.smug + 0.16 * m.think - 0.28 * m.surprise,
      lidFlat: m.smug * 0.8 + m.think * 0.35,
      lidBot: 0.08 + 0.32 * m.happy + 0.12 * m.warm + 0.15 * m.smug,
      joy: m.joy,
      surprise: m.surprise,
      blush: m.happy * 0.6 + m.joy * 0.4,
      mouthSide: m.think * 0.6 * -side,
    };
  }

  /** Standbild-Hilfe: Mimik erzwingen ("" = aus) */
  const debugExpr = (who, name) => { forced[who] = name || ""; };

  return { chars, update, headWorld, seats, debugExpr };
}
