/**
 * Ad-hoc check of the live index against the fixtures recorded during scoping.
 * Machine-specific by nature; the portable assertions live in tests/*.test.ts.
 */
import Database from "better-sqlite3";
import { dbPath } from "../src/server/paths.js";

const db = new Database(dbPath(), { readonly: true });

const session = (id: string) =>
  db
    .prepare(
      `SELECT session_id, user_turns, api_calls, peak_context, final_context, agent_count,
              rollup_calls, rollup_peak, active_seconds, project_group, entrypoint, cwd
       FROM session WHERE session_id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;

const expectations = [
  { id: "62acdc2a-e638-43ae-858e-cdc2692eecfd", label: "interactive", api_calls: 21, peak_context: 65053, agent_count: 3 },
  { id: "25cc5c99-18c2-4a94-a962-2b4c88a0636b", label: "sdk/multica", api_calls: 125, peak_context: 176658, user_turns: 3 },
];

let failures = 0;
let checked = 0;
for (const exp of expectations) {
  const row = session(exp.id);
  if (!row) {
    // These sessions exist only on the machine where the fixtures were measured.
    console.log(`skipping ${exp.label}: ${exp.id} is not in this index`);
    continue;
  }
  checked++;
  console.log(`\n--- ${exp.label} ---`);
  console.log(row);
  for (const [key, want] of Object.entries(exp)) {
    if (key === "id" || key === "label") continue;
    const got = row[key];
    if (got !== want) {
      console.log(`  MISMATCH ${key}: want ${want}, got ${String(got)}`);
      failures++;
    }
  }
}

const totals = db
  .prepare(
    `SELECT (SELECT COUNT(*) FROM session) AS sessions,
            (SELECT COUNT(*) FROM agent) AS agents,
            (SELECT COUNT(*) FROM request) AS requests,
            (SELECT COUNT(*) FROM session WHERE user_turns = 0) AS zero_turn_sessions,
            (SELECT COUNT(DISTINCT project_group) FROM session) AS groups`,
  )
  .get();
console.log("\n--- totals ---");
console.log(totals);
if (checked === 0) {
  console.log("\nNo known fixtures in this index — nothing to verify. (Portable assertions live in tests/.)");
} else {
  console.log(failures === 0 ? `\n${checked} FIXTURE(S) PASS` : `\n${failures} MISMATCH(ES)`);
}
db.close();
process.exit(failures === 0 ? 0 : 1);
