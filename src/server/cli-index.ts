/** One-shot indexing run, for benchmarking and for verifying a fresh install. */
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { indexOnce } from "./indexer.js";
import { dbPath } from "./paths.js";

const db = openDb(dbPath());
const result = indexOnce(db, loadConfig());
const counts = db.prepare(`
  SELECT (SELECT COUNT(*) FROM session) AS sessions,
         (SELECT COUNT(*) FROM agent) AS agents,
         (SELECT COUNT(*) FROM request) AS requests
`).get();
console.log({ ...result, ...(counts as object), db: dbPath() });
db.close();
