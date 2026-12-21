import react from "@vitejs/plugin-react";
import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";
import { defineConfig } from "vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // Uploads hidden source maps during production builds when SENTRY_AUTH_TOKEN
    // (or .env.sentry-build-plugin) is available, then deletes them from dist/.
    sentryVitePlugin({
      org: "such-pro-tech",
      project: "survey-desk-frontend",
      authToken: process.env.SENTRY_AUTH_TOKEN,
      release: process.env.VITE_SENTRY_RELEASE
        ? { name: process.env.VITE_SENTRY_RELEASE }
        : undefined,
    }),
  ],
});
