import { FinisherInfo, Headline, StopInfo } from "../table/dialogue";

/**
 * Zeitachse des 3D-Tisch-Reels. Alle Werte in Sekunden ab Zeilenbeginn; Bild (Browser),
 * Kamera-Plan und Ton-Cues nutzen dieselben Konstanten.
 */

/** Landung der ausgespielten Karten (wie im 2D-Tisch-Reel, damit Ton und Bild passen) */
export const PLAY_AT = (k: number) => 0.45 + k * 0.24;
/** Flugzeit einer ausgeteilten Karte bis zur Landung */
export const DEAL_FLIGHT = 0.55;

/** Zeile mit grosser Karte: Karte hebt ab, Kamera faehrt auf die Karte, dann auf den Text, Marker */
export const POP3 = { LIFT_AT: 0.08, LIFT_DUR: 0.8, FULL_AT: 0.12, TEXT_AT: 1.2, TEXT_DUR: 0.85, HL_AT: 1.85, HL_DUR: 0.6, RETURN: 0.6, SPLIT_AT: 3.4 };
/** "How to stop it": Karte hebt ab, Fadenkreuz rastet ein, Antwort-Zeilen */
export const STOP3 = { LOCK: 0.95, ROW: 1.15, ROW_GAP: 0.4 };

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
