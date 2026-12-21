import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS },
  });
}

const http = httpRouter();

http.route({
  path: "/survey",
  method: "OPTIONS",
  handler: httpAction(async () => new Response(null, { status: 204, headers: CORS })),
});

/**
 * The one-liner endpoint: `curl ... | python3 - --stdout | curl -X POST .../survey`.
 * Accepts the collector's JSON, stores the survey, returns its verdict id.
 */
http.route({
  path: "/survey",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const text = await req.text();
    if (text.length > 250_000) return json({ error: "payload too large (250 KB max)" }, 413);
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return json({ error: "body is not JSON" }, 400);
    }
    try {
      const sessionToken = new URL(req.url).searchParams.get("session") ?? undefined;
      const id = await ctx.runMutation(internal.surveys.ingest, {
        raw,
        source: "collector",
        sessionToken,
      });
      const app = process.env.APP_URL ?? "";
      return json({ id, url: app ? `${app}/s/${id}` : null }, 201);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return json({ error: message }, 400);
    }
  }),
});

http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => json({ ok: true, service: "survey-desk" })),
});

export default http;
