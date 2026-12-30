import { FinisherInfo, Headline, StopInfo } from "../table/dialogue";

/**
 * Zeitachse des 3D-Tisch-Reels. Alle Werte in Sekunden ab Zeilenbeginn; Bild (Browser),
 * Kamera-Plan und Ton-Cues nutzen dieselben Konstanten.
 */

/** Landung der ausgespielten Karten (wie im 2D-Tisch-Reel, damit Ton und Bild passen) */
export const PLAY_AT = (k: number) => 0.6 + k * 0.36;
/** Flugzeit einer ausgeteilten Karte bis zur Landung */
export const DEAL_FLIGHT = 0.85;

/** Zeile mit grosser Karte: Karte hebt ab, Kamera faehrt auf die Karte, dann auf den Text, Marker */
// (Runde 4: alles ~1.5x ruhiger; TEXT_AT/TEXT_DUR = sanfte Fahrt auf ~1.15x zum Textfeld, die Karte bleibt ganz im Bild)
export const POP3 = { LIFT_AT: 0.08, LIFT_DUR: 1.2, FULL_AT: 0.12, TEXT_AT: 1.5, TEXT_DUR: 1.6, HL_AT: 2.1, HL_DUR: 1.0, RETURN: 0.9, SPLIT_AT: 4.6 };
/** "How to stop it": Karte hebt ab, Fadenkreuz rastet ein, Antwort-Zeilen */
export const STOP3 = { LOCK: 1.35, ROW: 1.6, ROW_GAP: 0.55 };

export interface TimedLine3 {
  who: "A" | "B";
  say: string;
  start: number;
  dur: number;
  voice: number;
  pop?: number;
  glow?: number[];
  play?: number[];
  gesture?: string;
  headline?: Headline;
  stop?: StopInfo;
  /** "+ WIN CON": Zeile zeigt die Siegkarte (zaehlt nicht zur Combo) */
  finisher?: FinisherInfo;
}

/** Mindestdauer einer Zeile (Bewegungen brauchen Zeit, auch wenn der Satz kurz ist) */
export function minLineDur(l: { pop?: number; stop?: StopInfo; play?: number[]; headline?: Headline }): number {
  let min = 1.1;
  if (l.stop) min = STOP3.ROW + (l.stop.rows.length - 1) * STOP3.ROW_GAP + 1.7;
  else if (l.pop != null) min = POP3.HL_AT + POP3.HL_DUR + 0.7;
  if (l.play?.length) min = Math.max(min, PLAY_AT(l.play.length - 1) + 0.6);
  if (l.headline?.kind === "result") min = Math.max(min, 2.2);
  return min;
}
