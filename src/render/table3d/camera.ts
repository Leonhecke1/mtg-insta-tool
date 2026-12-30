import { POP3, TimedLine3 } from "./timing";

/**
 * Kamera-Plan (regelbasiert): je Zeile eine oder zwei Einstellungen. Die Seite rechnet
 * aus der Art der Einstellung die Kameraposition (assets/table3d/js/camrig.js) und
 * blendet zwischen zwei Einstellungen weich ueber (easeInOut ueber `blend` Sekunden);
 * innerhalb einer Einstellung driftet die Kamera langsam. Keine harten Schnitte.
 *
 *   estab    Totale von oben: beide Figuren, Tisch, Karten (Hook, Austeilen)
 *   two      Zwei-Personen-Einstellung auf Augenhoehe
 *   single   Nah auf die sprechende Figur (who)
 *   cardFull Karte schwebt vor der Kamera, Figuren seitlich dahinter
 *   cardText Fahrt auf den markierten Text der Karte
 *   cardSplit Karte vorne seitlich (gesenkt), sprechende Figur ganz dahinter sichtbar
 *   cardStop Karte oben im Bild, darunter die Antworten ("How to stop it")
 *   top      Blick von oben auf den Tisch (Loop-Schritte, Karten leuchten)
 *   result   Rueckfahrt, leichte Untersicht (Ergebnis)
 *   cta      Zwei-Personen, etwas naeher (Frage an die Zuschauer)
 */

export type ShotKind = "estab" | "two" | "single" | "cardFull" | "cardText" | "cardSplit" | "cardStop" | "top" | "result" | "cta";

export interface Shot {
  at: number;
  /** Ueberblendzeit von der vorigen Einstellung */
  blend: number;
  kind: ShotKind;
  who?: "A" | "B";
  card?: number;
  /** urspruenglicher Zeitpunkt, wenn der Schnitt verzoegert wurde (Kartenbewegung beginnt hier) */
  cardAt?: number;
  /** Laenge bis zur naechsten Einstellung (fuer die Drift) */
  dur: number;
}

/** harter Schnitt (Ueberblendzeit ~0: ab dem naechsten Bild gilt die neue Einstellung) */
export const CUT = 0.001;

export function planShots(lines: TimedLine3[], total: number): Shot[] {
  const shots: Shot[] = [];
  const push = (at: number, kind: ShotKind, o: { who?: "A" | "B"; card?: number } = {}, blend = 1.3) => {
    const last = shots[shots.length - 1];
    if (last && last.kind === kind && last.who === o.who && last.card === o.card) return;
    // zu kurz hintereinander (ausser Karten-Fahrten): die vorige Einstellung ersetzen
    if (last && at - last.at < 1.6 && !/^card/.test(last.kind) && shots.length > 1) shots.pop();
    shots.push({ at: Math.max(0, at), blend: shots.length ? blend : 0, kind, ...o, dur: 0 });
  };
  let lastSingle: "A" | "B" | null = null;
  lines.forEach((l, i) => {
    const h = l.headline?.kind;
    if (i === 0) {
      push(0, "estab");
      return;
    }
    if (l.stop && l.pop != null) push(l.start + 0.05, "cardStop", { card: l.pop }, 1.3);
    else if (l.pop != null) {
      const prev = lines[i - 1];
      if (prev && prev.pop === l.pop && !prev.stop) {
        // dieselbe Karte schon gross: nicht noch einmal ganz heran, Karte vorne + sprechende Figur
        push(l.start, "cardSplit", { card: l.pop, who: l.who }, 1.2);
      } else {
        const last = shots[shots.length - 1];
        // nach der Split-Einstellung einer anderen Karte: neue Karte kommt an dieselbe Stelle
        // (Kamera bleibt fast stehen), statt quer ueber die Koepfe zur Nahaufnahme zu fahren
        if (last && (last.kind === "cardSplit" || (last.kind === "cardFull" && last.card !== l.pop))) {
          // vorige Einstellung halten, bis die alte Karte gesunken und die neue fast an der Split-Stelle ist
          // (cards.js hebt die direkt folgende Karte ab start-0.25 in 0.85 s); sonst ~1 s Figur ohne Karte
          push(l.start + 0.65, "cardSplit", { card: l.pop, who: l.who }, 1.2);
          const sp = shots[shots.length - 1];
          if (sp.kind === "cardSplit" && sp.card === l.pop) sp.cardAt = l.start - 0.25;
          push(l.start + POP3.TEXT_AT, "cardFull", { card: l.pop }, 1.3);
        } else push(l.start + POP3.FULL_AT, "cardFull", { card: l.pop }, 1.3);
        // (keine Textfeld-Nahaufnahme mehr: cardFull zeigt immer die ganze Karte und faehrt ab TEXT_AT sanft auf ~1.15x)
        // Text ~1.5-2 s lesbar (Marker fertig bei HL_AT+HL_DUR), dann zurueck zur Figur
        // spaetestens 0,9 s vor Zeilenende zurueck zur Figur (am Zeilenende sinkt die Karte, eine Nahaufnahme
        // zeigte dann leere Luft), aber erst wenn der Marker fertig ist
        const hlDone = l.start + POP3.HL_AT + POP3.HL_DUR + 0.25;
        const splitAt = Math.max(hlDone, Math.min(l.start + POP3.SPLIT_AT, l.start + l.dur - 1.2));
        // folgt direkt die naechste Karte, schneidet deren Zeile ohnehin auf die Split-Einstellung: Nahaufnahme halten
        const nx = lines[i + 1], nextPops = !!nx && nx.pop != null && !nx.stop;
        if (!nextPops && l.start + l.dur - splitAt > 0.9) push(splitAt, "cardSplit", { card: l.pop, who: l.who }, 1.3);
      }
    } else if (h === "result") push(l.start - 0.1, "result", {}, 1.5);
    else if (h === "cta") push(l.start, "cta", {}, 1.3);
    else if (l.glow?.length) push(l.start, "top", {}, 1.3);
    else if (h === "needs" || h === "plan") push(l.start, "two", {}, 1.3);
    else if (l.dur < 2.3) {
      // kurze Zeile: kein eigener Schnitt auf die Figur, sondern beide im Bild (haelt Einstellungen laenger)
      const prev = shots[shots.length - 1];
      if (!prev || prev.kind !== "two") push(l.start, "two");
    }
    else {
      // dieselbe Figur zweimal nah hintereinander wirkt statisch -> dann Zwei-Personen
      const prev = shots[shots.length - 1];
      const fromCard = prev && /^card/.test(prev.kind);
      if (lastSingle === l.who && !fromCard) push(l.start, "two");
      else push(l.start, "single", { who: l.who });
    }
    const cur = shots[shots.length - 1];
    lastSingle = cur.kind === "single" ? cur.who ?? null : cur.kind === "two" ? null : lastSingle;
  });
  // Weiche Fahrt nur, wenn das Bild dabei gueltig bleibt: innerhalb derselben Karte (Ganz -> Text -> Split),
  // Split -> Split (Kamera steht fast) und zwischen Zwei-Personen-Bildern.
  // Sonst (Figur A <-> B, Karte <-> Figur, Zwei-Personen <-> Nah) ein harter Schnitt: eine Fahrt dazwischen
  // zeigt zwangslaeufig halbe Gesichter (auch ein schneller Reissschwenk, getestet).
  const wide = (s: Shot) => s.kind === "estab" || s.kind === "two" || s.kind === "result" || s.kind === "cta";
  for (let k = 1; k < shots.length; k++) {
    const a = shots[k - 1], b = shots[k];
    const close = (s: Shot) => s.kind === "cardFull" || s.kind === "cardText" || s.kind === "cardStop";
    const sameCardClose = a.card != null && a.card === b.card && close(a) && close(b);
    const splitToSplit = a.kind === "cardSplit" && b.kind === "cardSplit" && a.who === b.who;

    // Draufsicht immer mit Schnitt (jede Fahrt dorthin streift die Koepfe am Bildrand)
    const smooth = sameCardClose || splitToSplit || (wide(a) && wide(b));
    if (!smooth) {
      b.blend = CUT;
      // Schnitt auf eine Karten-Nahaufnahme erst, wenn die Karte (fast) da ist (sonst leere Luft / Koepfe):
      // aus dem Tisch hochheben ~0.6 s, aus der Split-Position zurueckgleiten ~0.5 s
      const wait = a.kind === "cardSplit" && b.kind === "cardFull" ? 0.75 : b.kind === "cardFull" || b.kind === "cardStop" ? 0.9 : 0;
      if (wait) {
        b.cardAt = b.at; // Karte bewegt sich ab dem urspruenglichen Zeitpunkt
        b.at = Math.min(b.at + wait, (shots[k + 1]?.at ?? b.at + 1) - 0.2);
      }
    }
  }
  shots.forEach((s, i) => (s.dur = Math.max(0.5, (shots[i + 1]?.at ?? total) - s.at)));
  return shots;
}
