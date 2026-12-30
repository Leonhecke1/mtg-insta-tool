/**
 * Die zwei Figuren des Tisch-Reels, als eigenes SVG gezeichnet (eigene Arbeit,
 * keine fremden Assets, keine Anlehnung an bekannte Figuren).
 *
 *   A "die Neugierige": kupferrote Haare mit Dutt, Sommersprossen, petrolfarbener Hoodie
 *   B "der Erklaerer":  kurze Locken, Vollbart, runde Brille, senffarbener Pullover
 *
 * Aufbau je Figur (lokale Koordinaten, (0,0) = Halsansatz):
 *   g.body (Oberkoerper) > g.head (dreht/nickt um den Hals) > g.feat (Gesicht, verschiebt
 *   sich fuer die 3/4-Ansicht) > g.eye (blinzelt per scaleY) > g.iris (Blickrichtung),
 *   g.brows (heben sich), g.mouth > g[data-m=A..H,X] (Mundformen wie bei Rhubarb Lip Sync).
 * Arme zeichnet die Seite getrennt (ueber dem Tisch), siehe page.ts.
 */

export const OUTLINE = "#33211d";

export interface Palette {
  skin: string;
  skinShade: string;
  hair: string;
  hairHi: string;
  shirt: string;
  shirtDark: string;
}

export const PAL_A: Palette = { skin: "#F7CDAA", skinShade: "#E3A782", hair: "#CF5A2B", hairHi: "#E98552", shirt: "#2A9D8F", shirtDark: "#1F7A6F" };
export const PAL_B: Palette = { skin: "#A9714E", skinShade: "#8A5739", hair: "#2E201B", hairHi: "#4A3529", shirt: "#E6A33A", shirtDark: "#B97E22" };

const O = `stroke="${OUTLINE}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"`;

/** Mundformen (Rhubarb: A=M/B/P zu, B=Zaehne leicht offen, C=offen, D=weit offen, E=rund, F=Kussmund, G=F/V, H=L, X=Ruhe) */
function mouths(skinShade: string): string {
  const IN = "#5E1A26";
  const T = "#FFFFFF";
  const TG = "#E46A78";
  const m = (k: string, body: string) => `<g data-m="${k}" style="display:none">${body}</g>`;
  return [
    m("X", `<path d="M-26,-3 Q0,13 26,-3" fill="none" ${O}/>`),
    m("A", `<path d="M-25,0 Q0,6 25,0" fill="none" ${O} stroke-width="7"/><path d="M-12,10 Q0,13 12,10" fill="none" stroke="${skinShade}" stroke-width="4" stroke-linecap="round"/>`),
    m("B", `<path d="M-28,-6 Q0,-10 28,-6 Q26,11 0,13 Q-26,11 -28,-6 Z" fill="${IN}" ${O} stroke-width="5"/><path d="M-23,-6 Q0,-9 23,-6 L21,2 Q0,4 -21,2 Z" fill="${T}"/>`),
    m("C", `<path d="M-30,-8 Q0,-14 30,-8 Q28,22 0,27 Q-28,22 -30,-8 Z" fill="${IN}" ${O} stroke-width="5"/><path d="M-25,-8 Q0,-12 25,-8 L23,-1 Q0,1 -23,-1 Z" fill="${T}"/><ellipse cx="0" cy="18" rx="15" ry="6" fill="${TG}"/>`),
    m("D", `<path d="M-34,-10 Q0,-18 34,-10 Q32,36 0,43 Q-32,36 -34,-10 Z" fill="${IN}" ${O} stroke-width="5"/><path d="M-28,-10 Q0,-15 28,-10 L26,-2 Q0,0 -26,-2 Z" fill="${T}"/><ellipse cx="0" cy="30" rx="19" ry="9" fill="${TG}"/>`),
    m("E", `<path d="M-22,-10 Q0,-16 22,-10 Q24,20 0,26 Q-24,20 -22,-10 Z" fill="${IN}" ${O} stroke-width="5"/><ellipse cx="0" cy="17" rx="11" ry="5" fill="${TG}"/>`),
    m("F", `<ellipse cx="0" cy="2" rx="13" ry="12" fill="${IN}" ${O} stroke-width="6"/><path d="M-9,-11 Q0,-15 9,-11" fill="none" stroke="${skinShade}" stroke-width="3"/>`),
    m("G", `<path d="M-28,-6 Q0,-12 28,-6 Q24,12 0,14 Q-24,12 -28,-6 Z" fill="${IN}" ${O} stroke-width="5"/><path d="M-22,-7 Q0,-10 22,-7 L20,6 Q0,8 -20,6 Z" fill="${T}"/>`),
    m("H", `<path d="M-29,-8 Q0,-14 29,-8 Q27,21 0,26 Q-27,21 -29,-8 Z" fill="${IN}" ${O} stroke-width="5"/><path d="M-24,-8 Q0,-12 24,-8 L22,-2 Q0,0 -22,-2 Z" fill="${T}"/><ellipse cx="0" cy="5" rx="14" ry="9" fill="${TG}"/>`),
  ].join("");
}

function eye(cx: number, cy: number, rx: number, ry: number, iris: number, irisColor: string, lash: boolean): string {
  return `<g class="eye" data-cx="${cx}" data-cy="${cy}">
    <ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="#fff" ${O} stroke-width="5"/>
    <g class="iris"><circle cx="${cx}" cy="${cy + 2}" r="${iris}" fill="${irisColor}"/><circle cx="${cx}" cy="${cy + 2}" r="${iris * 0.52}" fill="#1B1212"/>
      <circle cx="${cx + iris * 0.38}" cy="${cy - iris * 0.4}" r="${iris * 0.32}" fill="#fff"/></g>
    ${lash ? `<path d="M${cx - rx - 2},${cy - 4} Q${cx},${cy - ry - 12} ${cx + rx + 2},${cy - 6}" fill="none" ${O} stroke-width="7"/><path d="M${cx + (cx < 0 ? -rx : rx)},${cy - 8} l${cx < 0 ? -9 : 9},-8" fill="none" ${O} stroke-width="5"/>` : ""}
  </g>`;
}

/** Hoodie / Pullover */
function torso(p: Palette, w: number, kind: "hoodie" | "sweater"): string {
  const body = `<path d="M${-w},440 L${-w},130 C${-w},60 ${-w + 45},36 -62,28 L62,28 C${w - 45},36 ${w},60 ${w},130 L${w},440 Z" fill="${p.shirt}" ${O}/>`;
  const neck = `<path d="M-32,-50 L-32,34 Q0,52 32,34 L32,-50 Z" fill="${p.skin}" ${O}/><path d="M-32,4 Q0,22 32,4 L32,30 Q0,48 -32,30 Z" fill="${p.skinShade}" opacity=".55"/>`;
  if (kind === "hoodie") {
    return `${neck}${body}
      <path d="M-78,26 C-70,86 70,86 78,26 C60,4 -60,4 -78,26 Z" fill="${p.shirtDark}" ${O}/>
      <path d="M-44,30 C-30,62 30,62 44,30" fill="none" ${O} stroke-width="5"/>
      <path d="M-24,66 L-28,150" stroke="#F4EBD6" stroke-width="7" stroke-linecap="round"/><path d="M24,66 L28,150" stroke="#F4EBD6" stroke-width="7" stroke-linecap="round"/>
      <circle cx="-28" cy="154" r="6" fill="#C9C0AA"/><circle cx="28" cy="154" r="6" fill="#C9C0AA"/>
      <path d="M${-w + 30},140 Q${-w + 24},260 ${-w + 30},330" fill="none" stroke="${p.shirtDark}" stroke-width="6" stroke-linecap="round" opacity=".7"/>
      <path d="M${w - 30},140 Q${w - 24},260 ${w - 30},330" fill="none" stroke="${p.shirtDark}" stroke-width="6" stroke-linecap="round" opacity=".7"/>`;
  }
  return `${neck}${body}
    <path d="M-60,26 L0,104 L60,26" fill="none" stroke="${p.shirtDark}" stroke-width="14" stroke-linejoin="round"/>
    <path d="M-36,22 L0,64 L-6,22 Z" fill="#F7F3EA" ${O} stroke-width="4"/><path d="M36,22 L0,64 L6,22 Z" fill="#F7F3EA" ${O} stroke-width="4"/>
    <path d="M-60,26 L0,104 L60,26" fill="none" ${O} stroke-width="4"/>
    ${[160, 230, 300].map((y) => `<path d="M${-w + 18},${y} Q0,${y + 14} ${w - 18},${y}" fill="none" stroke="${p.shirtDark}" stroke-width="5" opacity=".35"/>`).join("")}
    <circle cx="${w - 62}" cy="120" r="17" fill="#6C4FA3" ${O} stroke-width="4"/><path d="M${w - 62},110 l5,10 l-5,10 l-5,-10 Z" fill="#F4E6FF"/>`;
}

/** Figur A: die Neugierige */
export function characterA(): string {
  const p = PAL_A;
  return `<g class="body">${torso(p, 150, "hoodie")}
    <g class="head">
      <circle cx="0" cy="-318" r="50" fill="${p.hair}" ${O}/>
      <path d="M-22,-350 Q0,-362 20,-350" fill="none" stroke="${p.hairHi}" stroke-width="7" stroke-linecap="round"/>
      <path d="M-40,-284 Q0,-270 40,-284" fill="none" ${O} stroke-width="5"/>
      <ellipse cx="0" cy="-150" rx="152" ry="160" fill="${p.hair}" ${O}/>
      <g class="ears"><circle cx="-124" cy="-138" r="24" fill="${p.skin}" ${O}/><circle cx="124" cy="-138" r="24" fill="${p.skin}" ${O}/></g>
      <ellipse cx="0" cy="-138" rx="123" ry="134" fill="${p.skin}" ${O}/>
      <g class="feat">
        <ellipse cx="-74" cy="-92" rx="25" ry="14" fill="#F4978E" opacity=".55"/><ellipse cx="74" cy="-92" rx="25" ry="14" fill="#F4978E" opacity=".55"/>
        ${[[-86, -110], [-70, -104], [-92, -98], [-60, -114]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.2" fill="#C47A55"/><circle cx="${-x}" cy="${y}" r="3.2" fill="#C47A55"/>`).join("")}
        ${eye(-46, -148, 25, 30, 17, "#5B3A29", true)}${eye(46, -148, 25, 30, 17, "#5B3A29", true)}
        <g class="brows"><path d="M-74,-196 Q-48,-212 -20,-200" fill="none" stroke="#8C3B1A" stroke-width="10" stroke-linecap="round"/><path d="M74,-196 Q48,-212 20,-200" fill="none" stroke="#8C3B1A" stroke-width="10" stroke-linecap="round"/></g>
        <path d="M-3,-118 Q7,-106 -3,-98" fill="none" stroke="${p.skinShade}" stroke-width="5" stroke-linecap="round"/>
        <g class="mouth" transform="translate(0,-62)">${mouths(p.skinShade)}</g>
      </g>
      <g class="fronthair"><path d="M-130,-140 C-140,-250 -60,-300 10,-296 C95,-292 142,-236 130,-140 C122,-178 104,-200 80,-208 C66,-186 36,-182 14,-196 C-6,-180 -40,-178 -58,-200 C-82,-188 -112,-172 -130,-140 Z" fill="${p.hair}" ${O}/>
        <path d="M-70,-262 Q-20,-284 40,-272" fill="none" stroke="${p.hairHi}" stroke-width="8" stroke-linecap="round" opacity=".8"/></g>
    </g></g>`;
}

/** Figur B: der Erklaerer */
export function characterB(): string {
  const p = PAL_B;
  const curls = [-100, -70, -38, -4, 30, 64, 96].map((x, i) => `<circle cx="${x}" cy="${-262 - Math.sin((i / 6) * Math.PI) * 34}" r="${30 + (i % 2) * 4}" fill="${p.hair}" ${O}/>`).join("");
  return `<g class="body">${torso(p, 166, "sweater")}
    <g class="head">
      <g class="ears"><circle cx="-118" cy="-140" r="25" fill="${p.skin}" ${O}/><circle cx="118" cy="-140" r="25" fill="${p.skin}" ${O}/></g>
      ${curls}
      <path d="M-114,-196 C-114,-258 -70,-282 0,-282 C70,-282 114,-258 114,-196 L114,-112 C114,-44 62,-18 0,-18 C-62,-18 -114,-44 -114,-112 Z" fill="${p.skin}" ${O}/>
      <path d="M-118,-180 C-126,-246 -84,-292 -20,-292 C36,-300 120,-270 118,-180 C104,-214 84,-232 54,-236 C34,-222 8,-224 -6,-240 C-26,-224 -52,-222 -70,-238 C-92,-228 -108,-210 -118,-180 Z" fill="${p.hair}" ${O}/>
      <g class="feat">
        <path d="M-116,-150 L-114,-108 C-114,-24 -62,6 0,6 C62,6 114,-24 114,-108 L116,-150 C104,-118 92,-96 66,-92 C36,-88 -36,-88 -66,-92 C-92,-96 -104,-118 -116,-150 Z" fill="${p.hair}" ${O}/>
        <path d="M-70,-60 Q-30,-40 0,-44 Q30,-40 70,-60" fill="none" stroke="${p.hairHi}" stroke-width="5" opacity=".7" stroke-linecap="round"/>
        ${eye(-44, -152, 19, 22, 12, "#3B2418", false)}${eye(44, -152, 19, 22, 12, "#3B2418", false)}
        <g class="glasses"><circle cx="-46" cy="-152" r="37" fill="rgba(255,255,255,.12)" stroke="#1E1A1A" stroke-width="8"/><circle cx="46" cy="-152" r="37" fill="rgba(255,255,255,.12)" stroke="#1E1A1A" stroke-width="8"/>
          <path d="M-10,-158 Q0,-166 10,-158" fill="none" stroke="#1E1A1A" stroke-width="7"/><path d="M-83,-156 L-112,-150" stroke="#1E1A1A" stroke-width="6"/><path d="M83,-156 L112,-150" stroke="#1E1A1A" stroke-width="6"/>
          <path d="M-66,-172 l14,-8" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7"/><path d="M26,-172 l14,-8" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7"/></g>
        <g class="brows"><path d="M-78,-204 Q-50,-220 -16,-208" fill="none" stroke="${p.hair}" stroke-width="13" stroke-linecap="round"/><path d="M78,-204 Q50,-220 16,-208" fill="none" stroke="${p.hair}" stroke-width="13" stroke-linecap="round"/></g>
        <path d="M-4,-140 Q-16,-106 0,-102 Q14,-102 10,-112" fill="none" stroke="#6E432C" stroke-width="6" stroke-linecap="round"/>
        <g class="mouth" transform="translate(0,-58) scale(1.05)">${mouths(p.skinShade)}</g>
        <path d="M-50,-80 C-32,-96 -8,-92 0,-85 C8,-92 32,-96 50,-80 C32,-72 10,-75 0,-78 C-10,-75 -32,-72 -50,-80 Z" fill="${p.hair}" ${O} stroke-width="4"/>
      </g>
    </g></g>`;
}

/** Hand (Faeustling-Stil) mit Daumen; dir = Richtung des Unterarms in Grad */
export const HAND_R = 31;
