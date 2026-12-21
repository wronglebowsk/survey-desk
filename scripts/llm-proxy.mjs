#!/usr/bin/env node
/**
 * A tiny bearer-token gate in front of a local OpenAI-compatible server.
 *
 * Why: Survey Desk's Convex deployment runs in the cloud and cannot reach a
 * LAN-only model. Put this in front of your local endpoint, expose it with a
 * tunnel (e.g. `cloudflared tunnel --url http://127.0.0.1:8901`), and set the
 * deployment's LLM_BASE_URL to the tunnel URL with LLM_API_KEY = your token.
 *
 *   TARGET_URL=http://192.168.1.12:8080 PROXY_TOKEN=secret PORT=8901 \
 *     node scripts/llm-proxy.mjs
 *
 * Requests without `Authorization: Bearer <PROXY_TOKEN>` get 401.
 */
import http from "node:http";

const TARGET = process.env.TARGET_URL ?? "http://192.168.1.12:8080";
const TOKEN = process.env.PROXY_TOKEN ?? "";
const PORT = Number(process.env.PORT ?? 8901);
const HOST = process.env.HOST ?? "127.0.0.1";

if (!TOKEN) {
  console.error("PROXY_TOKEN is required");
  process.exit(2);
}

const upstream = new URL(TARGET);

const server = http.createServer((req, res) => {
  const auth = req.headers.authorization ?? "";
  if (auth !== `Bearer ${TOKEN}`) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  const url = new URL(req.url ?? "/", upstream);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers.authorization;
  delete headers["content-length"];
  const proxyReq = http.request(
    {
      hostname: upstream.hostname,
      port: upstream.port || 80,
      path: upstream.pathname.replace(/\/$/, "") + url.pathname + url.search,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on("error", (err) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "upstream error", detail: String(err) }));
  });
  req.pipe(proxyReq);
});

server.listen(PORT, HOST, () => {
  console.log(`llm-proxy listening on http://${HOST}:${PORT} -> ${TARGET}`);
});
