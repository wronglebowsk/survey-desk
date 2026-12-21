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
- **Convex features:** schema, indexes, queries, mutations, actions, node actions ("use node"), internal mutations, HTTP actions, realtime subscriptions
- **Auth:** none
- **AI models:** the visitor's own OpenAI-compatible endpoint (base URL, model, API key), held in the browser and sent per request — a model is required by the action schema and the site ships none. The baseline verdict narrative is assembled in code (no model needed). Screenshots taken with nemochonk-nano-95b-a7b-ud-q4_k_xl at a local llama-swap endpoint added through the UI's Add-a-model panel
- **Started:** 2026-12-21T03:20:00Z
- **Last updated:** 2026-12-21T03:56:00Z

## Partner evidence

- **Convex:** `convex/schema.ts` — `surveys`, `catalog`, `messages` with `by_machine`, `by_created`, `by_slug`, `by_survey` indexes. `convex/surveys.ts` — `create`/`ingest` mutations (the ingest path also stores the code-drafted baseline narrative), `verdict` and `context` queries that derive the three-bucket assessment against the catalog on every read, `setRole`, and the internal `setNarrative` mutation. `convex/catalog.ts` — `list`, idempotent `seed`, `search` ("Google Photos" → Immich). `convex/chat.ts` — reactive message list and internal append. `convex/http.ts` — HTTP action `POST /survey` for the one-line collector. `convex/desk.ts` — `"use node"` actions `explain` and `ask` calling `ctx.runQuery`/`ctx.runMutation`. Realtime subscriptions via `useQuery` in `src/Verdict.tsx` (verdict, chat messages, role).
- **Mastra:** `convex/desk.ts` — imports `Agent` from `@mastra/core/agent`, `createTool` from `@mastra/core/tools`, `zod`. `explain` (action, called once by the verdict page when a visitor adds a model) redrafts the baseline narrative in prose; `ask` (action) runs the desk clerk agent with `machine_facts`, `catalog_fit` and `run_plan` tools that read the measured facts. Every call carries the visitor's own OpenAI-compatible model (base URL, model, API key) — the action's args validator requires it and there is no deployment model; 60 s / 75 s timeouts, and a failed ask reports the failure instead of falling back to a template.
- **Sentry:** `src/main.tsx` — `Sentry.init` when `VITE_SENTRY_DSN` is set, `Sentry.ErrorBoundary` around the app; `src/Verdict.tsx` — `Sentry.setContext("survey", …)` and `Sentry.captureException`; `convex/desk.ts` — `@sentry/node` `Sentry.init` when `SENTRY_DSN` is set and `captureException` on explain/ask failures. Wired in, inert until a DSN is supplied.

## Log

### 2026-12-21 - cc16e2d
Built Survey Desk end to end as a new app for Build Break. Input: a machine's `survey.json` — dropped in, pasted, picked from five real fleet surveys, or posted by the one-line collector (`public/collect.py`, read-only stdlib script from my local-first Denstead project, served at `/collect.py`; `POST /survey` is a Convex HTTP action). Convex stores the survey and derives the verdict in a reactive query: three buckets (fits / close but not a fit, quoting both sides of the gap / could not tell for prerequisites nobody measured), a role-sentence draft with owner edits saved by mutation, a dependency-ordered "what to run first" plan, and a returning-machine diff keyed on the survey's firmware UUID. Assessment rules in `convex/lib/assess.ts` keep absence as `null` (never 0/false), compare RAM against fitted capacity while displaying usable GiB, and count disks in decimal GB excluding USB sticks and SMART-failed drives. A Mastra agent in a Convex node action writes the plain-language narrative on ingest (scheduled) and answers follow-ups through `createTool` tools over the same facts — with the deployment's model, the visitor's own model (stored in the browser only, sent per request), or no model (deterministic templates in `convex/lib/template.ts`). Sentry instruments the React error boundary and the node action, inert until a DSN is set. React 19 + Vite UI deployed to Cloudflare Workers static assets at surveydesk.suchprotech.com; 28 vitest tests cover the assessment core, the template desk and the Convex functions; `scripts/screenshots.mjs` captured the five flows with no console errors. Not wired yet: Firecrawl catalog growth and the Daytona digital-twin test — no partner keys yet.

### 2026-12-21 - efe3763
Changed the model policy: the site no longer ships or uses a model. Removed the "Use the site's model" option and the deployment's LLM_* env path; the "Add a model" panel now requires a base URL and model name (any OpenAI-compatible endpoint, key optional) and keeps them only in the browser. `desk.explain` and `desk.ask` take the model per request in their args validator — a call without one is refused — and a failed ask reports the failure instead of a template answer. The baseline verdict narrative is written in code when the survey is stored (no scheduler involved); adding a model calls `desk.explain` once to redraft it in prose, and "Ask the desk" stays behind an Add-a-model button until one is added. Removed `templateAnswer`; 26 vitest tests; README, header and repo map updated; screenshots recaptured against the deployed site with a locally added model.
