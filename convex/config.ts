import { query } from "./_generated/server";

/** What this deployment has switched on — names only, never keys. */
export const get = query({
  args: {},
  handler: async () => {
    return {
      firecrawl: Boolean(process.env.FIRECRAWL_API_KEY),
      sentry: Boolean(process.env.SENTRY_DSN),
      appUrl: process.env.APP_URL ?? null,
    };
  },
});
