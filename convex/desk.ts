"use node";

import process from "node:process";
import * as Sentry from "@sentry/node";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import type { ObservabilityExporter } from "@mastra/core/observability";
import { createTool } from "@mastra/core/tools";
import { Observability } from "@mastra/observability";
import { ConvexError, v } from "convex/values";
import { z } from "zod";
import { action, type ActionCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { api, internal } from "./_generated/api";
import { stackClosure, validateModelBaseUrl } from "./lib/assess";
import type { DeskContext } from "./lib/template";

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

function reportError(err: unknown, where: string, surveyId?: string) {
  if (process.env.SENTRY_DSN) {
    Sentry.withScope((scope) => {
      scope.setTag("desk", where);
      if (surveyId) scope.setContext("survey", { id: surveyId });
      Sentry.captureException(err);
    });
    Sentry.logger.error("Survey Desk agent failure", {
      where,
      surveyId: surveyId ?? "unknown",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

async function flushSentry() {
  if (process.env.SENTRY_DSN) {
    await Sentry.flush(2000);
  }
}

/**
 * Bind a Mastra Agent to Sentry's Observability exporter so agent runs, model
 * generations and tool calls appear in Sentry Agent Tracing (Explore -> Agents).
 */
function tracedAgent(key: string, agent: Agent): Agent {
  if (!process.env.SENTRY_DSN) return agent;
  const observability = new Observability({
    configs: {
      default: {
        serviceName: "survey-desk",
        exporters: [new Sentry.SentryMastraExporter() as unknown as ObservabilityExporter],
      },
    },
  });
  const mastra = new Mastra({ agents: { [key]: agent }, observability });
  return mastra.getAgent(key);
}

type ModelSpec =
  | string
  | { id: `${string}/${string}`; url?: string; apiKey?: string; api?: "chat" | "responses" };

type ByoModel = { baseUrl: string; model: string; apiKey: string };

const modelArg = v.object({ baseUrl: v.string(), model: v.string(), apiKey: v.string() });

type ResolvedModel = {
  spec: ModelSpec;
  source: "visitor" | "demo";
};

/**
 * Use the visitor's own OpenAI-compatible endpoint when supplied (strict HTTPS,
 * public host only), otherwise fall back to the deployment's rate-limited demo
 * model when configured via LLM_BASE_URL / LLM_MODEL.
 */
function resolveModel(m: ByoModel | null | undefined): ResolvedModel {
  const byoUrl = String(m?.baseUrl ?? "").trim();
  const byoModel = String(m?.model ?? "").trim();
  if (byoUrl || byoModel) {
    if (!byoUrl || !byoModel) {
      throw new ConvexError("Provide both a base URL and a model name.");
    }
    let safeUrl: string;
    try {
      safeUrl = validateModelBaseUrl(byoUrl);
    } catch (err) {
      throw new ConvexError(err instanceof Error ? err.message : String(err));
    }
    return {
      source: "visitor",
      spec: {
        id: `custom/${byoModel}`,
        url: safeUrl,
        apiKey: String(m?.apiKey ?? "").trim() || "no-key",
        api: "chat",
      },
    };
  }

  const envUrl = String(process.env.LLM_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const envModel = String(process.env.LLM_MODEL ?? "").trim();
  if (envUrl && envModel) {
    return {
      source: "demo",
      spec: {
        id: `custom/${envModel}`,
        url: envUrl,
        apiKey: String(process.env.LLM_API_KEY ?? "").trim() || "no-key",
        api: "chat",
      },
    };
  }

  throw new ConvexError("Add a model first — this deployment has no built-in demo model configured.");
}

function modelName(spec: ModelSpec): string {
  if (typeof spec === "string") return spec;
  return spec.id.slice("custom/".length);
}

/** Strip reasoning tags some local models wrap around their answer. */
function cleanText(raw: string | undefined): string {
  return (raw ?? "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^[\s\S]*?<\/think>/i, "")
    .trim();
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms)),
  ]);
}

const EXPLAIN_INSTRUCTIONS = [
  "You write a short verdict for a machine's hardware survey, for a person who is not a sysadmin.",
  "Use ONLY the facts in the FACTS JSON you are given. Never invent a number, a part, an app or a capability.",
  "Quote numbers exactly as they appear in FACTS. If a value was not measured, say 'not measured'.",
  "The survey has three buckets: fits, misses (with the reason) and unknown (a prerequisite nobody measured). An unknown is not a no.",
  "Write 2 to 4 plain sentences. No markdown, no lists, no headings.",
  "If FACTS.plan has an entry, end with the single most useful first step, naming that app.",
].join(" ");

/**
 * Redraft the stored baseline narrative in plain prose using the visitor's model
 * or the deployment's rate-limited demo model. Leaves the code draft alone if
 * the model does not answer.
 */
type QuotaResult = { allowed: boolean; reason: string | null };
type ChatRow = { role: "user" | "assistant"; text: string; model: string | null };
type StackMutationResult = { ok: boolean; error: string | null; stack: string[] };

export const explain = action({
  args: { surveyId: v.id("surveys"), model: v.optional(modelArg) },
  handler: async (ctx, args): Promise<{ ok: boolean; by: string | null; error: string | null }> => {
    const resolved = resolveModel(args.model);
    if (resolved.source === "demo") {
      const quota: QuotaResult = await ctx.runMutation(internal.usage.checkAndRecordDemoCall, {
        surveyId: args.surveyId,
        kind: "explain",
      });
      if (!quota.allowed) return { ok: false, by: null, error: quota.reason };
    }
    const facts: DeskContext | null = await ctx.runQuery(api.surveys.context, {
      id: args.surveyId,
    });
    if (!facts) return { ok: false, by: null, error: null };

    try {
      const result = await Sentry.startSpan(
        {
          name: "desk.explain",
          op: "convex.action",
          attributes: {
            "survey.id": String(args.surveyId),
            "desk.model": modelName(resolved.spec),
            "desk.model_source": resolved.source,
          },
        },
        async () => {
          const agent = tracedAgent(
            "explainer",
            new Agent({
              id: "survey-desk-explainer",
              name: "Survey Desk",
              instructions: EXPLAIN_INSTRUCTIONS,
              model: resolved.spec,
            }),
          );
          const res = await withTimeout(
            agent.generate(`FACTS:\n${JSON.stringify(facts)}`, {
              maxSteps: 2,
              modelSettings: { temperature: 0.3 },
            }),
            60_000,
            "Mastra explain",
          );
          const text = cleanText(res.text);
          if (text.length < 40 || text.length > 1200) return { ok: false, by: null, error: null };
          const by = modelName(resolved.spec);
          await ctx.runMutation(internal.surveys.setNarrative, {
            id: args.surveyId,
            narrative: text,
            by,
          });
          Sentry.logger.info("Redrafted survey narrative", {
            surveyId: String(args.surveyId),
            model: by,
            source: resolved.source,
          });
          Sentry.metrics.count("desk.explain.success", 1, {
            attributes: { source: resolved.source },
          });
          return { ok: true, by, error: null };
        },
      );
      return result;
    } catch (err) {
      reportError(err, "explain", String(args.surveyId));
      Sentry.metrics.count("desk.explain.error", 1);
      return { ok: false, by: null, error: null };
    } finally {
      await flushSentry();
    }
  },
});

const CLERK_INSTRUCTIONS = [
  "You are the Survey Desk clerk. You help ONE visitor with ONE machine, from its measured hardware survey.",
  "Call your tools for facts. Never calculate or invent a number, a requirement, or a hardware fact.",
  "The visitor may tell you what they want the machine to do (e.g. 'a photo library and a Minecraft server'), ask to suggest or build a stack, or ask a follow-up question.",
  "Use catalog_fit to match app names, slugs, or commercial products they replace (like 'Google Photos', 'Dropbox', 'Midjourney', 'Minecraft'); call it with an empty query to list every app by bucket.",
  "When the visitor asks to build a stack, add services, or clicks 'suggest and build a stack', call add_to_stack with the fitting slugs (dependencies are pulled in automatically and validated against the measured RAM/disk/core budget). Never claim you added something unless add_to_stack returned ok: true.",
  "For 'suggest what to run': propose 2 or 3 fitting apps with distinct purposes using the measured facts, preferring hardware-accelerated fits over CPU fallbacks, and name the first step from run_plan.",
  "The survey has three buckets: fits, misses (each with both sides of the gap), and unknown (a prerequisite the survey did not measure). Unknown is not a no.",
  "If a service misses or add_to_stack refuses it for budget, quote the exact measured reason from the tool output.",
  "Answer in 1 to 4 short sentences of plain text. No markdown, no bullet lists.",
].join(" ");

function norm(s: string): string {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function makeDeskTools(ctx: ActionCtx, surveyId: Id<"surveys">, facts: DeskContext) {
  const machineFacts = createTool({
    id: "machine_facts",
    description:
      "Return the machine's measured facts: the labelled spec line, RAM/disk/cores/GPU readings, unmeasured sections, and bucket counts.",
    inputSchema: z.object({}),
    execute: async () => ({
      describe: facts.describe,
      spec: facts.spec,
      unread: facts.unread,
      unmeasured: facts.unmeasured,
      counts: facts.counts,
      stack: facts.stack ?? [],
      budget: facts.budget ?? null,
    }),
  });

  const catalogFit = createTool({
    id: "catalog_fit",
    description:
      "Look up one or more apps in the catalog by name, slug, or what they replace (e.g. 'immich', 'Google Photos', 'Minecraft', 'Midjourney'). Says whether each fits, misses (and why), or is unknown (and which prerequisite was not measured). Empty query lists every app by bucket.",
    inputSchema: z.object({
      app: z.string().describe("App name, slug, or replaced service. Empty string lists every app by bucket."),
    }),
    execute: async (input: { app?: string }) => {
      const raw = String(input.app ?? "").trim().toLowerCase();
      const q = norm(raw);
      if (!q) {
        return {
          fits: facts.fits.map((f) => ({ slug: f.slug, name: f.name, replaces: f.replaces, gpu: f.gpu ?? null })),
          misses: facts.misses.map((m) => ({ slug: m.slug, name: m.name, why: m.why })),
          unknown: facts.unknown.map((u) => ({ slug: u.slug, name: u.name, unknown: u.unknown })),
        };
      }
      const words = raw.split(/[^a-z0-9]+/).filter((w) => w.length > 1);
      const matches = (name: string, slug: string, replaces: string[] = []) => {
        const n = norm(name);
        const s = norm(slug);
        if (n.includes(q) || q.includes(n) || s.includes(q) || q.includes(s)) return true;
        const rep = replaces.map(norm);
        if (rep.some((r) => r.includes(q) || q.includes(r))) return true;
        if (words.length > 0) {
          const hay = [name, slug, ...replaces].join(" ").toLowerCase();
          return words.every((w) => hay.includes(w));
        }
        return false;
      };

      const hits: Array<Record<string, unknown>> = [];
      for (const f of facts.fits) {
        if (matches(f.name, f.slug, f.replaces)) {
          hits.push({ bucket: "fits", slug: f.slug, name: f.name, needs: f.needs, replaces: f.replaces, gpu: f.gpu ?? null });
        }
      }
      for (const m of facts.misses) {
        if (matches(m.name, m.slug, m.replaces)) {
          hits.push({ bucket: "misses", slug: m.slug, name: m.name, needs: m.needs, replaces: m.replaces, why: m.why, gpu: m.gpu ?? null });
        }
      }
      for (const u of facts.unknown) {
        if (matches(u.name, u.slug, u.replaces)) {
          hits.push({ bucket: "unknown", slug: u.slug, name: u.name, needs: u.needs, replaces: u.replaces, unknown: u.unknown, gpu: u.gpu ?? null });
        }
      }
      if (hits.length === 1) return hits[0];
      if (hits.length > 1) return { matches: hits.slice(0, 6) };
      return {
        bucket: "not-found",
        note: "No catalog entry matches. Do not invent one.",
        known: [...facts.fits, ...facts.misses, ...facts.unknown].map((e) => `${e.name} (${e.slug})`),
      };
    },
  });

  const runPlan = createTool({
    id: "run_plan",
    description: "Return the suggested first services for this machine, in dependency order.",
    inputSchema: z.object({}),
    execute: async () => ({ plan: facts.plan }),
  });

  const stackStatus = createTool({
    id: "stack_status",
    description:
      "Return the services currently added to this machine's stack and the running RAM/disk/core budget.",
    inputSchema: z.object({}),
    execute: async () => {
      const latest: DeskContext | null = await ctx.runQuery(api.surveys.context, { id: surveyId });
      return {
        stack: latest?.stack ?? [],
        budget: latest?.budget ?? null,
      };
    },
  });

  const addToStack = createTool({
    id: "add_to_stack",
    description:
      "Add one or more fitting catalog services (by slug, e.g. ['immich', 'minecraft']) to this machine's live stack. Fitting dependencies are pulled in automatically and validated against the measured RAM, disk and core budget.",
    inputSchema: z.object({
      slugs: z.array(z.string()).min(1).max(8).describe("Catalog slugs to add to the stack."),
    }),
    execute: async (input: { slugs: string[] }) => {
      const latest: DeskContext | null = await ctx.runQuery(api.surveys.context, { id: surveyId });
      if (!latest) return { ok: false, error: "Survey not found." };
      const fitBySlug = new Map(latest.fits.map((f) => [f.slug, f]));
      const fitByNorm = new Map(latest.fits.map((f) => [norm(f.name), f.slug]));
      const missBySlug = new Map(latest.misses.map((m) => [m.slug, m]));
      const unkBySlug = new Map(latest.unknown.map((u) => [u.slug, u]));

      const resolved: string[] = [];
      const skipped: Array<{ requested: string; reason: string }> = [];
      for (const rawSlug of input.slugs) {
        const s = String(rawSlug ?? "").trim().toLowerCase();
        const hit = fitBySlug.has(s) ? s : fitByNorm.get(norm(s));
        if (hit) {
          resolved.push(hit);
        } else if (missBySlug.has(s)) {
          skipped.push({ requested: s, reason: `misses: ${missBySlug.get(s)!.why.join("; ")}` });
        } else if (unkBySlug.has(s)) {
          skipped.push({
            requested: s,
            reason: `unmeasured: ${unkBySlug.get(s)!.unknown.join(", ")} not measured`,
          });
        } else {
          skipped.push({ requested: s, reason: "not in the fits bucket for this machine" });
        }
      }
      if (resolved.length === 0) {
        return { ok: false, error: "None of the requested services fit this machine.", skipped, stack: latest.stack ?? [] };
      }

      const next = stackClosure(latest.stack ?? [], resolved, fitBySlug);
      const res: StackMutationResult = await ctx.runMutation(api.surveys.setStack, {
        id: surveyId,
        stack: next,
      });
      if (!res.ok) {
        return { ok: false, error: res.error, stack: res.stack, skipped };
      }
      const after: DeskContext | null = await ctx.runQuery(api.surveys.context, { id: surveyId });
      return {
        ok: true,
        stack: res.stack,
        budget: after?.budget ?? null,
        skipped,
      };
    },
  });

  return { machineFacts, catalogFit, runPlan, stackStatus, addToStack };
}

/** Ask the desk a question or state a goal. Uses visitor BYO model or the rate-limited demo model. */
export const ask = action({
  args: { surveyId: v.id("surveys"), question: v.string(), model: v.optional(modelArg) },
  handler: async (ctx, args): Promise<{ text: string; model: string }> => {
    const question = args.question.trim().slice(0, 1000);
    if (!question) return { text: "", model: "none" };
    const resolved = resolveModel(args.model);
    const facts: DeskContext | null = await ctx.runQuery(api.surveys.context, {
      id: args.surveyId,
    });
    if (!facts) return { text: "That survey no longer exists.", model: "none" };

    const prior: ChatRow[] = await ctx.runQuery(api.chat.list, { surveyId: args.surveyId });

    await ctx.runMutation(internal.chat.append, {
      surveyId: args.surveyId,
      role: "user",
      text: question,
    });

    if (resolved.source === "demo") {
      const quota: QuotaResult = await ctx.runMutation(internal.usage.checkAndRecordDemoCall, {
        surveyId: args.surveyId,
        kind: "ask",
      });
      if (!quota.allowed) {
        const text = quota.reason ?? "Demo call limit reached.";
        await ctx.runMutation(internal.chat.append, {
          surveyId: args.surveyId,
          role: "assistant",
          text,
          model: "limit",
        });
        return { text, model: "limit" };
      }
    }

    let text = "";
    let used = modelName(resolved.spec);
    try {
      await Sentry.startSpan(
        {
          name: "desk.ask",
          op: "convex.action",
          attributes: {
            "survey.id": String(args.surveyId),
            "desk.model": used,
            "desk.model_source": resolved.source,
            "desk.history_turns": prior.length,
          },
        },
        async () => {
          const tools = makeDeskTools(ctx, args.surveyId, facts);
          const agent = tracedAgent(
            "clerk",
            new Agent({
              id: "survey-desk-clerk",
              name: "Survey Desk clerk",
              instructions: CLERK_INSTRUCTIONS,
              model: resolved.spec,
              tools,
            }),
          );

          const historyLines = prior
            .filter((m) => m.model !== "error" && m.model !== "limit")
            .slice(-8)
            .map((m) => `${m.role === "user" ? "Visitor" : "Desk"}: ${m.text}`);

          const promptParts = [
            `Machine: ${facts.describe}.`,
            `Fits ${facts.counts.fits} of ${facts.counts.catalog}; misses ${facts.counts.misses}; unknown ${facts.counts.unknown}.`,
            `Not measured: ${facts.unmeasured.length ? facts.unmeasured.join(", ") : "none"}.`,
            `Current stack: ${facts.stack?.length ? facts.stack.join(", ") : "empty"}.`,
          ];
          if (historyLines.length > 0) {
            promptParts.push("", "Recent conversation:", ...historyLines);
          }
          promptParts.push("", `Visitor says: ${question}`);

          const res = await withTimeout(
            agent.generate(promptParts.join("\n"), { maxSteps: 6, modelSettings: { temperature: 0.2 } }),
            75_000,
            "Mastra ask",
          );
          const cleaned = cleanText(res.text);
          if (cleaned.length >= 2) text = cleaned.slice(0, 1200);
          Sentry.logger.info("Desk clerk answered", {
            surveyId: String(args.surveyId),
            model: used,
            source: resolved.source,
            chars: text.length,
          });
          Sentry.metrics.count("desk.ask.success", 1, {
            attributes: { source: resolved.source },
          });
        },
      );
    } catch (err) {
      reportError(err, "ask", String(args.surveyId));
      Sentry.metrics.count("desk.ask.error", 1);
    }
    if (!text) {
      text =
        "The model did not answer — it may have timed out, refused the request, or the endpoint or model name may be wrong. Check the model settings and try again.";
      used = "error";
    }

    await ctx.runMutation(internal.chat.append, {
      surveyId: args.surveyId,
      role: "assistant",
      text,
      model: used,
    });
    await flushSentry();
    return { text, model: used };
  },
});
