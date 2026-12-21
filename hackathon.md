# Hackathon log

- **Project:** Survey Desk
- **Event:** Build Break
- **What it does:** Turns a machine's hardware survey into a plain-language verdict — what it fits, what misses by exactly how much, what nobody measured, a role sentence it could have, and what to run first — then answers follow-up questions through a Mastra agent working over the same measured facts.
- **Live app:** https://surveydesk.suchprotech.com
- **Repo:** https://github.com/wronglebowsk/survey-desk
- **Frontend:** Cloudflare Workers static assets at surveydesk.suchprotech.com (`wrangler.jsonc`, `src/`)
- **Convex deployment:** production `tangible-nightingale-848` (https://tangible-nightingale-848.convex.cloud), dev `tame-scorpion-971`
- **Components:** none
- **Partner stack:** convex, mastra, sentry
- **Convex features:** schema, indexes, queries, mutations, actions, node actions ("use node"), internal queries, internal mutations, internal actions, scheduled functions, HTTP actions, realtime subscriptions
- **Auth:** none
- **AI models:** nemochonk-nano-95b-a7b-ud-q4_k_xl on a local OpenAI-compatible endpoint (llama-swap), reached from the Convex node action through a bearer-token proxy + Cloudflare Tunnel; any OpenAI-compatible endpoint works as the deployment model, or a visitor's own (browser-held, sent per request), or no model at all (deterministic templates)
- **Started:** 2026-12-21T03:20:00Z
- **Last updated:** 2026-12-21T03:45:00Z

## Partner evidence

- **Convex:** `convex/schema.ts` — `surveys`, `catalog`, `messages` with `by_machine`, `by_created`, `by_slug`, `by_survey` indexes. `convex/surveys.ts` — `create`/`ingest` mutations, `verdict` and `context` queries that derive the three-bucket assessment against the catalog on every read, `setRole`, `setNarrative`, and a `ctx.scheduler.runAfter(0, internal.desk.explain, …)` fired on ingest. `convex/catalog.ts` — `list`, idempotent `seed`, `search` ("Google Photos" → Immich). `convex/chat.ts` — reactive message list and internal append. `convex/http.ts` — HTTP action `POST /survey` for the one-line collector. `convex/desk.ts` — `"use node"` action `ask` calling `ctx.runQuery`/`ctx.runMutation`, plus an internal action `explain`. Realtime subscriptions via `useQuery` in `src/Verdict.tsx` (verdict, chat messages, role).
- **Mastra:** `convex/desk.ts` — imports `Agent` from `@mastra/core/agent`, `createTool` from `@mastra/core/tools`, `zod`. `explain` (internal action, scheduled by the ingest mutation) writes the plain-language verdict; `ask` (action) runs the desk clerk agent with `machine_facts`, `catalog_fit` and `run_plan` tools that read the measured facts. Model is resolved from `LLM_BASE_URL`/`LLM_MODEL`/`LLM_API_KEY` (OpenAI-compatible) or the visitor's per-request model; 60 s / 75 s timeouts and a deterministic template fallback when no model answers.
- **Sentry:** `src/main.tsx` — `Sentry.init` when `VITE_SENTRY_DSN` is set, `Sentry.ErrorBoundary` around the app; `src/Verdict.tsx` — `Sentry.setContext("survey", …)` and `Sentry.captureException`; `convex/desk.ts` — `@sentry/node` `Sentry.init` when `SENTRY_DSN` is set and `captureException` on explain/ask failures. Wired in, inert until a DSN is supplied.

## Log

### 2026-12-21 - cc16e2d
Built Survey Desk end to end as a new app for Build Break. Input: a machine's `survey.json` — dropped in, pasted, picked from five real fleet surveys, or posted by the one-line collector (`public/collect.py`, read-only stdlib script from my local-first Denstead project, served at `/collect.py`; `POST /survey` is a Convex HTTP action). Convex stores the survey and derives the verdict in a reactive query: three buckets (fits / close but not a fit, quoting both sides of the gap / could not tell for prerequisites nobody measured), a role-sentence draft with owner edits saved by mutation, a dependency-ordered "what to run first" plan, and a returning-machine diff keyed on the survey's firmware UUID. Assessment rules in `convex/lib/assess.ts` keep absence as `null` (never 0/false), compare RAM against fitted capacity while displaying usable GiB, and count disks in decimal GB excluding USB sticks and SMART-failed drives. A Mastra agent in a Convex node action writes the plain-language narrative on ingest (scheduled) and answers follow-ups through `createTool` tools over the same facts — with the deployment's model, the visitor's own model (stored in the browser only, sent per request), or no model (deterministic templates in `convex/lib/template.ts`). Sentry instruments the React error boundary and the node action, inert until a DSN is set. React 19 + Vite UI deployed to Cloudflare Workers static assets at surveydesk.suchprotech.com; 28 vitest tests cover the assessment core, the template desk and the Convex functions; `scripts/screenshots.mjs` captured the five flows with no console errors. Not wired yet: Firecrawl catalog growth and the Daytona digital-twin test — no partner keys yet.
