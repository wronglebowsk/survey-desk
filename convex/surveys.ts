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
  requirement,
  unmeasured,
  unreadSections,
  type AssessedEntry,
  type CatalogEntry,
  type MachineSpec,
  type Verdict,
} from "./lib/assess";
import { templateNarrative, type DeskContext } from "./lib/template";

function isObj(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Stable identity for a machine: firmware UUID, then serial, then the measured shape. */
export function machineKeyOf(raw: Record<string, any>): string {
  const id = isObj(raw?.identity) ? raw.identity : {};
  if (id.uuid) return "uuid:" + String(id.uuid);
  if (id.serial) return "serial:" + String(id.serial);
  const spec = machine(raw);
  const basis = JSON.stringify([
    raw?.compute?.cpu?.model ?? null,
    raw?.compute?.memory?.total_bytes ?? null,
    spec.diskGb,
    spec.cores,
  ]);
  let h = 5381;
  for (let i = 0; i < basis.length; i++) h = ((h * 33) ^ basis.charCodeAt(i)) >>> 0;
  return "spec:" + h.toString(16);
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
): DeskContext {
  const spec = machine(raw);
  const v = verdictOf(raw, entries);
  const plan = buildPlan(v);
  const ex = examples(v);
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
      replaces: e.replaces,
      gpu: e.gpuAdvice?.text ?? null,
    })),
    misses: v.misses.map((e) => ({
      slug: e.slug,
      name: e.name,
      needs: requirement(e),
      why: e.why,
      gpu: e.gpuAdvice?.text ?? null,
    })),
    unknown: v.unknown.map((e) => ({
      slug: e.slug,
      name: e.name,
      needs: requirement(e),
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
    })),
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
  args: { raw: any; source: "upload" | "paste" | "demo" | "collector"; label?: string },
): Promise<{ id: Id<"surveys">; returning: boolean }> {
  validateSurvey(args.raw);
  const spec = machine(args.raw);
  const machineKey = machineKeyOf(args.raw);
  const unread = unreadSections(args.raw);
  const label = args.label?.trim().slice(0, 80) || undefined;
  const prior = await ctx.db
    .query("surveys")
    .withIndex("by_machine", (q) => q.eq("machineKey", machineKey))
    .collect();
  const id = await ctx.db.insert("surveys", {
    label,
    source: args.source,
    machineKey,
    schemaVersion: 1,
    raw: args.raw,
    headline: describe(spec),
    unread,
    createdAt: Date.now(),
  });
  // Baseline narrative is assembled in code from the measured facts, so every
  // verdict is complete the moment it is stored. A visitor's own model can
  // redraft it in prose via `desk.explain`; the site ships no model.
  const entries = await entriesOf(ctx);
  const dctx = buildDeskContext(id, label ?? null, args.raw, unread, entries);
  await ctx.db.patch(id, { narrative: templateNarrative(dctx), narrativeBy: "template" });
  return { id, returning: prior.length > 0 };
}

export const create = mutation({
  args: {
    raw: v.any(),
    source: v.union(v.literal("upload"), v.literal("paste"), v.literal("demo"), v.literal("collector")),
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { id, returning } = await insertSurvey(ctx, args);
    return { id, returning };
  },
});

export const ingest = internalMutation({
  args: {
    raw: v.any(),
    source: v.union(v.literal("upload"), v.literal("paste"), v.literal("demo"), v.literal("collector")),
    label: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const { id } = await insertSurvey(ctx, args);
    return id;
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

export const setRole = mutation({
  args: { id: v.id("surveys"), role: v.string() },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.id, { role: args.role.trim().slice(0, 400) });
    return null;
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

    const family = await ctx.db
      .query("surveys")
      .withIndex("by_machine", (q) => q.eq("machineKey", survey.machineKey))
      .collect();
    const past = family.filter((s) => s.createdAt < survey.createdAt && s._id !== survey._id);
    past.sort((a, b) => b.createdAt - a.createdAt);
    const prev = past[0];
    let previous: null | {
      id: string;
      createdAt: number;
      headline: string;
      label: string | null;
      spec: MachineSpec;
      counts: { catalog: number; fits: number; misses: number; unknown: number };
    } = null;
    if (prev) {
      const pv = verdictOf(prev.raw, entries);
      previous = {
        id: prev._id,
        createdAt: prev.createdAt,
        headline: prev.headline,
        label: prev.label ?? null,
        spec: machine(prev.raw),
        counts: {
          catalog: entries.length,
          fits: pv.fits.length,
          misses: pv.misses.length,
          unknown: pv.unknown.length,
        },
      };
    }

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
      role: survey.role ?? null,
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
      })),
      examples: ex,
      counts: {
        catalog: entries.length,
        fits: v.fits.length,
        misses: v.misses.length,
        unknown: v.unknown.length,
      },
      previous,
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
    );
  },
});
