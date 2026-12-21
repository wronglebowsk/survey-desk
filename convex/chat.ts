import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server";

export const list = query({
  args: { surveyId: v.id("surveys") },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("messages")
      .withIndex("by_survey", (q) => q.eq("surveyId", args.surveyId))
      .collect();
    return rows.map((m) => ({
      id: m._id,
      role: m.role,
      text: m.text,
      model: m.model ?? null,
      createdAt: m.createdAt,
    }));
  },
});

export const append = internalMutation({
  args: {
    surveyId: v.id("surveys"),
    role: v.union(v.literal("user"), v.literal("assistant")),
    text: v.string(),
    model: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    return await ctx.db.insert("messages", {
      surveyId: args.surveyId,
      role: args.role,
      text: args.text.slice(0, 4000),
      model: args.model?.slice(0, 80),
      createdAt: Date.now(),
    });
  },
});
