"use node";

import process from "node:process";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import * as Sentry from "@sentry/node";
import { ConvexError, v } from "convex/values";
import { z } from "zod";
import { action } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { DeskContext } from "./lib/template";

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

const modelArg = v.object({ baseUrl: v.string(), model: v.string(), apiKey: v.string() });

/**
 * Survey Desk ships no model: every agent call carries the visitor's own
 * OpenAI-compatible endpoint. A missing or incomplete model is refused loudly.
 */
function modelFrom(m: ByoModel | null | undefined): ModelSpec {
  const baseUrl = String(m?.baseUrl ?? "").trim();
  const model = String(m?.model ?? "").trim();
  if (!baseUrl || !model) {
    throw new ConvexError("Add a model first — Survey Desk does not ship one.");
  }
  return {
    id: `custom/${model}`,
    url: baseUrl,
    apiKey: String(m?.apiKey ?? "").trim() || "no-key",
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

/**
 * Redraft the stored baseline narrative in plain prose using the visitor's own
 * model. The baseline is written in code when the survey is stored; this action
 * upgrades it and leaves it alone if the model does not answer.
 */
export const explain = action({
  args: { surveyId: v.id("surveys"), model: modelArg },
  handler: async (ctx, args) => {
    const model = modelFrom(args.model);
    const facts: DeskContext | null = await ctx.runQuery(api.surveys.context, {
      id: args.surveyId,
    });
    if (!facts) return { ok: false, by: null };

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
      if (text.length < 40 || text.length > 1200) return { ok: false, by: null };
      const by = modelName(model);
      await ctx.runMutation(internal.surveys.setNarrative, {
        id: args.surveyId,
        narrative: text,
        by,
      });
      return { ok: true, by };
    } catch (err) {
      reportError(err, "explain");
      return { ok: false, by: null };
    }
  },
});

const CLERK_INSTRUCTIONS = [
  "You are the Survey Desk clerk. You help ONE visitor with ONE machine, from its measured hardware survey.",
  "Call your tools for facts. Never calculate or invent a number, a requirement, or a hardware fact.",
  "The visitor may tell you what they want the machine to do (a goal like 'a photo library and a Minecraft server'), ask what to run, or ask a factual question.",
  "For a goal: find the catalog apps that serve it (call catalog_fit with an empty app to list every app by bucket), say which fit this machine, which miss and why (or are unknown), and name the first thing to run.",
  "For 'suggest what to run': propose at most three fitting apps with distinct purposes, using the measured facts, and name the first step from run_plan.",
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
      unmeasured: facts.unmeasured,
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
      if (f) return { bucket: "fits", name: f.name, needs: f.needs, replaces: f.replaces, gpu: f.gpu ?? null };
      const m = facts.misses.find((e) => hit(e.name, e.slug));
      if (m) return { bucket: "misses", name: m.name, needs: m.needs, why: m.why, gpu: m.gpu ?? null };
      const u = facts.unknown.find((e) => hit(e.name, e.slug));
      if (u) return { bucket: "unknown", name: u.name, needs: u.needs, unknown: u.unknown, gpu: u.gpu ?? null };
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

/** Ask the desk a question. A model is required — the visitor's own, sent per request. */
export const ask = action({
  args: { surveyId: v.id("surveys"), question: v.string(), model: modelArg },
  handler: async (ctx, args) => {
    const question = args.question.trim().slice(0, 1000);
    if (!question) return { text: "", model: "none" };
    const model = modelFrom(args.model);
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
    let used = modelName(model);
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
        `Visitor says: ${question}`,
      ].join("\n");
      const res = await withTimeout(
        agent.generate(prompt, { maxSteps: 4, modelSettings: { temperature: 0.2 } }),
        75_000,
        "Mastra ask",
      );
      const cleaned = cleanText(res.text);
      if (cleaned.length >= 2) text = cleaned.slice(0, 1200);
    } catch (err) {
      reportError(err, "ask");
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
    return { text, model: used };
  },
});
