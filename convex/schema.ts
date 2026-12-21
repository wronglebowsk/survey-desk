import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const SOURCES = ["upload", "paste", "demo", "collector"] as const;

export default defineSchema({
  surveys: defineTable({
    label: v.optional(v.string()),
    source: v.union(
      v.literal("upload"),
      v.literal("paste"),
      v.literal("demo"),
      v.literal("collector"),
    ),
    machineKey: v.optional(v.string()),
    sessionToken: v.optional(v.string()),
    schemaVersion: v.number(),
    raw: v.any(),
    headline: v.string(),
    unread: v.array(v.string()),
    narrative: v.optional(v.string()),
    narrativeBy: v.optional(v.string()),
    role: v.optional(v.string()),
    stack: v.optional(v.array(v.string())),
    createdAt: v.number(),
  })
    .index("by_created", ["createdAt"])
    .index("by_session", ["sessionToken"]),

  catalog: defineTable({
    slug: v.string(),
    name: v.string(),
    kind: v.string(),
    category: v.optional(v.string()),
    url: v.string(),
    summary: v.string(),
    ramMinGb: v.number(),
    diskGb: v.number(),
    cores: v.number(),
    gpu: v.union(v.literal("required"), v.literal("optional"), v.literal("none")),
    gpuNeeds: v.optional(v.any()),
    depends: v.array(v.string()),
    requires: v.array(v.string()),
    replaces: v.array(v.string()),
    upgrade: v.optional(v.string()),
    roleExamples: v.array(v.string()),
    sourceUrl: v.optional(v.string()),
    sourceNote: v.optional(v.string()),
    checkedAt: v.optional(v.number()),
    origin: v.union(v.literal("seed"), v.literal("firecrawl")),
  }).index("by_slug", ["slug"]),

  messages: defineTable({
    surveyId: v.id("surveys"),
    role: v.union(v.literal("user"), v.literal("assistant")),
    text: v.string(),
    model: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_survey", ["surveyId"]),

  demoUsage: defineTable({
    surveyId: v.optional(v.id("surveys")),
    kind: v.union(v.literal("explain"), v.literal("ask"), v.literal("firecrawl")),
    createdAt: v.number(),
  })
    .index("by_survey", ["surveyId"])
    .index("by_created", ["createdAt"]),
});
