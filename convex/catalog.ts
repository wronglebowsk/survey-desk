import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { CATALOG_SEED } from "./catalogData";
import { validateModelBaseUrl } from "./lib/assess";

export const CATEGORIES = [
  "ai",
  "chat",
  "dev",
  "files",
  "home",
  "knowledge",
  "life",
  "making",
  "media",
  "network",
  "ops",
  "play",
  "reading & docs",
] as const;

const CATEGORY_SET = new Set<string>(CATEGORIES);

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
      sourceNote: d.sourceNote ?? null,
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

/**
 * Save a human-reviewed catalog entry extracted from a docs/GitHub URL via
 * Firecrawl. Refuses overwriting built-in seed entries; updates live verdicts
 * immediately through Convex's reactive catalog query.
 */
export const addFromFirecrawl = mutation({
  args: {
    slug: v.string(),
    name: v.string(),
    category: v.string(),
    url: v.string(),
    summary: v.string(),
    ramMinGb: v.number(),
    diskGb: v.number(),
    cores: v.number(),
    gpu: v.union(v.literal("required"), v.literal("optional"), v.literal("none")),
    depends: v.array(v.string()),
    requires: v.array(v.string()),
    replaces: v.array(v.string()),
    roleExample: v.string(),
    sourceUrl: v.string(),
    sourceNote: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const slug = args.slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
      throw new ConvexError("Slug must contain lowercase letters, numbers, or hyphens.");
    }
    const name = args.name.trim().slice(0, 80);
    if (name.length < 2) throw new ConvexError("App name is required.");
    const summary = args.summary.trim().slice(0, 260);
    if (summary.length < 10) throw new ConvexError("Write a short summary (at least 10 characters).");

    let url: string;
    let sourceUrl: string;
    try {
      url = validateModelBaseUrl(args.url);
      sourceUrl = validateModelBaseUrl(args.sourceUrl);
    } catch (err) {
      throw new ConvexError(err instanceof Error ? err.message : String(err));
    }

    const ramMinGb = Math.round(args.ramMinGb * 100) / 100;
    const diskGb = Math.round(args.diskGb * 100) / 100;
    const cores = Math.trunc(args.cores);
    if (!Number.isFinite(ramMinGb) || ramMinGb < 0.05 || ramMinGb > 256) {
      throw new ConvexError("RAM must be between 0.05 and 256 GiB.");
    }
    if (!Number.isFinite(diskGb) || diskGb < 0.5 || diskGb > 20000) {
      throw new ConvexError("Disk must be between 0.5 and 20000 GB.");
    }
    if (!Number.isFinite(cores) || cores < 1 || cores > 64) {
      throw new ConvexError("Cores must be between 1 and 64.");
    }

    const category = CATEGORY_SET.has(args.category.trim().toLowerCase())
      ? args.category.trim().toLowerCase()
      : "ops";

    const existing = await ctx.db
      .query("catalog")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first();
    if (existing && existing.origin === "seed") {
      throw new ConvexError(
        `${existing.name} (${slug}) is already in the built-in catalog — choose another slug if this is a distinct service.`,
      );
    }

    const allSlugs = new Set((await ctx.db.query("catalog").collect()).map((d) => d.slug));
    const depends = [...new Set(args.depends.map((s) => s.trim().toLowerCase()).filter((s) => s !== slug && allSlugs.has(s)))].slice(0, 6);
    const requires = [...new Set(args.requires.map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(0, 6);
    const replaces = [...new Set(args.replaces.map((s) => s.trim()).filter(Boolean))].slice(0, 4);
    if (replaces.length === 0) replaces.push("a hosted cloud service");
    const roleExample = args.roleExample.trim().slice(0, 240) || `${name} running on your own hardware.`;
    const sourceNote = args.sourceNote?.trim().slice(0, 240) || undefined;

    const fields = {
      slug,
      name,
      kind: "service",
      category,
      url,
      summary,
      ramMinGb,
      diskGb,
      cores,
      gpu: args.gpu,
      depends,
      requires,
      replaces,
      upgrade: "pin-tag",
      roleExamples: [roleExample],
      sourceUrl,
      sourceNote,
      checkedAt: Date.now(),
      origin: "firecrawl" as const,
    };

    if (existing) {
      await ctx.db.patch(existing._id, fields);
      return { slug, updated: true };
    }
    await ctx.db.insert("catalog", fields);
    return { slug, updated: false };
  },
});
