import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";
import { CATALOG_SEED } from "./catalogData";

export const list = query({
  args: {},
  handler: async (ctx) => {
    const docs = await ctx.db.query("catalog").collect();
    docs.sort((a, b) => a.name.localeCompare(b.name));
    return docs.map((d) => ({
      slug: d.slug,
      name: d.name,
      kind: d.kind,
      category: d.category ?? null,
      url: d.url,
      summary: d.summary,
      ramMinGb: d.ramMinGb,
      diskGb: d.diskGb,
      cores: d.cores,
      gpu: d.gpu,
      gpuNeeds: d.gpuNeeds ?? null,
      depends: d.depends,
      requires: d.requires,
      replaces: d.replaces,
      upgrade: d.upgrade ?? null,
      roleExamples: d.roleExamples,
      sourceUrl: d.sourceUrl ?? null,
      checkedAt: d.checkedAt ?? null,
      origin: d.origin,
    }));
  },
});

/** Idempotent: upserts the seed catalog entries by slug (CLI / internal only). */
export const seed = internalMutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db.query("catalog").collect();
    const bySlug = new Map(existing.map((d) => [d.slug, d]));
    let added = 0;
    let updated = 0;
    for (const e of CATALOG_SEED) {
      const fields = {
        slug: e.slug,
        name: e.name,
        kind: e.kind,
        category: e.category ?? undefined,
        url: e.url,
        summary: e.summary,
        ramMinGb: e.ramMinGb,
        diskGb: e.diskGb,
        cores: e.cores,
        gpu: e.gpu,
        gpuNeeds: e.gpuNeeds ?? undefined,
        depends: e.depends,
        requires: e.requires,
        replaces: e.replaces,
        upgrade: e.upgrade ?? undefined,
        roleExamples: e.roleExamples,
        origin: "seed" as const,
      };
      const doc = bySlug.get(e.slug);
      if (doc) {
        await ctx.db.patch(doc._id, fields);
        updated += 1;
      } else {
        await ctx.db.insert("catalog", fields);
        added += 1;
      }
    }
    return { added, updated };
  },
});

/**
 * "I pay for Google Photos" → the entries whose replaces/name/summary match.
 * Lexical on purpose: no embedding provider is required for the desk to work.
 */
export const search = query({
  args: { q: v.string() },
  handler: async (ctx, args) => {
    const docs = await ctx.db.query("catalog").collect();
    const q = args.q.trim().toLowerCase();
    if (!q) return docs.map((d) => ({ slug: d.slug, name: d.name, replaces: d.replaces, score: 0 }));
    const words = q.split(/[^a-z0-9]+/).filter((w) => w.length > 1);
    const scored = docs.map((d) => {
      const hay = [d.name, d.slug, d.summary, d.category ?? "", ...d.replaces, ...d.requires, ...d.depends]
        .join(" ")
        .toLowerCase();
      let score = 0;
      for (const w of words) if (hay.includes(w)) score += 1;
      if (hay.includes(q)) score += 3;
      return { slug: d.slug, name: d.name, replaces: d.replaces, score };
    });
    return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
  },
});
