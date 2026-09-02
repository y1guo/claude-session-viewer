/** Re-apply grouping to every indexed session and show the resulting distribution. */
import { loadConfig } from "../src/server/config.js";
import { openDb } from "../src/server/db.js";
import { applyGroups } from "../src/server/indexer.js";
import { dbPath } from "../src/server/paths.js";

const db = openDb(dbPath());
applyGroups(db, loadConfig());
const rows = db
  .prepare("SELECT project_group AS g, COUNT(*) AS n FROM session GROUP BY g ORDER BY n DESC LIMIT 15")
  .all();
const total = db.prepare("SELECT COUNT(DISTINCT project_group) AS n FROM session").get();
console.log(rows);
console.log("distinct groups:", total);
db.close();
