"use node";

import process from "node:process";
import * as Sentry from "@sentry/node";
import { Firecrawl } from "firecrawl";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import type { ObservabilityExporter } from "@mastra/core/observability";
import { Observability } from "@mastra/observability";
import { ConvexError, v } from "convex/values";
import { z } from "zod";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { CATEGORIES } from "./catalog";
import { validateModelBaseUrl } from "./lib/assess";

const SENTRY_ENV = process.env.SENTRY_ENVIRONMENT ?? "production";

if (process.env.SENTRY_DSN && !Sentry.isInitialized()) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    tracesSampleRate: SENTRY_ENV === "development" ? 1.0 : 0.25,
    environment: SENTRY_ENV,
    release: process.env.SENTRY_RELEASE || undefined,
    integrations: [Sentry.consoleLoggingIntegration({ levels: ["warn", "error"] })],
  });
}

const modelArg = v.object({ baseUrl: v.string(), model: v.string(), apiKey: v.string() });

export type DraftCatalogEntry = {
  slug: string;
  name: string;
  category: string;
  url: string;
  summary: string;
  ramMinGb: number;
  diskGb: number;
  cores: number;
  gpu: "required" | "optional" | "none";
  depends: string[];
  requires: string[];
  replaces: string[];
  roleExample: string;
  sourceUrl: string;
  sourceNote: string;
};

const DraftSchema = z.object({
  slug: z.string(),
  name: z.string(),
  category: z.string(),
  url: z.string().optional(),
  summary: z.string(),
  ramMinGb: z.number(),
  diskGb: z.number(),
  cores: z.number(),
  gpu: z.enum(["required", "optional", "none"]),
  depends: z.array(z.string()).default([]),
  requires: z.array(z.string()).default([]),
  replaces: z.array(z.string()).default([]),
  roleExample: z.string(),
  sourceNote: z.string(),
});

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
  ]);
}

function cleanJson(raw: string): string {
  const stripped = (raw ?? "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^[\s\S]*?<\/think>/i, "")
    .trim();
  const fenced = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : stripped;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  return start >= 0 && end > start ? candidate.slice(start, end + 1) : candidate;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "custom-app";
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

const GENERIC_TITLES = new Set([
  "setup",
  "install",
  "installation",
  "getting started",
  "quick start",
  "quickstart",
  "docs",
  "documentation",
  "overview",
  "introduction",
  "home",
  "readme",
  "self-hosting",
  "self hosting",
]);

function pickName(sourceUrl: string, title: string): string {
  const parsed = new URL(sourceUrl);
  const parts = String(title ?? "")
    .split(/[|–—·]|\s+-\s+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const nonGeneric = parts.find((p) => !GENERIC_TITLES.has(p.toLowerCase()));
  if (nonGeneric && nonGeneric.length >= 2) return nonGeneric.slice(0, 60);
  if (parsed.hostname === "github.com") {
    const segs = parsed.pathname.split("/").filter(Boolean);
    if (segs.length >= 2) return segs[1].slice(0, 60);
  }
  const host = parsed.hostname.replace(/^(?:www|docs|wiki|get)\./i, "").split(".")[0];
  return (host ? host.charAt(0).toUpperCase() + host.slice(1) : parsed.hostname).slice(0, 60);
}

/** Deterministic fallback if no model is configured or the model fails to emit valid JSON. */
function heuristicDraft(sourceUrl: string, title: string, markdown: string): DraftCatalogEntry {
  const parsed = new URL(sourceUrl);
  const name = pickName(sourceUrl, title);
  const lower = markdown.toLowerCase();

  let ramMinGb = 1;
  const ramMatch = markdown.match(/(\d+(?:\.\d+)?)\s*(?:gb|gib)\s*(?:of\s+)?ram/i);
  if (ramMatch) ramMinGb = clamp(Number(ramMatch[1]), 0.25, 64);

  let diskGb = 10;
  const diskMatch = markdown.match(/(\d+(?:\.\d+)?)\s*(?:gb|gib)\s*(?:of\s+)?(?:disk|storage|free space)/i);
  if (diskMatch) diskGb = clamp(Number(diskMatch[1]), 1, 2000);

  let cores = 1;
  const cpuMatch = markdown.match(/(\d+)\s*(?:cpu\s*)?(?:v?cores?|vcpus?)/i);
  if (cpuMatch) cores = Math.trunc(clamp(Number(cpuMatch[1]), 1, 16));

  const requires: string[] = [];
  if (/\bpostgres(?:ql)?\b/.test(lower)) requires.push("postgres");
  if (/\bredis\b/.test(lower)) requires.push("redis");
  if (/\bmariadb\b/.test(lower)) requires.push("mariadb");
  else if (/\bmysql\b/.test(lower)) requires.push("mysql");

  const gpu: DraftCatalogEntry["gpu"] = /\bcuda\b|\bnvidia\b.*\bgpu\b/.test(lower) ? "optional" : "none";

  const firstPara =
    markdown
      .split(/\n{2,}/)
      .map((p) => p.replace(/[#*_`[\]()]/g, "").replace(/\s+/g, " ").trim())
      .find((p) => p.length >= 30 && p.length <= 240 && !/^http/i.test(p)) ??
    `Self-hosted service documented at ${parsed.hostname}.`;

  return {
    slug: slugify(name),
    name,
    category: "ops",
    url: sourceUrl,
    summary: firstPara.slice(0, 220),
    ramMinGb,
    diskGb,
    cores,
    gpu,
    depends: [],
    requires,
    replaces: ["a hosted cloud service"],
    roleExample: `${name} running on your own hardware, extracted from its documentation.`,
    sourceUrl,
    sourceNote:
      ramMatch || diskMatch
        ? "Parsed requirements from scraped docs via Firecrawl — review before saving."
        : "Hardware minimums were not explicitly stated on this page — conservative defaults; review before saving.",
  };
}

const EXTRACT_INSTRUCTIONS = [
  "You extract a structured Survey Desk catalog entry from a self-hosted application's scraped documentation markdown.",
  "Return ONLY one valid JSON object matching this exact schema (no markdown, no explanation):",
  '{"slug":"lowercase-hyphen","name":"App Name","category":"one of: ' + CATEGORIES.join(", ") + '","url":"https://...","summary":"One plain-English sentence (25-200 chars)","ramMinGb":1,"diskGb":10,"cores":1,"gpu":"none|optional|required","depends":[],"requires":["postgres"],"replaces":["Commercial product"],"roleExample":"One plain sentence about why a household runs it.","sourceNote":"Cite the exact requirements found in the docs, or state plainly if they were not stated and estimated conservatively."}',
  "Rules:",
  "- Never fabricate specs as if the docs stated them: if the page does not state RAM/disk/CPU minimums, pick conservative realistic minimums and say so honestly in sourceNote.",
  "- Keep slug short and lowercase alphanumeric with hyphens.",
  "- Only put 'caddy' in depends if it is clearly a web app; leave depends empty if unsure.",
  "- requires lists infrastructure the catalog does not ship: postgres, mariadb, mysql, redis, sqlite, mqtt, minio, java.",
].join("\n");

/**
 * Scrape any self-hosted app's docs or GitHub URL via Firecrawl, then draft a
 * Survey Desk catalog entry with Mastra for human confirmation before saving.
 */
export const draftFromUrl = action({
  args: {
    url: v.string(),
    model: v.optional(modelArg),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    draft: DraftCatalogEntry;
    pageTitle: string | null;
    sourceUrl: string;
    scrapedChars: number;
    extractedBy: string;
  }> => {
    let safeUrl: string;
    try {
      safeUrl = validateModelBaseUrl(args.url);
    } catch (err) {
      throw new ConvexError(err instanceof Error ? err.message : String(err));
    }

    try {
      const result = await Sentry.startSpan(
        {
          name: "firecrawl.draftFromUrl",
          op: "convex.action",
          attributes: { "firecrawl.url": safeUrl },
        },
        async () => {
          const fc = new Firecrawl(
            process.env.FIRECRAWL_API_KEY ? { apiKey: process.env.FIRECRAWL_API_KEY } : {},
          );
          const doc = await Sentry.startSpan(
            { name: "firecrawl.scrape", op: "http.client", attributes: { url: safeUrl } },
            () =>
              withTimeout(
                fc.scrape(safeUrl, { formats: ["markdown"], onlyMainContent: true }),
                45_000,
                "Firecrawl scrape",
              ),
          );

          const markdown = String(doc?.markdown ?? "").trim();
          const pageTitle = doc?.metadata?.title ? String(doc.metadata.title).trim() : null;
          if (markdown.length < 40) {
            throw new ConvexError(
              "Firecrawl could not extract readable text from that URL — try the project's docs or README page.",
            );
          }

          const fallback = heuristicDraft(safeUrl, pageTitle ?? "", markdown);
          let draft: DraftCatalogEntry = fallback;
          let extractedBy = "heuristic";

          // Pick visitor BYO model or rate-limited demo model for structured extraction via Mastra
          let modelSpec: { id: `${string}/${string}`; url: string; apiKey: string; api: "chat" } | null = null;
          let modelLabel = "";
          const byoUrl = String(args.model?.baseUrl ?? "").trim();
          const byoModel = String(args.model?.model ?? "").trim();
          if (byoUrl && byoModel) {
            modelSpec = {
              id: `custom/${byoModel}`,
              url: validateModelBaseUrl(byoUrl),
              apiKey: String(args.model?.apiKey ?? "").trim() || "no-key",
              api: "chat",
            };
            modelLabel = byoModel;
          } else if (process.env.LLM_BASE_URL && process.env.LLM_MODEL) {
            const quota: { allowed: boolean; reason: string | null } = await ctx.runMutation(
              internal.usage.checkAndRecordDemoCall,
              { kind: "firecrawl" },
            );
            if (quota.allowed) {
              modelSpec = {
                id: `custom/${process.env.LLM_MODEL.trim()}`,
                url: process.env.LLM_BASE_URL.trim().replace(/\/+$/, ""),
                apiKey: String(process.env.LLM_API_KEY ?? "").trim() || "no-key",
                api: "chat",
              };
              modelLabel = process.env.LLM_MODEL.trim();
            }
          }

          if (modelSpec) {
            try {
              const rawAgent = new Agent({
                id: "survey-desk-catalog-extractor",
                name: "Survey Desk catalog extractor",
                instructions: EXTRACT_INSTRUCTIONS,
                model: modelSpec,
              });
              const agent = process.env.SENTRY_DSN
                ? new Mastra({
                    agents: { extractor: rawAgent },
                    observability: new Observability({
                      configs: {
                        default: {
                          serviceName: "survey-desk",
                          exporters: [new Sentry.SentryMastraExporter() as unknown as ObservabilityExporter],
                        },
                      },
                    }),
                  }).getAgent("extractor")
                : rawAgent;

              const prompt = [
                `Source URL: ${safeUrl}`,
                `Page title: ${pageTitle ?? "(none)"}`,
                "",
                "Scraped documentation markdown (truncated to 6,000 chars):",
                markdown.slice(0, 6_000),
              ].join("\n");

              const res = await withTimeout(
                agent.generate(prompt, {
                  maxSteps: 1,
                  modelSettings: { temperature: 0.1, maxOutputTokens: 1200 },
                }),
                75_000,
                "Mastra catalog extract",
              );
              const parsed = DraftSchema.parse(JSON.parse(cleanJson(res.text)));
              const validCat = (CATEGORIES as readonly string[]).includes(parsed.category.toLowerCase())
                ? parsed.category.toLowerCase()
                : fallback.category;
              let canonicalUrl = safeUrl;
              if (parsed.url) {
                try {
                  canonicalUrl = validateModelBaseUrl(parsed.url);
                } catch {
                  canonicalUrl = safeUrl;
                }
              }
              draft = {
                slug: slugify(parsed.slug || parsed.name),
                name: parsed.name.trim().slice(0, 80) || fallback.name,
                category: validCat,
                url: canonicalUrl,
                summary: parsed.summary.trim().slice(0, 240) || fallback.summary,
                ramMinGb: Math.round(clamp(parsed.ramMinGb, 0.1, 128) * 100) / 100,
                diskGb: Math.round(clamp(parsed.diskGb, 1, 5000) * 100) / 100,
                cores: Math.trunc(clamp(parsed.cores, 1, 32)),
                gpu: parsed.gpu,
                depends: parsed.depends.map((s) => s.toLowerCase().trim()).filter(Boolean).slice(0, 4),
                requires: parsed.requires.map((s) => s.toLowerCase().trim()).filter(Boolean).slice(0, 6),
                replaces:
                  parsed.replaces.map((s) => s.trim()).filter(Boolean).slice(0, 4).length > 0
                    ? parsed.replaces.map((s) => s.trim()).filter(Boolean).slice(0, 4)
                    : fallback.replaces,
                roleExample: parsed.roleExample.trim().slice(0, 220) || fallback.roleExample,
                sourceUrl: safeUrl,
                sourceNote: parsed.sourceNote.trim().slice(0, 240) || fallback.sourceNote,
              };
              extractedBy = modelLabel;
            } catch (extractErr) {
              if (process.env.SENTRY_DSN) {
                Sentry.captureException(extractErr);
              }
            }
          }

          Sentry.logger.info("Drafted catalog entry via Firecrawl", {
            sourceUrl: safeUrl,
            slug: draft.slug,
            scrapedChars: markdown.length,
            extractedBy,
          });
          Sentry.metrics.count("firecrawl.draft.success", 1, {
            attributes: { extractedBy: extractedBy === "heuristic" ? "heuristic" : "mastra" },
          });

          return {
            draft,
            pageTitle,
            sourceUrl: safeUrl,
            scrapedChars: markdown.length,
            extractedBy,
          };
        },
      );
      return result;
    } catch (err) {
      if (process.env.SENTRY_DSN) {
        Sentry.withScope((scope) => {
          scope.setTag("partner", "firecrawl");
          scope.setContext("firecrawl", { url: safeUrl });
          Sentry.captureException(err);
        });
        Sentry.metrics.count("firecrawl.draft.error", 1);
      }
      if (err instanceof ConvexError) throw err;
      throw new ConvexError(
        `Firecrawl could not read that page: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      if (process.env.SENTRY_DSN) await Sentry.flush(2000);
    }
  },
});
