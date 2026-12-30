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
const q = new URLSearchParams(location.search);
const AA = q.get("aa") || "fxaa";

let resolveReady, rejectReady;
const ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
window.assetsReady = () => ready;

const renderer = new THREE.WebGLRenderer({ antialias: AA === "msaa", preserveDrawingBuffer: true, powerPreference: "high-performance" });
renderer.setPixelRatio(1);
renderer.setSize(SPEC.W, SPEC.H, false);
renderer.domElement.id = "gl";
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;
document.body.insertBefore(renderer.domElement, document.body.firstChild);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(44, SPEC.W / SPEC.H, 0.05, 30);

// --- Nachbearbeitung ---
const rt = new THREE.WebGLRenderTarget(SPEC.W, SPEC.H, { type: THREE.HalfFloatType, depthBuffer: true });
const rt2 = new THREE.WebGLRenderTarget(SPEC.W, SPEC.H, { type: THREE.UnsignedByteType, depthBuffer: false });
const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const quadGeo = new THREE.PlaneGeometry(2, 2);
const outputMat = new THREE.ShaderMaterial({
  uniforms: { tDiffuse: { value: null }, exposure: { value: 1.0 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float exposure; varying vec2 vUv;
    vec3 neutral(vec3 color) {
      const float S = 0.76; const float D = 0.15;
      color *= exposure;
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
    void main() { vec3 c = texture2D(tDiffuse, vUv).rgb; gl_FragColor = vec4(srgb(neutral(c)), 1.0); }`,
  depthTest: false,
  depthWrite: false,
});
const fxaaMat = new THREE.ShaderMaterial({
  uniforms: THREE.UniformsUtils.clone(FXAAShader.uniforms),
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
  fragmentShader: FXAAShader.fragmentShader,
  depthTest: false,
  depthWrite: false,
});
fxaaMat.uniforms.resolution.value.set(1 / SPEC.W, 1 / SPEC.H);
const quad = new THREE.Mesh(quadGeo, outputMat);
const quadScene = new THREE.Scene();
quadScene.add(quad);

function draw() {
  if (AA === "fxaa") {
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    quad.material = outputMat;
    outputMat.uniforms.tDiffuse.value = rt.texture;
    renderer.setRenderTarget(rt2);
    renderer.render(quadScene, quadCam);
    quad.material = fxaaMat;
    fxaaMat.uniforms.tDiffuse.value = rt2.texture;
    renderer.setRenderTarget(null);
    renderer.render(quadScene, quadCam);
  } else {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }
}

async function init() {
  const TL = makeTimeline(SPEC);
  const ctx = { SPEC, TL };
  buildRoom(scene, SPEC);
  const cards = await buildCards(scene, ctx);
  Object.assign(ctx, { slotPos: cards.slotPos, cardPos: cards.cardPos, holdPos: cards.holdPos, textTarget: cards.textTarget, deckPos: cards.deckPos });
  const rig = makeCamRig(ctx);
  ctx.camPos = rig.camPos;
  const chars = buildCharacters(scene, ctx);
  const overlay = makeOverlay(ctx);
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
    draw();
    const who = SPEC.lines[TL.lineAt(t)].who;
    v.copy(chars.headWorld(who)).project(camera);
    overlay.headFrame(t);
    overlay.stopFrame(t);
    overlay.subFrame(t, ((v.x + 1) / 2) * 1080);
    return renderer.info.render.triangles;
  };
  // Shader kompilieren / Texturen hochladen, damit das erste Bild nicht haengt
  window.renderAt(0);
  window.renderAt(Math.min(SPEC.total - 0.1, 3));
  window.renderAt(0);
  window.glInfo = (() => { const g = renderer.getContext(); const d = g.getExtension("WEBGL_debug_renderer_info"); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER); })();
}

init().then(resolveReady, (e) => { console.error("table3d init failed:", e && e.stack ? e.stack : e); rejectReady(e); });
