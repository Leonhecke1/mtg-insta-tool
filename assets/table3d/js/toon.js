// Toon-Materialien: 3-Stufen-Schattierung + weiches Randlicht, Kontur als "inverted hull".
import * as THREE from "three";

const ramp = new THREE.DataTexture(new Uint8Array([105, 105, 105, 255, 185, 185, 185, 255, 255, 255, 255, 255]), 3, 1);
ramp.minFilter = ramp.magFilter = THREE.NearestFilter;
ramp.needsUpdate = true;

const cache = new Map();

/** Toon-Material mit Randlicht (rim) in der Lampenfarbe */
export function toon(color, o = {}) {
  const key = color + JSON.stringify(o);
  if (cache.has(key)) return cache.get(key);
  const m = new THREE.MeshToonMaterial({ color, gradientMap: ramp, ...(o.map ? { map: o.map } : {}), ...(o.emissive ? { emissive: o.emissive } : {}), transparent: !!o.transparent, side: o.side ?? THREE.FrontSide });
  const rim = new THREE.Color(o.rim ?? "#ffd9a8");
  const rimK = o.rimK ?? 0.35;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.rimColor = { value: rim };
    sh.uniforms.rimK = { value: rimK };
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 rimColor;\nuniform float rimK;")
      .replace(
        "#include <opaque_fragment>",
        `{ float fr = 1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
           outgoingLight += rimColor * rimK * smoothstep(0.55, 0.95, fr) * (0.6 + 0.4 * diffuseColor.rgb); }
         #include <opaque_fragment>`
      );
  };
  m.customProgramCacheKey = () => "toonrim";
  cache.set(key, m);
  return m;
}

const outlineCache = new Map();
/** Konturmaterial: Rueckseiten, Vertices entlang der Normalen nach aussen geschoben */
export function outlineMat(w = 0.012, color = "#22141c") {
  const key = w + color;
  if (outlineCache.has(key)) return outlineCache.get(key);
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.olw = { value: w };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float olw;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed += normalize(objectNormal) * olw;");
  };
  m.customProgramCacheKey = () => "outline";
  outlineCache.set(key, m);
  return m;
}

/** Mesh mit Toon-Material + Kontur (Kind-Mesh mit gleicher Geometrie) */
export function toonMesh(geo, color, o = {}) {
  const mesh = new THREE.Mesh(geo, o.material ?? toon(color, o));
  mesh.castShadow = o.cast !== false;
  mesh.receiveShadow = o.receive !== false;
  if (o.outline !== false) {
    const ol = new THREE.Mesh(geo, outlineMat(o.ow ?? 0.012, o.oc));
    ol.castShadow = false;
    ol.receiveShadow = false;
    ol.userData.isOutline = true;
    mesh.add(ol);
  }
  return mesh;
}

export function canvasTex(w, h, draw, o = {}) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = o.aniso ?? 4;
  if (o.repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(o.repeat[0], o.repeat[1]); }
  return t;
}

/** deterministischer Zufall fuer Texturen */
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}
