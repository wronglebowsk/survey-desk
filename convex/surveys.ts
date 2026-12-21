import { ConvexError, v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  assess,
  buildPlan,
  describe,
  examples,
  machine,
  orderStack,
  planStory,
  requirement,
  stackBudget,
  stackFits,
  stackPlanText,
  unmeasured,
  unreadSections,
  type AssessedEntry,
  type CatalogEntry,
  type Verdict,
} from "./lib/assess";
import { templateNarrative, type DeskContext } from "./lib/template";

function isObj(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sanitizeSession(token: string | undefined): string | undefined {
  const t = String(token ?? "").trim();
  return /^[a-zA-Z0-9_-]{8,64}$/.test(t) ? t : undefined;
}

function toEntry(doc: Doc<"catalog">): CatalogEntry {
  return {
    slug: doc.slug,
    name: doc.name,
    kind: doc.kind,
    category: doc.category ?? null,
    url: doc.url,
    summary: doc.summary,
    ramMinGb: doc.ramMinGb,
    diskGb: doc.diskGb,
    cores: doc.cores,
    gpu: doc.gpu,
    gpuNeeds: doc.gpuNeeds ?? null,
    depends: doc.depends,
    requires: doc.requires,
    replaces: doc.replaces,
    upgrade: doc.upgrade ?? null,
    roleExamples: doc.roleExamples,
  };
}

async function entriesOf(ctx: QueryCtx | MutationCtx): Promise<CatalogEntry[]> {
  const docs = await ctx.db.query("catalog").collect();
  return docs.map(toEntry);
}

function validateSurvey(raw: unknown): asserts raw is Record<string, any> {
  if (!isObj(raw)) throw new ConvexError("That is not a survey.json — expected a JSON object.");
  if (raw.schema_version !== 1) {
    throw new ConvexError(
      `survey schema_version ${JSON.stringify(raw.schema_version)} — this desk reads schema_version 1.`,
    );
  }
}

/** Everything the desk agent (and the baseline narrative) needs, computed from one survey. */
function buildDeskContext(
  id: string,
  label: string | null,
  raw: any,
  unread: string[],
  entries: CatalogEntry[],
  currentStack: string[] = [],
): DeskContext {
  const spec = machine(raw);
  const v = verdictOf(raw, entries);
  const plan = buildPlan(v);
  const ex = examples(v);
  const fitBySlug = new Map(v.fits.map((e) => [e.slug, e]));
  const stackEntries = orderStack(
    [...new Set(currentStack)]
      .map((s) => fitBySlug.get(s))
      .filter((e): e is AssessedEntry => Boolean(e)),
  );
  return {
    id,
    label,
    describe: describe(spec),
    spec,
    unread,
    unmeasured: unmeasured(spec),
    fits: v.fits.map((e) => ({
      slug: e.slug,
      name: e.name,
      needs: requirement(e),
      depends: e.depends,
      replaces: e.replaces,
      gpu: e.gpuAdvice?.text ?? null,
    })),
    misses: v.misses.map((e) => ({
      slug: e.slug,
      name: e.name,
      needs: requirement(e),
      replaces: e.replaces,
      why: e.why,
      gpu: e.gpuAdvice?.text ?? null,
    })),
    unknown: v.unknown.map((e) => ({
      slug: e.slug,
      name: e.name,
      needs: requirement(e),
      replaces: e.replaces,
      unknown: e.unknown,
      gpu: e.gpuAdvice?.text ?? null,
    })),
    plan: plan.map((e) => ({
      slug: e.slug,
      name: e.name,
      needs: requirement(e),
      replaces: e.replaces,
      requires: e.requires,
      why: e.why,
      gpu: e.gpuAdvice?.text ?? null,
      story: planStory(e, v),
    })),
    stack: stackEntries.map((e) => e.slug),
    budget: stackBudget(spec, stackEntries),
    examples: ex.map((e) => ({ name: e.name, sentence: e.sentence })),
    counts: {
      catalog: entries.length,
      fits: v.fits.length,
      misses: v.misses.length,
      unknown: v.unknown.length,
    },
  };
}

async function insertSurvey(
  ctx: MutationCtx,
  args: {
    raw: any;
    source: "upload" | "paste" | "demo" | "collector";
    label?: string;
    sessionToken?: string;
  },
): Promise<Id<"surveys">> {
  validateSurvey(args.raw);
  const spec = machine(args.raw);
  const unread = unreadSections(args.raw);
  const label = args.label?.trim().slice(0, 80) || undefined;
  const sessionToken = sanitizeSession(args.sessionToken);
  const id = await ctx.db.insert("surveys", {
    label,
    source: args.source,
    sessionToken,
    schemaVersion: 1,
    raw: args.raw,
    headline: describe(spec),
    unread,
    createdAt: Date.now(),
  });
  // Baseline narrative is assembled in code from the measured facts, so every
  // verdict is complete the moment it is stored. The Mastra agent can redraft
  // it in prose via `desk.explain`.
  const entries = await entriesOf(ctx);
  const dctx = buildDeskContext(id, label ?? null, args.raw, unread, entries);
  await ctx.db.patch(id, { narrative: templateNarrative(dctx), narrativeBy: "template" });
  return id;
}

export const create = mutation({
  args: {
    raw: v.any(),
    source: v.union(v.literal("upload"), v.literal("paste"), v.literal("demo"), v.literal("collector")),
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const id = await insertSurvey(ctx, args);
    return { id };
  },
});

export const ingest = internalMutation({
  args: {
    raw: v.any(),
    source: v.union(v.literal("upload"), v.literal("paste"), v.literal("demo"), v.literal("collector")),
    label: v.optional(v.string()),
    sessionToken: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    return await insertSurvey(ctx, args);
  },
});

/** Live handoff: a browser waiting on a one-liner token flips to the verdict as soon as POST /survey lands. */
export const bySession = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const token = sanitizeSession(args.token);
    if (!token) return null;
    const doc = await ctx.db
      .query("surveys")
      .withIndex("by_session", (q) => q.eq("sessionToken", token))
      .order("desc")
      .first();
    return doc ? { id: doc._id } : null;
  },
});

export const setNarrative = internalMutation({
  args: { id: v.id("surveys"), narrative: v.string(), by: v.string() },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, {
      narrative: args.narrative.slice(0, 2000),
      narrativeBy: args.by.slice(0, 80),
    });
  },
});

/**
 * Persist the services the visitor added to this machine's stack. Validated in
 * the same order they arrive: an entry must fit the machine, and the running
 * totals must stay inside the measured RAM, disk and cores. Refuses with the
 * reason instead of storing an over-budget stack.
 */
export const setStack = mutation({
  args: { id: v.id("surveys"), stack: v.array(v.string()) },
  handler: async (ctx, args) => {
    const survey = await ctx.db.get(args.id);
    if (!survey) throw new ConvexError("That survey no longer exists.");
    const entries = await entriesOf(ctx);
    const v = assess(survey.raw, entries);
    const spec = machine(survey.raw);
    const fitBySlug = new Map(v.fits.map((e) => [e.slug, e]));
    const wanted = [...new Set(args.stack.map((s) => s.trim()).filter(Boolean))];
    const next: string[] = [];
    for (const slug of wanted) {
      const entry = fitBySlug.get(slug);
      if (!entry) {
        return {
          ok: false as const,
          error: `${slug} does not fit this machine.`,
          stack: survey.stack ?? [],
        };
      }
      const check = stackFits(spec, next.map((s) => fitBySlug.get(s)!), entry);
      if (!check.ok) {
        return {
          ok: false as const,
          error: `${entry.name}: ${check.reasons.join("; ")}`,
          stack: survey.stack ?? [],
        };
      }
      next.push(slug);
    }
    await ctx.db.patch(args.id, { stack: next });
    return { ok: true as const, error: null, stack: next };
  },
});

export const get = query({
  args: { id: v.id("surveys") },
  handler: async (ctx, args) => {
    return await ctx.db.get(args.id);
  },
});

function verdictOf(raw: any, entries: CatalogEntry[]): Verdict {
  return assess(raw, entries);
}

function shapeAssessed(e: AssessedEntry) {
  return {
    slug: e.slug,
    name: e.name,
    summary: e.summary,
    url: e.url,
    needs: requirement(e),
    replaces: e.replaces,
    depends: e.depends,
    requires: e.requires,
    roleExamples: e.roleExamples,
    why: e.why,
    unknown: e.unknown,
    gpu: e.gpuAdvice ?? null,
  };
}

export const verdict = query({
  args: { id: v.id("surveys") },
  handler: async (ctx, args) => {
    const survey = await ctx.db.get(args.id);
    if (!survey) return null;
    const entries = await entriesOf(ctx);
    const spec = machine(survey.raw);
    const v = verdictOf(survey.raw, entries);
    const plan = buildPlan(v);
    const ex = examples(v);

    // The stack: everything the visitor added, checked against the same measured
    // budget, ordered for install, plus the markdown hand-off plan.
    const stackSlugs = [...new Set(survey.stack ?? [])];
    const fitBySlug = new Map(v.fits.map((e) => [e.slug, e]));
    const stackEntries = orderStack(
      stackSlugs.map((s) => fitBySlug.get(s)).filter((e): e is AssessedEntry => Boolean(e)),
    );
    const budget = stackBudget(spec, stackEntries);
    const agentPlan = stackEntries.length ? stackPlanText(survey.label ?? null, spec, stackEntries) : null;

    return {
      id: survey._id,
      label: survey.label ?? null,
      source: survey.source,
      createdAt: survey.createdAt,
      headline: survey.headline,
      unread: survey.unread,
      unmeasured: unmeasured(spec),
      narrative: survey.narrative ?? null,
      narrativeBy: survey.narrativeBy ?? null,
      describe: describe(spec),
      spec,
      fits: v.fits.map(shapeAssessed),
      misses: v.misses.map(shapeAssessed),
      unknown: v.unknown.map(shapeAssessed),
      plan: plan.map((e) => ({
        slug: e.slug,
        name: e.name,
        needs: requirement(e),
        replaces: e.replaces,
        requires: e.requires,
        depends: e.depends,
        why: e.why,
        story: planStory(e, v),
      })),
      stack: stackEntries.map((e) => e.slug),
      stackPlan: stackEntries.map((e) => ({
        slug: e.slug,
        name: e.name,
        needs: requirement(e),
        depends: e.depends,
        requires: e.requires,
        replaces: e.replaces,
        gpu: e.gpuAdvice ?? null,
        story: planStory(e, v),
      })),
      budget,
      agentPlan,
      examples: ex,
      counts: {
        catalog: entries.length,
        fits: v.fits.length,
        misses: v.misses.length,
        unknown: v.unknown.length,
      },
    };
  },
});

/** Compact facts the desk agent works from. */
export const context = query({
  args: { id: v.id("surveys") },
  handler: async (ctx, args): Promise<DeskContext | null> => {
    const survey = await ctx.db.get(args.id);
    if (!survey) return null;
    const entries = await entriesOf(ctx);
    return buildDeskContext(
      survey._id,
      survey.label ?? null,
      survey.raw,
      survey.unread,
      entries,
      survey.stack ?? [],
    );
  },
});
