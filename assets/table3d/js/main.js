// Einstieg der 3D-Tisch-Szene: Renderer (720x1280, Software-GL tauglich), Nachbearbeitung
// (Tonwert + sRGB, dann FXAA), Szene aufbauen, window.renderAt(t) / window.assetsReady().
import * as THREE from "three";
import { FXAAShader } from "three/fxaa";
import { makeTimeline } from "./util.js";
import { buildRoom } from "./room.js";
import { buildCharacters } from "./characters.js";
import { buildCards } from "./cards.js";
import { makeCamRig } from "./camrig.js";
import { makeOverlay } from "./overlay.js";

const SPEC = window.SPEC;

/**
 * Farbgebung (linear, nach dem Tonwert): Schatten leicht kuehl-violett, Lichter warm,
 * etwas mehr Saettigung, sanfte Vignette (Ecken ~-25 %, Bildmitte unberuehrt, damit
 * Kartentexte in Nahaufnahmen nicht leiden) und Dithering gegen Streifen in den dunklen
 * Verlaeufen (statisch je Pixel: kostet den Videoencoder nichts).
 */
const GRADE_GLSL = `
vec3 t3dGrade( vec3 c, vec2 fc ) {
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  c *= mix( vec3( 0.93, 0.95, 1.08 ), vec3( 1.04, 1.0, 0.93 ), smoothstep( 0.03, 0.45, l ) );
  c = max( mix( vec3( l ), c, 1.07 ), 0.0 );
  vec2 q = fc / vec2( ${SPEC.W.toFixed(1)}, ${SPEC.H.toFixed(1)} ) - 0.5;
  q.x *= ${((SPEC.W / SPEC.H) * 1.25).toFixed(4)};
  c *= 1.0 - 0.32 * smoothstep( 0.28, 0.78, length( q ) );
  float n = fract( 52.9829189 * fract( dot( fc, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5;
  vec3 s = sqrt( c ) + n * ( 1.6 / 255.0 );
  return s * s;
}`;
const q = new URLSearchParams(location.search);
// Kantenglaettung: MSAA (Standard; in SwiftShader so teuer wie FXAA, glaettet aber die Konturen sauberer), fxaa oder none
let AA = q.get("aa") || "msaa";

let resolveReady, rejectReady;
const ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
window.assetsReady = () => ready;

const renderer = new THREE.WebGLRenderer({ antialias: AA === "msaa", preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(SPEC.W, SPEC.H, false);
renderer.domElement.id = "gl";
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Tonwert "Neutral" + Farbgebung + Vignette + Dithering in EINER Funktion, die three.js in jedes
// Material einsetzt (CustomToneMapping): kein zusaetzlicher Vollbild-Durchgang.
THREE.ShaderChunk.tonemapping_pars_fragment = THREE.ShaderChunk.tonemapping_pars_fragment.replace(
  "vec3 CustomToneMapping( vec3 color ) { return color; }",
  GRADE_GLSL + "\nvec3 CustomToneMapping( vec3 color ) { return t3dGrade( NeutralToneMapping( color ), gl_FragCoord.xy ); }"
);
renderer.toneMapping = THREE.CustomToneMapping;
renderer.toneMappingExposure = 1.0;
document.body.insertBefore(renderer.domElement, document.body.firstChild);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(44, SPEC.W / SPEC.H, 0.05, 30);

// --- Nachbearbeitung: Szene (HDR) -> Tonwert "Neutral" + sRGB (8 bit) -> FXAA.
// (Ein einziger Durchgang mit FXAA direkt auf dem HDR-Bild war in SwiftShader langsamer.)
const rt = new THREE.WebGLRenderTarget(SPEC.W, SPEC.H, { type: THREE.HalfFloatType, depthBuffer: true });
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const TONE = `
    vec3 neutral(vec3 color) {
      const float S = 0.76; const float D = 0.15;
      float x = min(color.r, min(color.g, color.b));
      float off = x < 0.08 ? x - 6.25 * x * x : 0.04;
      color -= off;
      float peak = max(color.r, max(color.g, color.b));
      if (peak < S) return color;
      float d = 1.0 - S;
      float np = 1.0 - d * d / (peak + d - S);
      color *= np / peak;
      float g = 1.0 - 1.0 / (D * (peak - np) + 1.0);
      return mix(color, vec3(np), g);
    }
    vec3 srgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
`;
const VERT = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
const rt2 = new THREE.WebGLRenderTarget(SPEC.W, SPEC.H, { type: THREE.UnsignedByteType, depthBuffer: false });
const toneMat = new THREE.ShaderMaterial({
  uniforms: { tDiffuse: { value: rt.texture } },
  vertexShader: VERT,
  fragmentShader: "uniform sampler2D tDiffuse; varying vec2 vUv;\n" + TONE + GRADE_GLSL + "\nvoid main() { gl_FragColor = vec4(srgb(t3dGrade(neutral(texture2D(tDiffuse, vUv).rgb), gl_FragCoord.xy)), 1.0); }",
  depthTest: false,
  depthWrite: false,
});
const fxaaMat = new THREE.ShaderMaterial({
  uniforms: THREE.UniformsUtils.clone(FXAAShader.uniforms),
  vertexShader: VERT,
  fragmentShader: FXAAShader.fragmentShader,
  depthTest: false,
  depthWrite: false,
});
fxaaMat.uniforms.resolution.value.set(1 / SPEC.W, 1 / SPEC.H);
fxaaMat.uniforms.tDiffuse.value = rt2.texture;
const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), toneMat);
const quadScene = new THREE.Scene();
quadScene.add(quad);

function draw() {
  if (AA === "fxaa") {
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    quad.material = toneMat;
    renderer.setRenderTarget(rt2);
    renderer.render(quadScene, quadCam);
    quad.material = fxaaMat;
    renderer.setRenderTarget(null);
    renderer.render(quadScene, quadCam);
  } else {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }
}

async function init() {
  const T0 = performance.now();
  const mark = (m) => console.log("init " + m + " " + Math.round(performance.now() - T0) + " ms");
  const TL = makeTimeline(SPEC);
  const ctx = { SPEC, TL };
  const room = buildRoom(scene, SPEC);
  mark("room");
  const cards = await buildCards(scene, ctx);
  mark("cards");
  Object.assign(ctx, { slotPos: cards.slotPos, cardPos: cards.cardPos, holdPos: cards.holdPos, textTarget: cards.textTarget, deckPos: cards.deckPos });
  const rig = makeCamRig(ctx);
  ctx.camPos = rig.camPos;
  const chars = buildCharacters(scene, ctx);
  mark("chars");
  const overlay = makeOverlay(ctx);
  window.__debug = { THREE, room, chars, cards, rig, scene, camera, renderer, setAA: (v) => (AA = v) };
  await document.fonts.ready;
  window.fitAllText();
  const v = new THREE.Vector3();

  window.renderAt = (t) => {
    const p = rig.pose(t);
    camera.position.copy(p.pos);
    camera.fov = p.fov;
    camera.updateProjectionMatrix();
    camera.lookAt(p.look);
    cards.update(t);
    chars.update(t);
    room.update(t);
    draw();
    const who = SPEC.lines[TL.lineAt(t)].who;
    v.copy(chars.headWorld(who)).project(camera);
    overlay.headFrame(t);
    overlay.stopFrame(t);
    overlay.finFrame(t);
    overlay.subFrame(t, ((v.x + 1) / 2) * 1080);
    return renderer.info.render.triangles;
  };
  // Shader kompilieren / Texturen hochladen, damit das erste Bild nicht haengt
  mark("fonts");
  window.renderAt(0);
  mark("first frame");
  window.renderAt(Math.min(SPEC.total - 0.1, 3));
  window.renderAt(0);
  mark("warm");
  window.glInfo = (() => { const g = renderer.getContext(); const d = g.getExtension("WEBGL_debug_renderer_info"); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER); })();
}

init().then(resolveReady, (e) => { console.error("table3d init failed:", e && e.stack ? e.stack : e); rejectReady(e); });
