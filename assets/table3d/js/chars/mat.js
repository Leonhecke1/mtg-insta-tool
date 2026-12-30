// Figuren-Materialien: Toon-Schattierung (eigene Rampen), zweifarbiges Randlicht
// (warm von oben = Tischlampe, kuehl seitlich = Raum), optional Haar-Glanzband ("Engelsring").
import * as THREE from "three";
import { outlineMat } from "../toon.js";

function rampTex(vals) {
  const d = new Uint8Array(vals.length * 4);
  vals.forEach((v, i) => d.set([v, v, v, 255], i * 4));
  const t = new THREE.DataTexture(d, vals.length, 1);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}
const RAMPS = {
  // Stoff/Haar: drei klare Stufen (wie die Umgebung)
  hard: rampTex([150, 206, 255]),
  // Haut: weichere, hellere Stufen
  soft: rampTex([178, 214, 240, 255]),
};

const cache = new Map();

/**
 * o.ramp: "hard" | "soft"; o.rimK: Randlicht-Staerke; o.sheen: Glanzband (0..1, Haare);
 * o.side, o.emissive, o.transparent, o.opacity
 */
export function charMat(color, o = {}) {
  const key = color + JSON.stringify(o);
  if (cache.has(key)) return cache.get(key);
  const m = new THREE.MeshToonMaterial({
    color,
    gradientMap: RAMPS[o.ramp ?? "hard"],
    side: o.side ?? THREE.FrontSide,
    ...(o.emissive ? { emissive: o.emissive } : {}),
    transparent: !!o.transparent,
    opacity: o.opacity ?? 1,
  });
  const warm = new THREE.Color(o.rimWarm ?? "#ffd6a0");
  const cool = new THREE.Color(o.rimCool ?? "#9fb4ff");
  const rimK = o.rimK ?? 0.32;
  const sheen = o.sheen ?? 0;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.rimWarm = { value: warm };
    sh.uniforms.rimCool = { value: cool };
    sh.uniforms.rimK = { value: rimK };
    sh.uniforms.sheenK = { value: sheen };
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform vec3 rimWarm;\nuniform vec3 rimCool;\nuniform float rimK;\nuniform float sheenK;")
      .replace(
        "#include <opaque_fragment>",
        `{
           vec3 n = normalize(normal);
           vec3 vd = normalize(vViewPosition);
           float fr = 1.0 - clamp(dot(n, vd), 0.0, 1.0);
           vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
           float up = dot(n, upV);
           float rim = smoothstep(0.58, 0.93, fr);
           vec3 base = 0.55 + 0.45 * diffuseColor.rgb;
           outgoingLight += rimWarm * (rimK * rim * smoothstep(-0.15, 0.65, up)) * base;
           outgoingLight += rimCool * (rimK * 0.55 * rim * (1.0 - smoothstep(-0.3, 0.4, up))) * base;
           if (sheenK > 0.0) {
             // Glanzband: schmaler Streifen, wo die Normale schraeg nach oben zur Kamera zeigt
             float band = smoothstep(0.36, 0.46, up) * (1.0 - smoothstep(0.58, 0.7, up)) * smoothstep(0.25, 0.6, dot(n, vd));
             outgoingLight += sheenK * band * (0.35 + 0.65 * diffuseColor.rgb) * 0.55;
           }
         }
         #include <opaque_fragment>`
      );
  };
  m.customProgramCacheKey = () => "charmat" + (sheen > 0 ? "s" : "");
  cache.set(key, m);
  return m;
}

/** Mesh mit Figuren-Material + Kontur (inverted hull, gleiche Geometrie) */
export function charMesh(geo, color, o = {}) {
  const mesh = new THREE.Mesh(geo, o.material ?? charMat(color, o));
  mesh.castShadow = o.cast !== false;
  mesh.receiveShadow = !!o.receive;
  if (o.outline !== false) {
    const ol = new THREE.Mesh(geo, outlineMat(o.ow ?? 0.01, o.oc));
    ol.castShadow = false;
    ol.receiveShadow = false;
    ol.userData.isOutline = true;
    mesh.add(ol);
  }
  if (o.dynamic) {
    mesh.frustumCulled = false;
    mesh.children.forEach((c) => (c.frustumCulled = false));
  }
  return mesh;
}
