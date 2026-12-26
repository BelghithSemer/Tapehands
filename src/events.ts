import fs from "node:fs";
import path from "node:path";

/** Append one line to events.jsonl. The studio replays this file. */
export function logEvent(dir: string, worker: string, action: string, target: string, detail?: Record<string, unknown>): void {
  const line = JSON.stringify({ time: new Date().toISOString(), worker, action, target, ...(detail ? { detail } : {}) });
  fs.appendFileSync(path.join(dir, "events.jsonl"), line + "\n");
}
