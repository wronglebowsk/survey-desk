"use node";

import process from "node:process";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import * as Sentry from "@sentry/node";
import { v } from "convex/values";
import { z } from "zod";
import { action, internalAction } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { DeskContext } from "./lib/template";
import { templateAnswer, templateNarrative } from "./lib/template";

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    tracesSampleRate: 0.1,
    environment: process.env.SENTRY_ENVIRONMENT ?? "production",
  });
}

function reportError(err: unknown, where: string) {
  if (process.env.SENTRY_DSN) {
    Sentry.withScope((scope) => {
      scope.setTag("desk", where);
      Sentry.captureException(err);
    });
  }
}

type ModelSpec =
  | string
  | { id: `${string}/${string}`; url?: string; apiKey?: string; api?: "chat" | "responses" };

type ByoModel = { baseUrl: string; model: string; apiKey: string };

/**
 * The deployment's default model — any OpenAI-compatible endpoint.
 * No model configured is a supported state: the desk answers from measured
 * templates and every verdict is still complete.
 */
function envModel(): ModelSpec | null {
  const baseUrl = process.env.LLM_BASE_URL;
  const model = process.env.LLM_MODEL;
  if (!baseUrl || !model) return null;
  return {
    id: `custom/${model}`,
    url: baseUrl,
    apiKey: process.env.LLM_API_KEY || "local",
    api: "chat",
  };
}

/** A visitor's own model, passed per request from the browser and never stored. */
function byoModel(m: ByoModel | undefined): ModelSpec | null {
  if (!m) return null;
  const baseUrl = String(m.baseUrl ?? "").trim();
  const model = String(m.model ?? "").trim();
  if (!baseUrl || !model) return null;
  return {
    id: `custom/${model}`,
    url: baseUrl,
    apiKey: String(m.apiKey ?? "").trim() || "no-key",
    api: "chat",
  };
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

export const explain = internalAction({
  args: { surveyId: v.id("surveys") },
  handler: async (ctx, args) => {
    const facts: DeskContext | null = await ctx.runQuery(api.surveys.context, {
      id: args.surveyId,
    });
    if (!facts) return null;

    let narrative = templateNarrative(facts);
    let by = "template";

    const model = envModel();
    if (model) {
      try {
        const agent = new Agent({
          id: "survey-desk-explainer",
          name: "Survey Desk",
          instructions: EXPLAIN_INSTRUCTIONS,
          model,
        });
        const res = await withTimeout(
          agent.generate(`FACTS:\n${JSON.stringify(facts)}`, {
            maxSteps: 2,
            modelSettings: { temperature: 0.3 },
          }),
          60_000,
          "Mastra explain",
        );
        const text = cleanText(res.text);
        if (text.length >= 40 && text.length <= 1200) {
          narrative = text;
          by = modelName(model);
        }
      } catch (err) {
        reportError(err, "explain");
      }
    }

    await ctx.runMutation(internal.surveys.setNarrative, {
      id: args.surveyId,
      narrative,
      by,
    });
    return { by };
  },
});

const CLERK_INSTRUCTIONS = [
  "You are the Survey Desk clerk. You answer questions about ONE machine, from its measured hardware survey.",
  "Call your tools for facts. Never calculate or invent a number, a requirement, or a hardware fact.",
  "The survey has three buckets: fits, misses (each with the reason it misses), and unknown (a prerequisite the survey did not measure). Unknown is not a no.",
  "If the survey did not measure something, say so instead of guessing.",
  "Answer in 1 to 3 short sentences of plain text. No markdown, no lists.",
].join(" ");

function makeDeskTools(facts: DeskContext) {
  const machineFacts = createTool({
    id: "machine_facts",
    description:
      "Return the machine's measured facts: the labelled spec line, RAM/disk/cores/GPU readings, and which sections were not measured.",
    inputSchema: z.object({}),
    execute: async () => ({
      describe: facts.describe,
      spec: facts.spec,
      unread: facts.unread,
      counts: facts.counts,
    }),
  });

  const catalogFit = createTool({
    id: "catalog_fit",
    description:
      "Look up one app in the catalog and say whether it fits this machine, misses (and why), or is unknown (and which prerequisite was not measured). Pass an app name or slug. With no app, lists every app by bucket.",
    inputSchema: z.object({
      app: z.string().describe("App name or slug, e.g. 'immich' or 'Immich'. Empty lists everything."),
    }),
    execute: async (input: { app?: string }) => {
      const q = String(input.app ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
      if (!q) {
        return {
          fits: facts.fits.map((f) => f.name),
          misses: facts.misses.map((m) => ({ name: m.name, why: m.why })),
          unknown: facts.unknown.map((u) => ({ name: u.name, unknown: u.unknown })),
        };
      }
      const hit = (name: string, slug: string) => {
        const n = name.toLowerCase().replace(/[^a-z0-9]/g, "");
        return n.includes(q) || q.includes(n) || slug.includes(q);
      };
      const f = facts.fits.find((e) => hit(e.name, e.slug));
      if (f) return { bucket: "fits", name: f.name, needs: f.needs, replaces: f.replaces };
      const m = facts.misses.find((e) => hit(e.name, e.slug));
      if (m) return { bucket: "misses", name: m.name, needs: m.needs, why: m.why };
      const u = facts.unknown.find((e) => hit(e.name, e.slug));
      if (u) return { bucket: "unknown", name: u.name, needs: u.needs, unknown: u.unknown };
      return {
        bucket: "not-found",
        note: "No catalog entry matches. Do not invent one.",
        known: [...facts.fits, ...facts.misses, ...facts.unknown].map((e) => e.name),
      };
    },
  });

  const runPlan = createTool({
    id: "run_plan",
    description: "Return the suggested first services for this machine, in order.",
    inputSchema: z.object({}),
    execute: async () => ({ plan: facts.plan }),
  });

  return { machineFacts, catalogFit, runPlan };
}

export const ask = action({
  args: {
    surveyId: v.id("surveys"),
    question: v.string(),
    noModel: v.optional(v.boolean()),
    model: v.optional(
      v.object({ baseUrl: v.string(), model: v.string(), apiKey: v.string() }),
    ),
  },
  handler: async (ctx, args) => {
    const question = args.question.trim().slice(0, 600);
    if (!question) return { text: "", model: "none" };
    const facts: DeskContext | null = await ctx.runQuery(api.surveys.context, {
      id: args.surveyId,
    });
    if (!facts) return { text: "That survey no longer exists.", model: "none" };

    await ctx.runMutation(internal.chat.append, {
      surveyId: args.surveyId,
      role: "user",
      text: question,
    });

    let text = "";
    let used = "template";

    const model = args.noModel ? null : byoModel(args.model) ?? envModel();
    if (model) {
      try {
        const tools = makeDeskTools(facts);
        const agent = new Agent({
          id: "survey-desk-clerk",
          name: "Survey Desk clerk",
          instructions: CLERK_INSTRUCTIONS,
          model,
          tools,
        });
        const prompt = [
          `Machine: ${facts.describe}.`,
          `Fits ${facts.counts.fits} of ${facts.counts.catalog}; misses ${facts.counts.misses}; unknown ${facts.counts.unknown}.`,
          `Not measured: ${facts.unmeasured.length ? facts.unmeasured.join(", ") : "none"}.`,
          ``,
          `Question: ${question}`,
        ].join("\n");
        const res = await withTimeout(
          agent.generate(prompt, { maxSteps: 4, modelSettings: { temperature: 0.2 } }),
          75_000,
          "Mastra ask",
        );
        const cleaned = cleanText(res.text);
        if (cleaned.length >= 2) {
          text = cleaned.slice(0, 1200);
          used = modelName(model);
        }
      } catch (err) {
        reportError(err, "ask");
      }
    }
    if (!text) {
      text = templateAnswer(question, facts);
      used = "template";
    }

    await ctx.runMutation(internal.chat.append, {
      surveyId: args.surveyId,
      role: "assistant",
      text,
      model: used,
    });
    return { text, model: used };
  },
});
