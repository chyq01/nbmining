import { nextRunFromCountdown, parseCountdownToMs } from "../shared/mining.js";
import { MiningSnapshot } from "../shared/types.js";

export type MiningDecision =
  | { kind: "waitingCountdown"; countdownText: string; nextRunAt: string }
  | { kind: "clickStart" }
  | { kind: "waitingStart" }
  | { kind: "unrecognized" };

export function decideMiningSnapshot(snapshot: MiningSnapshot, now = new Date()): MiningDecision {
  const countdownMs = parseCountdownToMs(snapshot.countdownText);

  // A positive current countdown is authoritative. Text such as
  // "Mining Reward Completed" can also appear in the history list.
  if (countdownMs !== null && countdownMs > 0 && snapshot.countdownText) {
    return {
      kind: "waitingCountdown",
      countdownText: snapshot.countdownText,
      nextRunAt: nextRunFromCountdown(snapshot.countdownText, now) as string
    };
  }

  if (snapshot.hasStartButton) return { kind: "clickStart" };
  if (snapshot.hasMiningButton || countdownMs === 0) return { kind: "waitingStart" };
  return { kind: "unrecognized" };
}
