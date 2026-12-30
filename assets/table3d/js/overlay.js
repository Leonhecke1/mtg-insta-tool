// HTML-Ebenen ueber dem WebGL-Bild (1080x1920, scharf): Ueberschriften, Sprechblase, "How to stop it".
import { clamp01, easeInOut, easeOut, easeOutBack } from "./util.js";

export function makeOverlay(ctx) {
  const { SPEC, TL } = ctx;
  const L = SPEC.lines;
  const heads = [...document.querySelectorAll(".hd")].map((el) => ({ el, i: +el.dataset.h }));
  const fins = [...document.querySelectorAll(".finx")].map((el) => ({ el, i: +el.dataset.line }));
  function finFrame(t) {
    for (const f of fins) {
      const l = L[f.i], lt = t - l.start;
      const o = lt < 0 ? 0 : easeOutBack(clamp01((lt - 0.45) / 0.60), 0.6) * easeInOut(clamp01((l.dur - lt) / 0.3));
      f.el.style.opacity = clamp01(o).toFixed(3);
      f.el.style.visibility = o > 0 ? "visible" : "hidden";
      f.el.firstElementChild.style.transform = `translateX(-50%) scale(${(0.6 + 0.4 * o).toFixed(3)})`;
    }
  }
  const stops = [...document.querySelectorAll(".stopx")].map((el) => ({ el, i: +el.dataset.line, rows: [...el.querySelectorAll(".srow")] }));
  const subEl = document.getElementById("sub"), subTxt = subEl.querySelector(".txt"), tail = subEl.querySelector(".tail");
  // Loop-Zaehler: laufende Nummer je Loop-Zeile
  let loopN = 0;
  const loopIdx = L.map((l) => (l.head === "loop" ? ++loopN : 0));

  function headFrame(t) {
    for (const h of heads) {
      const l = L[h.i], next = L[h.i + 1], prev = L[h.i - 1];
      const lt = t - l.start, end = l.start + l.dur;
      const contIn = prev && prev.head === l.head && prev.pop == null;
      const contOut = next && next.head === l.head && next.pop == null;
      const inW = contIn ? (lt >= 0 ? 1 : 0) : easeOutBack(clamp01(lt / 0.63), 0.6);
      const fadeIn = contIn ? (lt >= 0 ? 1 : 0) : easeOut(clamp01(lt / 0.4));
      const outW = contOut ? (t < end ? 1 : 0) : easeInOut(clamp01((end - t) / 0.45));
      const o = lt < 0 ? 0 : fadeIn * outW;
      h.el.style.opacity = o.toFixed(3);
      if (o <= 0) { h.el.style.visibility = "hidden"; continue; }
      h.el.style.visibility = "visible";
      let sc = 0.6 + 0.4 * inW, ty = (1 - inW) * -30;
      if (l.head === "result") {
        const hit = clamp01((lt - 0.35) / 0.4);
        const inf = h.el.querySelector(".inf");
        if (inf) inf.style.transform = `scale(${(2.2 - 1.2 * easeOut(hit)).toFixed(3)})`, (inf.style.opacity = hit.toFixed(3));
        const burst = h.el.querySelector(".burst");
        if (burst) { burst.style.opacity = (0.9 * clamp01((lt - 0.3) / 0.3) * (0.8 + 0.2 * Math.sin(t * 1.8))).toFixed(3); burst.style.transform = `rotate(${(t * 7).toFixed(2)}deg)`; }
        h.el.querySelectorAll(".hl1").forEach((r, k) => { const p = easeOutBack(clamp01((lt - 0.7 - k * 0.28) / 0.60), 0.6); r.style.opacity = clamp01((lt - 0.7 - k * 0.28) / 0.2).toFixed(3); r.style.transform = `translateY(${((1 - p) * 40).toFixed(1)}px)`; });
        sc = 1; ty = 0;
      } else if (l.head === "loop") {
        const ctr = h.el.querySelector(".ctr");
        if (ctr) {
          ctr.textContent = String(loopIdx[h.i]);
          const k = clamp01(lt / 0.5);
          ctr.style.display = "inline-block";
          ctr.style.transform = `scale(${(1 + 0.18 * (1 - easeOut(k))).toFixed(3)})`;
        }
      } else if (l.head === "cta") {
        sc *= 1 + 0.02 * Math.sin(t * 4);
      }
      // Zeilen (needs/plan) nacheinander
      if (l.head === "needs" || l.head === "plan") {
        h.el.querySelectorAll(".hl1").forEach((r, k) => { const p = easeOutBack(clamp01((lt - 0.25 - k * 0.2) / 0.60), 0.6); r.style.opacity = clamp01((lt - 0.25 - k * 0.2) / 0.2).toFixed(3); r.style.transform = `translateX(${((1 - p) * -60).toFixed(1)}px)`; });
      }
      h.el.style.transform = `translateY(${ty.toFixed(1)}px) scale(${sc.toFixed(3)})`;
    }
  }

  function stopFrame(t) {
    for (const s of stops) {
      const l = L[s.i], lt = t - l.start;
      const o = lt < 0 ? 0 : easeOut(clamp01(lt / 0.3)) * easeInOut(clamp01((l.dur - lt) / 0.3));
      s.el.style.opacity = o.toFixed(3);
      s.el.style.visibility = o > 0 ? "visible" : "hidden";
      if (o <= 0) continue;
      s.rows.forEach((r, k) => {
        const a = SPEC.STOP3.ROW + k * SPEC.STOP3.ROW_GAP;
        const p = easeOutBack(clamp01((lt - a) / 0.60), 0.6);
        r.style.opacity = clamp01((lt - a) / 0.2).toFixed(3);
        r.style.transform = `translateX(${((1 - p) * 50).toFixed(1)}px)`;
      });
    }
  }

  let lastHtml = "";
  function subFrame(t, speakerScreenX) {
    const i = TL.lineAt(t), l = L[i], lt = t - l.start;
    const ch = SPEC.caps[i];
    let c = ch.findIndex((ws) => t < ws[ws.length - 1].z);
    if (c < 0) c = ch.length - 1;
    const ws = ch[c] || [];
    const html = ws.map((x) => '<span class="w' + (t >= x.a ? " on" : "") + (t >= x.a && t < x.z ? " now" : "") + '">' + x.w.replace(/[<&]/g, "") + "</span>").join(" ");
    if (html !== lastHtml) { subTxt.innerHTML = html; lastHtml = html; }
    const col = SPEC.speaker[l.who];
    subEl.style.setProperty("--sp", col.dark);
    const fadeIn = clamp01(t / 0.25);
    subEl.style.opacity = fadeIn.toFixed(3);
    const turn = i > 0 && L[i - 1].who !== l.who;
    const pop = i === 0 ? 0.92 + 0.08 * easeOutBack(clamp01(lt / 0.45), 0.6) : turn ? 1 - 0.025 * Math.exp(-lt * 6) * (lt < 0.8 ? Math.cos(lt * 10) : 0) : 1;
    subEl.style.transform = `scale(${pop.toFixed(4)})`;
    subEl.style.boxShadow = `0 14px 0 rgba(0,0,0,.28), inset 0 -10px 0 ${col.main}55`;
    const x = Math.max(40, Math.min(868, speakerScreenX - 56 - 30));
    tail.style.left = x.toFixed(1) + "px";
  }

  return { headFrame, stopFrame, subFrame, finFrame };
}
