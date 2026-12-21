import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

export const DEMO_PER_SURVEY_LIMIT = 8;
export const DEMO_HOURLY_GLOBAL_LIMIT = 80;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Rate-limit guard for the site's built-in demo model so public traffic cannot
 * starve the local endpoint. Visitor-supplied BYO models bypass this guard.
 */
export const checkAndRecordDemoCall = internalMutation({
  args: {
    surveyId: v.optional(v.id("surveys")),
    kind: v.union(v.literal("explain"), v.literal("ask"), v.literal("firecrawl")),
  },
  handler: async (ctx, args) => {
    if (args.surveyId) {
      const sid = args.surveyId;
      const perSurvey = await ctx.db
        .query("demoUsage")
        .withIndex("by_survey", (q) => q.eq("surveyId", sid))
        .collect();
      if (perSurvey.length >= DEMO_PER_SURVEY_LIMIT) {
        return {
          allowed: false as const,
          reason: `This survey has used all ${DEMO_PER_SURVEY_LIMIT} built-in demo calls — add your own OpenAI-compatible model in the header to keep going.`,
        };
      }
    }

    const since = Date.now() - HOUR_MS;
    const recent = await ctx.db
      .query("demoUsage")
      .withIndex("by_created", (q) => q.gte("createdAt", since))
      .collect();
    if (recent.length >= DEMO_HOURLY_GLOBAL_LIMIT) {
      return {
        allowed: false as const,
        reason:
          "The shared demo model is busy right now — try again shortly, or add your own OpenAI-compatible model in the header.",
      };
    }

    await ctx.db.insert("demoUsage", {
      surveyId: args.surveyId,
      kind: args.kind,
      createdAt: Date.now(),
    });
    return { allowed: true as const, reason: null };
  },
});
