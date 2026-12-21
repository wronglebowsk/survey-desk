#!/usr/bin/env node
/**
 * Hardened bearer-token gate in front of a local OpenAI-compatible server.
 *
 * Why: Survey Desk's Convex deployment runs in the cloud and cannot reach a
 * LAN-only model. Put this in front of your local endpoint, expose it with a
 * tunnel (e.g. `cloudflared tunnel run`), and set the deployment's
 * LLM_BASE_URL to the tunnel URL with LLM_API_KEY = your token.
 *
 *   TARGET_URL=http://127.0.0.1:8080 PROXY_TOKEN=secret \
 *     ALLOWED_MODEL=my-model PORT=8901 node scripts/llm-proxy.mjs
 *
 * Security controls:
 *   - Constant-time bearer check (SHA-256 + crypto.timingSafeEqual); 401 otherwise.
 *   - Strict method + path allowlist: POST /v1/chat/completions only (404 on admin/UI routes).
 *   - Request body size cap (MAX_BODY_BYTES, default 512 KiB; 413 on overflow).
 *   - Optional model pin (ALLOWED_MODEL): rejects requests for any other model with 403 so
 *     callers cannot trigger model swaps on a multi-model router.
 *   - Optional max_tokens cap (MAX_TOKENS_CAP, default 4096) and upstream timeout.
 */
import crypto from "node:crypto";
import http from "node:http";

const TARGET = process.env.TARGET_URL ?? "http://127.0.0.1:8080";
const TOKEN = process.env.PROXY_TOKEN ?? "";
const ALLOWED_MODEL = (process.env.ALLOWED_MODEL ?? "").trim();
const DEFAULT_REASONING_EFFORT = (process.env.DEFAULT_REASONING_EFFORT ?? "").trim();
const MAX_BODY_BYTES = Number(process.env.MAX_BODY_BYTES ?? 512 * 1024);
const MAX_TOKENS_CAP = Number(process.env.MAX_TOKENS_CAP ?? 4096);
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS ?? 120_000);
const PORT = Number(process.env.PORT ?? 8901);
const HOST = process.env.HOST ?? "127.0.0.1";

if (!TOKEN) {
  console.error("PROXY_TOKEN is required");
  process.exit(2);
}

const EXPECTED_AUTH_DIGEST = crypto
  .createHash("sha256")
  .update(`Bearer ${TOKEN}`, "utf8")
  .digest();

const upstream = new URL(TARGET);
const UPSTREAM_BASE_PATH = upstream.pathname.replace(/\/+$/, "");

function authorized(header) {
  if (typeof header !== "string" || !header) return false;
  const digest = crypto.createHash("sha256").update(header, "utf8").digest();
  return crypto.timingSafeEqual(digest, EXPECTED_AUTH_DIGEST);
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(obj));
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > limitBytes) {
        settled = true;
        reject(Object.assign(new Error("request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  if (!authorized(req.headers.authorization)) {
    return sendJson(res, 401, { error: "unauthorized" });
  }

  let pathname;
  try {
    pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    return sendJson(res, 400, { error: "bad request url" });
  }

  if (req.method !== "POST" || pathname !== "/v1/chat/completions") {
    return sendJson(res, 404, { error: "not found" });
  }

  let rawBody;
  try {
    rawBody = await readBody(req, MAX_BODY_BYTES);
  } catch (err) {
    if (err?.status === 413) {
      return sendJson(res, 413, { error: "payload too large" });
    }
    return sendJson(res, 400, { error: "failed to read request body" });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return sendJson(res, 400, { error: "invalid json body" });
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return sendJson(res, 400, { error: "expected json object" });
  }

  if (ALLOWED_MODEL && payload.model !== ALLOWED_MODEL) {
    return sendJson(res, 403, { error: "model not allowed" });
  }

  if (Number.isFinite(MAX_TOKENS_CAP) && MAX_TOKENS_CAP > 0) {
    if (typeof payload.max_tokens === "number" && payload.max_tokens > MAX_TOKENS_CAP) {
      payload.max_tokens = MAX_TOKENS_CAP;
    }
    if (
      typeof payload.max_completion_tokens === "number" &&
      payload.max_completion_tokens > MAX_TOKENS_CAP
    ) {
      payload.max_completion_tokens = MAX_TOKENS_CAP;
    }
  }

  if (DEFAULT_REASONING_EFFORT && payload.reasoning_effort === undefined) {
    payload.reasoning_effort = DEFAULT_REASONING_EFFORT;
  }

  const bodyBuf = Buffer.from(JSON.stringify(payload), "utf8");
  const proxyReq = http.request(
    {
      hostname: upstream.hostname,
      port: upstream.port || 80,
      path: `${UPSTREAM_BASE_PATH}/v1/chat/completions`,
      method: "POST",
      timeout: UPSTREAM_TIMEOUT_MS,
      headers: {
        "content-type": "application/json",
        "content-length": String(bodyBuf.length),
        accept: req.headers.accept ?? "application/json",
      },
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on("timeout", () => {
    proxyReq.destroy(new Error("upstream timeout"));
  });
  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: "upstream error", detail: String(err.message ?? err) });
    } else {
      res.end();
    }
  });
  proxyReq.end(bodyBuf);
});

server.listen(PORT, HOST, () => {
  console.log(
    `llm-proxy listening on http://${HOST}:${PORT} -> ${TARGET} (path=POST /v1/chat/completions${ALLOWED_MODEL ? `, model=${ALLOWED_MODEL}` : ""})`,
  );
});
