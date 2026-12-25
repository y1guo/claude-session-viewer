import type { Config } from "../config.js";
import type { DB } from "../db.js";
import type { MetricsResponse } from "../../shared/deep.js";
import { contextOf, copies, redoOf, splitCost, type CallUse } from "./calls.js";
import type { DeepDb } from "./store.js";

/** The figures of the sessions list that need every call. A copied call counts once, as in `spendOf`. */
export function metricsOf(db: DeepDb, index: DB, cfg: Config): MetricsResponse {
  const out: MetricsResponse = {};
  const copied = copies(db, index);
  let file = 0;
  let before = 0;
  for (const r of db.prepare("SELECT file_id, seq, message_id, model, input, read, w5, w1h, output, speed, geo, web, cause, session_id, agent_id FROM call JOIN file ON file.id = call.file_id ORDER BY file_id, seq").iterate() as Iterable<CallUse & { session_id: string; agent_id: string | null }>) {
    if (r.file_id !== file) before = 0;
    file = r.file_id;
    const context = contextOf(r);
    const redo = redoOf(r, before);
    before = context;
    if (copied(r)) continue;
    const m = (out[r.session_id] ??= { compactions: 0, sent: 0, read: 0, again: 0, lost: cfg.showCost === false ? null : 0 });
    m.sent += context;
    m.read += r.read;
    m.again += redo;
    if (redo && m.lost !== null) {
      const parts = splitCost(r, redo, cfg);
      m.lost = parts && m.lost + parts[3];
    }
    if (r.agent_id === null && r.cause === "compact") m.compactions++;
  }
  return out;
}
