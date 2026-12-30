// Kleine Helfer: Easing, deterministisches Rauschen, Zeitachse. Alles rein funktional.

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a, b, k) => a + (b - a) * k;
export const smooth01 = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
export const easeInOut = (x) => { x = clamp01(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
export const easeOut = (x) => 1 - Math.pow(1 - clamp01(x), 3);
export const easeIn = (x) => Math.pow(clamp01(x), 3);
export const easeOutBack = (x, c = 1.5) => { x = clamp01(x); return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
/** gedaempfte Feder: 0 -> 1 mit leichtem Ueberschwingen */
export const springOut = (x, f = 2.2, d = 5.5) => (x <= 0 ? 0 : 1 - Math.exp(-d * x) * Math.cos(f * Math.PI * x));
/** weicher Puls: 0 bei Rand, 1 in der Mitte eines Intervalls [a, b] mit Rampen r */
export const window01 = (t, a, b, rIn, rOut = rIn) => easeInOut((t - a) / rIn) * easeInOut((b - t) / rOut);

export function hash(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
/** glattes 1D-Rauschen (-1..1) */
export function noise1(x) {
  const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f);
  return lerp(hash(i) * 2 - 1, hash(i + 1) * 2 - 1, u);
}
export const fbm = (x) => noise1(x) * 0.65 + noise1(x * 2.13 + 7.1) * 0.35;

/** Mittelwert einer Funktion ueber die letzten `span` Sekunden: Nachschwingen ohne Zustand */
export function trail(fn, t, span = 0.2, n = 5) {
  let s = 0, w = 0;
  for (let k = 0; k < n; k++) { const wk = 1 - k / (n + 1); s += fn(t - (span * k) / (n - 1)) * wk; w += wk; }
  return s / w;
}
export function trailVec(fn, t, span = 0.2, n = 5) {
  const out = [0, 0, 0]; let w = 0;
  for (let k = 0; k < n; k++) {
    const wk = 1 - k / (n + 1), v = fn(t - (span * k) / (n - 1));
    out[0] += v[0] * wk; out[1] += v[1] * wk; out[2] += v[2] * wk; w += wk;
  }
  return [out[0] / w, out[1] / w, out[2] / w];
}

export function makeTimeline(SPEC) {
  const L = SPEC.lines;
  const lineAt = (t) => { for (let i = L.length - 1; i >= 0; i--) if (t >= L[i].start) return i; return 0; };
  return { L, lineAt };
}
