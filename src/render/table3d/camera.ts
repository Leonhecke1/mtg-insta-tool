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
  /** Laenge bis zur naechsten Einstellung (fuer die Drift) */
  dur: number;
}

export function planShots(lines: TimedLine3[], total: number): Shot[] {
  const shots: Shot[] = [];
  const push = (at: number, kind: ShotKind, o: { who?: "A" | "B"; card?: number } = {}, blend = 0.85) => {
    const last = shots[shots.length - 1];
    if (last && last.kind === kind && last.who === o.who && last.card === o.card) return;
    // zu kurz hintereinander (ausser Karten-Fahrten): die vorige Einstellung ersetzen
    if (last && at - last.at < 0.9 && !/^card/.test(last.kind) && shots.length > 1) shots.pop();
    shots.push({ at: Math.max(0, at), blend: shots.length ? blend : 0, kind, ...o, dur: 0 });
  };
  let lastSingle: "A" | "B" | null = null;
  lines.forEach((l, i) => {
    const h = l.headline?.kind;
    if (i === 0) {
      push(0, "estab");
      return;
    }
    if (l.stop && l.pop != null) push(l.start + 0.05, "cardStop", { card: l.pop }, 0.9);
    else if (l.pop != null) {
      const prev = lines[i - 1];
      if (prev && prev.pop === l.pop && !prev.stop) {
        // dieselbe Karte schon gross: nicht noch einmal ganz heran, Karte vorne + sprechende Figur
        push(l.start, "cardSplit", { card: l.pop, who: l.who }, 0.8);
      } else {
        const last = shots[shots.length - 1];
        // nach der Split-Einstellung einer anderen Karte: neue Karte kommt an dieselbe Stelle
        // (Kamera bleibt fast stehen), statt quer ueber die Koepfe zur Nahaufnahme zu fahren
        if (last && last.kind === "cardSplit") push(l.start + 0.05, "cardSplit", { card: l.pop, who: l.who }, 0.8);
        else push(l.start + POP3.FULL_AT, "cardFull", { card: l.pop }, 0.85);
        push(l.start + POP3.TEXT_AT, "cardText", { card: l.pop }, POP3.TEXT_DUR);
        // Text ~1.5-2 s lesbar (Marker fertig bei HL_AT+HL_DUR), dann zurueck zur Figur
        const splitAt = l.start + POP3.SPLIT_AT;
        if (l.start + l.dur - splitAt > 0.9) push(splitAt, "cardSplit", { card: l.pop, who: l.who }, 0.9);
      }
    } else if (h === "result") push(l.start - 0.1, "result", {}, 1.0);
    else if (h === "cta") push(l.start, "cta", {}, 0.9);
    else if (l.glow?.length) push(l.start, "top", {}, 0.9);
    else if (h === "needs" || h === "plan") push(l.start, "two", {}, 0.85);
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
  shots.forEach((s, i) => (s.dur = Math.max(0.5, (shots[i + 1]?.at ?? total) - s.at)));
  return shots;
}
