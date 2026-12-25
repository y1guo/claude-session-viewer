import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { Hono, type Context } from "hono";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { startDeep } from "./deep/client.js";
import { createDeepRoutes } from "./deep/routes.js";
import { syncDesktopTitles } from "./desktop.js";
import { enrichTitles } from "./enrich.js";
import { indexOnce, indexSessions } from "./indexer.js";
import { readLiveSessions } from "./live.js";
import { syncClaudeNames } from "./names.js";
import { dbPath } from "./paths.js";
import { createRoutes } from "./routes.js";

/** Live sessions append constantly; everything else changes rarely. */
const LIVE_POLL_MS = 2_000;
const FULL_SWEEP_MS = 30_000;
const ENRICH_MS = 120_000;

const cfg = loadConfig();
const db = openDb(dbPath());

const first = indexOnce(db, cfg);
syncDesktopTitles(db);
console.log(`indexed ${first.scanned} transcripts (${first.parsed} parsed, ${first.removed} pruned) in ${first.ms}ms`);

/** Names only change what is shown, so a failure waits for the next sweep. */
function nameOpenSessions(): void {
  syncClaudeNames(db)
    .then((updated) => {
      if (updated > 0) broadcast("reindexed", { scope: "names", updated });
    })
    .catch((err: unknown) => console.error("session names failed:", err));
}

// Title enrichment is opt-in and best-effort; failures are never fatal.
// A pass can outrun its interval (200 candidates x 5s timeout / 4 workers), so passes
// must not overlap — two would run the same commands against the same ids.
let enriching = false;
function runEnrichment(): void {
  const config = loadConfig();
  if (enriching || !config.enrichers.some((e) => e.enabled)) return;
  enriching = true;
  enrichTitles(db, config)
    .then((n) => {
      if (n > 0) {
        console.log(`enriched ${n} session titles`);
        broadcast("reindexed", { scope: "enrich", updated: n });
      }
    })
    .catch((err: unknown) => console.error("enrichment failed:", err))
    .finally(() => {
      enriching = false;
    });
}

// --- live updates -----------------------------------------------------------------
interface Client {
  send: (event: string, data: unknown) => void;
}
const clients = new Set<Client>();

function broadcast(event: string, data: unknown): void {
  for (const c of clients) c.send(event, data);
}

nameOpenSessions();
runEnrichment();
setInterval(runEnrichment, ENRICH_MS).unref();

// A session that opens, closes or goes idle need not write to its transcript.
let liveSignature = "";
setInterval(() => {
  try {
    const live = readLiveSessions();
    const signature = [...live.values()].map((s) => `${s.sessionId}:${s.status}`).sort().join();
    const changed = signature !== liveSignature;
    liveSignature = signature;
    const r = indexSessions(db, [...live.keys()], loadConfig());
    if (changed || r.parsed > 0) broadcast("reindexed", { scope: "live", parsed: r.parsed, ms: r.ms });
  } catch (err) {
    console.error("live index failed:", err);
  }
}, LIVE_POLL_MS).unref();

setInterval(() => {
  try {
    const r = indexOnce(db, loadConfig());
    const retitled = syncDesktopTitles(db);
    nameOpenSessions();
    if (r.parsed > 0 || r.removed > 0 || retitled > 0) {
      broadcast("reindexed", { scope: "full", parsed: r.parsed, removed: r.removed, ms: r.ms });
    }
  } catch (err) {
    console.error("full sweep failed:", err);
  }
}, FULL_SWEEP_MS).unref();

// --- http -------------------------------------------------------------------------
const app = new Hono();

/**
 * Binding to 127.0.0.1 keeps other machines out, but not a web page you visit: with a
 * hostname that re-resolves to 127.0.0.1 (DNS rebinding) the browser treats this origin
 * as same-origin and hands the page your transcripts. Only loopback Host headers pass.
 */
const ALLOWED_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
app.use("*", async (c, next) => {
  const host = c.req.header("host") ?? "";
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : (host.split(":")[0] ?? "");
  if (!ALLOWED_HOSTS.has(name)) return c.text("forbidden host", 403);
  await next();
});

app.route("/", createRoutes(db));
const deep = startDeep();
app.route("/", createDeepRoutes(db, deep));

app.get("/api/events", (c) => {
  return new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        let closed = false;
        let keepAlive: NodeJS.Timeout | undefined;
        const cleanup = (): void => {
          if (closed) return;
          closed = true;
          if (keepAlive) clearInterval(keepAlive);
          clients.delete(client);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        };
        const client: Client = {
          send: (event, data) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            } catch {
              cleanup();
            }
          },
        };
        clients.add(client);
        client.send("hello", { ok: true });
        keepAlive = setInterval(() => client.send("ping", Date.now()), 30_000);
        c.req.raw.signal.addEventListener("abort", cleanup);
      },
    }),
    { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } },
  );
});

/**
 * Serve one built interface under `base`. index.html is read again when the file changes: a
 * rebuild emits new hashed asset names, and the previous copy would point the browser at
 * files that no longer exist.
 */
function serveApp(base: "" | "/next", dir: string): void {
  const root = join(import.meta.dirname, "..", "..", "dist", dir);
  if (!existsSync(join(root, "index.html"))) {
    const missing = "UI not built. Run `npm run build`, or use `npm run dev` for the Vite dev server.";
    app.get(base || "/", (c) => c.text(missing));
    return;
  }
  const indexPath = join(root, "index.html");
  let indexHtml = readFileSync(indexPath, "utf8");
  let indexMtime = statSync(indexPath).mtimeMs;
  const currentIndex = (): string => {
    try {
      const mtime = statSync(indexPath).mtimeMs;
      if (mtime !== indexMtime) {
        indexHtml = readFileSync(indexPath, "utf8");
        indexMtime = mtime;
      }
    } catch {
      // keep the last good copy
    }
    return indexHtml;
  };
  // serveStatic resolves its root against process.cwd(), while `root` is module-relative;
  // deriving one from the other keeps assets loading when started from another directory.
  app.use(`${base}/assets/*`, serveStatic({ root: relative(process.cwd(), root) || ".", rewriteRequestPath: (path) => path.slice(base.length) }));
  // This must not answer requests for files. A browser asking for /favicon.ico or a stale
  // /assets/* hash should get a 404, not a page of HTML with a 200, which it would then try
  // to parse as an image or a script.
  const page = (c: Context): Response => {
    const path = new URL(c.req.url).pathname;
    if (/\.[a-z0-9]{2,5}$/i.test(path)) return c.json({ error: "not found" }, 404);
    return c.html(currentIndex());
  };
  if (base) app.get(base, page);
  app.get(`${base}/*`, page);
}

// An unknown /api path must not return a page: the client would parse HTML as JSON.
app.all("/api/*", (c) => c.json({ error: "not found" }, 404));
serveApp("/next", "next");
serveApp("", "web");

// Localhost only: there is no auth, and this serves your own prompt text.
serve({ fetch: app.fetch, port: cfg.port, hostname: "127.0.0.1" }, (info) => {
  console.log(`claude-session-viewer on http://127.0.0.1:${info.port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    deep.close();
    db.close();
    process.exit(0);
  });
}
