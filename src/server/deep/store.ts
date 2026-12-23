import Database from "better-sqlite3";
import { chmodSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "../paths.js";
import type { Target } from "../indexer.js";
import { TranscriptParser, type Batch } from "./parser.js";

export type DeepDb = Database.Database;

/** Bumping this drops and rebuilds the index, which takes seconds. */
const SCHEMA_VERSION = 3;

/**
 * Where everything in the transcripts is, and how large. It points into the files and holds
 * no message text beyond one-line labels, so a raw line always comes from the file itself.
 * It is separate from index.db: rebuilding one never touches the other.
 */
const SCHEMA = `
CREATE TABLE file (
  id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL, agent_id TEXT,
  size INTEGER NOT NULL, mtime INTEGER NOT NULL, lines INTEGER NOT NULL
);
CREATE INDEX file_session ON file(session_id);
CREATE TABLE line (
  file_id INTEGER NOT NULL, n INTEGER NOT NULL, off INTEGER NOT NULL, len INTEGER NOT NULL, kind TEXT NOT NULL, ts INTEGER,
  PRIMARY KEY (file_id, n)
) WITHOUT ROWID;
CREATE TABLE msg (
  file_id INTEGER NOT NULL, idx INTEGER NOT NULL, role TEXT NOT NULL, sizes TEXT NOT NULL, lines TEXT NOT NULL, form TEXT NOT NULL,
  PRIMARY KEY (file_id, idx)
) WITHOUT ROWID;
CREATE TABLE req (
  file_id INTEGER NOT NULL, idx INTEGER NOT NULL, line INTEGER NOT NULL, base INTEGER, keep INTEGER NOT NULL, tail TEXT NOT NULL,
  shape TEXT NOT NULL,
  PRIMARY KEY (file_id, idx)
) WITHOUT ROWID;
CREATE TABLE shape (
  file_id INTEGER NOT NULL, hash TEXT NOT NULL, line INTEGER NOT NULL, sys INTEGER NOT NULL, tools INTEGER NOT NULL, detail TEXT NOT NULL,
  PRIMARY KEY (file_id, hash)
) WITHOUT ROWID;
CREATE TABLE call (
  file_id INTEGER NOT NULL, seq INTEGER NOT NULL, message_id TEXT NOT NULL, line INTEGER NOT NULL, last_line INTEGER NOT NULL, req INTEGER,
  start INTEGER, ts INTEGER NOT NULL, end INTEGER NOT NULL, model TEXT, effort TEXT,
  input INTEGER NOT NULL, read INTEGER NOT NULL, w5 INTEGER NOT NULL, w1h INTEGER NOT NULL, output INTEGER NOT NULL, thinking INTEGER NOT NULL,
  speed TEXT, geo TEXT, web INTEGER NOT NULL, sizes TEXT NOT NULL, cause TEXT, gap INTEGER NOT NULL, say TEXT,
  PRIMARY KEY (file_id, seq)
) WITHOUT ROWID;
CREATE INDEX call_ts ON call(ts);
CREATE TABLE tool (
  file_id INTEGER NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, label TEXT NOT NULL, seq INTEGER NOT NULL, line INTEGER NOT NULL, result_line INTEGER,
  start INTEGER NOT NULL, end INTEGER, error INTEGER NOT NULL, tokens INTEGER,
  PRIMARY KEY (file_id, id)
) WITHOUT ROWID;
CREATE INDEX tool_start ON tool(start);
CREATE TABLE event (
  file_id INTEGER NOT NULL, line INTEGER NOT NULL, kind TEXT NOT NULL, ts INTEGER NOT NULL, seq INTEGER NOT NULL, label TEXT NOT NULL,
  PRIMARY KEY (file_id, line, kind)
) WITHOUT ROWID;
CREATE TABLE load (
  file_id INTEGER NOT NULL, line INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, chars INTEGER NOT NULL
);
CREATE INDEX load_file ON load(file_id);
`;
const TABLES = ["file", "line", "msg", "req", "shape", "call", "tool", "event", "load"];
const PER_FILE = TABLES.filter((t) => t !== "file");

export const deepDbPath = (): string => join(stateDir(), "deep.db");

export function openDeepDb(path: string): DeepDb {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) chmodSync(file, 0o600);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  // Two services can share the folder, so only one of them may rebuild it.
  db.transaction(() => {
    if (db.pragma("user_version", { simple: true }) === SCHEMA_VERSION) return;
    for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t}`);
    db.exec(SCHEMA);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }).immediate();
  return db;
}

interface FileState { id: number; size: number; mtime: number }

/** How long a transcript's parser stays in memory after its last change. */
const WARM_MS = 20 * 60_000;
const WARM_MAX = 64;
/** How long to wait after the disk or the database failed. Each try can mean reading a whole file. */
const RETRY_MS = 5 * 60_000;

/** Writes transcripts into the index. One writer owns the database at a time. */
export class DeepIndexer {
  private warm = new Map<string, { parser: TranscriptParser; size: number; mtime: number }>();
  /** Files that could not be indexed, as they were then. They are tried again once they change, or at `retryAt`. */
  private failed = new Map<string, { state: string; retryAt: number }>();
  private insert: Record<string, Database.Statement>;

  constructor(private db: DeepDb) {
    const into = (table: string, n: number): Database.Statement => db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (${Array(n).fill("?").join(",")})`);
    this.insert = {
      line: into("line", 6), msg: into("msg", 6), req: into("req", 7), shape: into("shape", 6), call: into("call", 24),
      tool: into("tool", 11), event: into("event", 6), load: into("load", 5),
    };
  }

  /** Bring one transcript up to date. Returns whether anything changed. */
  sync(t: Target): boolean {
    let size: number, mtime: number;
    try {
      const st = statSync(t.path);
      size = st.size;
      mtime = Math.floor(st.mtimeMs);
    } catch {
      return this.forget(t.path);
    }
    const known = this.db.prepare("SELECT id, size, mtime FROM file WHERE path = ?").get(t.path) as FileState | undefined;
    if (known && known.size === size && known.mtime === mtime) return false;

    const state = `${size}:${mtime}`;
    const failure = this.failed.get(t.path);
    if (failure?.state === state && Date.now() < failure.retryAt) return false;

    const held = this.warm.get(t.path);
    const grew = Boolean(held && known && held.size === known.size && size >= known.size && held.parser.continues());
    const parser = grew ? held!.parser : new TranscriptParser(t.path);
    try {
      this.db.transaction(() => {
        const batch = parser.read(size);
        const sessionId = parser.sessionId ?? t.sessionId;
        let id = known?.id;
        if (id === undefined) {
          id = Number(this.db.prepare("INSERT INTO file (path, session_id, agent_id, size, mtime, lines) VALUES (?,?,?,?,?,?)").run(t.path, sessionId, t.agentId, size, mtime, parser.lineCount).lastInsertRowid);
        } else {
          if (!grew) this.clear(id);
          this.db.prepare("UPDATE file SET session_id = ?, size = ?, mtime = ?, lines = ? WHERE id = ?").run(sessionId, size, mtime, parser.lineCount, id);
        }
        this.write(id, batch);
      }).immediate();
    } catch (err) {
      // The parser has moved on but the rows were rolled back, so start over next time.
      this.warm.delete(t.path);
      const code = err instanceof Error && "code" in err ? String(err.code) : "";
      // Busy only means that another service is writing. Other codes, except for a constraint,
      // come from the disk or the database, which can recover while the file stays the same.
      const lasting = !code || code.startsWith("SQLITE_CONSTRAINT");
      if (!code.startsWith("SQLITE_BUSY")) this.failed.set(t.path, { state, retryAt: lasting ? Infinity : Date.now() + RETRY_MS });
      throw err;
    }
    this.failed.delete(t.path);
    this.keepWarm(t.path, parser, size, mtime);
    return true;
  }

  private keepWarm(path: string, parser: TranscriptParser, size: number, mtime: number): void {
    const now = Date.now();
    this.warm.delete(path);
    if (now - mtime < WARM_MS) this.warm.set(path, { parser, size, mtime });
    for (const [p, w] of this.warm) if (now - w.mtime > WARM_MS) this.warm.delete(p);
    if (this.warm.size > WARM_MAX) this.warm.delete([...this.warm].reduce((a, b) => (b[1].mtime < a[1].mtime ? b : a))[0]);
  }

  private clear(id: number): void {
    for (const t of PER_FILE) this.db.prepare(`DELETE FROM ${t} WHERE file_id = ?`).run(id);
  }

  private forget(path: string): boolean {
    this.warm.delete(path);
    this.failed.delete(path);
    const known = this.db.prepare("SELECT id FROM file WHERE path = ?").get(path) as { id: number } | undefined;
    if (!known) return false;
    this.db.transaction(() => {
      this.clear(known.id);
      this.db.prepare("DELETE FROM file WHERE id = ?").run(known.id);
    })();
    return true;
  }

  /** Drop transcripts that are no longer on disk. */
  prune(present: Set<string>): number {
    const gone = (this.db.prepare("SELECT path FROM file").all() as { path: string }[]).filter((f) => !present.has(f.path));
    for (const f of gone) this.forget(f.path);
    return gone.length;
  }

  private write(id: number, b: Batch): void {
    const w = this.insert;
    const json = JSON.stringify;
    for (const l of b.lines) w["line"]!.run(id, l.n, l.off, l.len, l.kind, l.ts);
    for (const m of b.msgs) w["msg"]!.run(id, m.idx, m.role, json(m.sizes), json(m.lines), m.form);
    for (const q of b.reqs) w["req"]!.run(id, q.idx, q.line, q.base, q.keep, json(q.tail), q.shape);
    for (const s of b.shapes) w["shape"]!.run(id, s.hash, s.line, s.sys, s.tools, json(s.detail));
    for (const c of b.calls) {
      w["call"]!.run(
        id, c.seq, c.messageId, c.line, c.lastLine, c.req, c.start, c.ts, c.end, c.model, c.effort,
        c.input, c.read, c.w5, c.w1h, c.output, c.thinking, c.speed, c.geo, c.web, json(c.sizes.map(Math.round)), c.cause, c.gap, c.say,
      );
    }
    for (const t of b.tools) {
      w["tool"]!.run(id, t.id, t.name, t.label, t.seq, t.line, t.resultLine, t.start, t.end, t.error ? 1 : 0, t.tokens);
    }
    for (const e of b.events) w["event"]!.run(id, e.line, e.kind, e.ts, e.seq, e.label);
    for (const l of b.loads) w["load"]!.run(id, l.line, l.kind, l.name, l.chars);
  }
}

interface LineAt { n: number; off: number; kind: string; ts: number | null }

/** Finds the line that holds a byte of a file. */
export function lineFinder(db: DeepDb): (file: number, off: number) => LineAt | undefined {
  // Blank lines have no row, so look for the nearest one at or before a number.
  const upTo = db.prepare("SELECT n, off, kind, ts FROM line WHERE file_id = ? AND n <= ? ORDER BY n DESC LIMIT 1");
  const last = db.prepare("SELECT MAX(n) FROM line WHERE file_id = ?").pluck();
  return (file, off) => {
    let found: LineAt | undefined;
    let lo = 0;
    let hi = (last.get(file) as number | null) ?? -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const row = upTo.get(file, mid) as LineAt | undefined;
      if (row && row.off > off) hi = row.n - 1;
      else {
        found = row ?? found;
        lo = mid + 1;
      }
    }
    return found;
  };
}
