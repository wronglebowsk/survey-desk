import { query } from "./_generated/server";

/** What this deployment can do — names only, never keys. */
export const get = query({
  args: {},
  handler: async () => {
    return {
      defaultModel: process.env.LLM_MODEL ?? null,
      hasDefaultModel: Boolean(process.env.LLM_BASE_URL && process.env.LLM_MODEL),
      firecrawl: Boolean(process.env.FIRECRAWL_API_KEY),
      sentry: Boolean(process.env.SENTRY_DSN),
      appUrl: process.env.APP_URL ?? null,
    };
  },
});
