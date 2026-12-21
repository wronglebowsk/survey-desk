import { query } from "./_generated/server";

/** What this deployment has switched on — names only, never keys. */
export const get = query({
  args: {},
  handler: async () => {
    const siteModel = Boolean(process.env.LLM_BASE_URL && process.env.LLM_MODEL);
    return {
      siteModel,
      siteModelName: siteModel ? (process.env.LLM_MODEL ?? null) : null,
      firecrawl: true,
      firecrawlMode: process.env.FIRECRAWL_API_KEY ? "key" : "keyless",
      sentry: Boolean(process.env.SENTRY_DSN),
      appUrl: process.env.APP_URL ?? null,
    };
  },
});
