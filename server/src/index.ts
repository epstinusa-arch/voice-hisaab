// Voice Hisaab — standalone server.
//
// One Bun process does everything:
//   POST /actions   JSON RPC: { action, args } -> the action's JSON response
//   GET  /*         the built client (client/dist), SPA fallback to index.html
//
// Run `bun run build` once (builds the client), then `bun run start`.

import path from "node:path";
import { ActionError, handlers } from "./actions";
import { dbPath } from "./db";

const PORT = Number(process.env.PORT ?? 8080);
const distDir = path.resolve(import.meta.dir, "../../client/dist");

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/actions") {
      if (req.method !== "POST") {
        return Response.json({ error: "POST only" }, { status: 405 });
      }
      let body: { action?: unknown; args?: unknown };
      try {
        body = (await req.json()) as typeof body;
      } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 });
      }
      const action = body?.action;
      if (typeof action !== "string" || !(action in handlers)) {
        return Response.json(
          { error: `Unknown action: ${String(action)}` },
          { status: 404 },
        );
      }
      try {
        const handler = handlers[action as keyof typeof handlers];
        const result = await handler((body.args ?? {}) as never);
        return Response.json(result);
      } catch (err) {
        if (err instanceof ActionError) {
          return Response.json({ error: err.message }, { status: err.status });
        }
        console.error(`Action ${action} failed:`, err);
        return Response.json(
          { error: err instanceof Error ? err.message : "Internal error" },
          { status: 500 },
        );
      }
    }

    // Static client files with SPA fallback.
    const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const filePath = path.join(distDir, rel);
    if (filePath.startsWith(distDir + path.sep)) {
      const file = Bun.file(filePath);
      if (await file.exists()) return new Response(file);
    }
    const index = Bun.file(path.join(distDir, "index.html"));
    if (await index.exists()) {
      return new Response(index, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response("Client not built yet — run `bun run build` first.", {
      status: 503,
    });
  },
});

console.log(`Voice Hisaab listening on http://localhost:${server.port}`);
console.log(`Ledger database: ${dbPath}`);
console.log(
  process.env.GEMINI_API_KEY
    ? "Speech parsing: Gemini API (rule-based fallback on failure)"
    : "Speech parsing: built-in rule-based parser (set GEMINI_API_KEY for Gemini)",
);
