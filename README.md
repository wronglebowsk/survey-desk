# Survey Desk

**Give it a machine's hardware survey; it tells you, in plain words, what that machine can be.**

Built for [Build Break 2026](https://buildbreak.sh). Live at **https://surveydesk.suchprotech.com**

![Survey Desk home](docs/screenshots/home.png)

A survey goes in. A verdict comes out: what the machine can run, what misses by
exactly how much, what nobody measured yet, a role sentence it could have, and
what to run first. Then you can ask it questions — and the answers come from the
same measured facts, never from a guess.

## What it does

| Step | What happens |
|---|---|
| **Survey** | Drop a `survey.json` (the file a survey stick writes, or the output of the one-line collector), paste JSON, or click one of five real surveys from my own fleet. |
| **Assess** | The verdict is computed in code against a 13-app catalog, in realtime, from the survey's measured sections. |
| **Explain** | A Mastra agent writes the plain-language verdict and drafts a role sentence — when a model is connected. With no model, measured templates do the same job. |
| **Decide** | The owner edits and saves the role sentence. A returning machine (same firmware UUID/serial) shows what changed since last time. |
| **Ask** | "Can it run Immich?" "What should I run first?" The Mastra clerk answers through tools over the same facts: `machine_facts`, `catalog_fit`, `run_plan`. |

### Three buckets, never two

- **Fits** — every prerequisite was measured and met.
- **Close but not a fit** — measured and not met, with both sides of the gap:
  *"needs 4 GiB RAM, this machine has 2.00 GiB"*.
- **Could not tell** — a prerequisite was not measured. That is a missing
  reading, **not a no**. A survey that read almost nothing (the bundled
  `m1-mini` sample) lands all 13 apps here instead of claiming any of them fail.

The rules behind that live in `convex/lib/assess.ts` (ported from my local-first
project Denstead):

- absent sections / errored reads are `null`, never `0` or `false`;
- RAM requirements compare against fitted capacity (firmware, or usable + a
  recorded shortage margin), while the display leads with usable GiB;
- disks are decimal GB as sold, excluding USB sticks and SMART-failed drives;
- `describe()` and `requirement()` label every number and print unmeasured
  values as `not measured`.

![Verdict — n100](docs/screenshots/verdict-n100.png)

## Bring your own model (no LLM account required)

The contest rules require Convex and a partner — they do not require a model
provider. Survey Desk treats the model as optional in three ways:

1. **The site's model** — anything OpenAI-compatible configured on the Convex
   deployment: `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`. The demo deployment
   points at my local strata box (`nemochonk-nano-95b-a7b-ud-q4_k_xl` at
   llama-swap) through a bearer-token proxy and a Cloudflare Tunnel
   (`scripts/llm-proxy.mjs`). If that endpoint is down, the desk degrades to
   templates mid-request.
2. **Bring your own** — the model chip in the header lets a visitor enter their
   own base URL, model and key. The key stays in `localStorage` and is sent with
   each question to the Convex action for that one request; it is never stored.
3. **No model** — deterministic templates assembled from the measured facts
   (`convex/lib/template.ts`). Every verdict, bucket, role example and plan is
   complete with no model at all.

The model never emits a number: figures come from tool output / the assessment,
and each answer is stamped with the model that wrote it (`template` when none).

## Partner stack

| Partner | What it does here | Evidence |
|---|---|---|
| **Convex** | Schema, reactive verdicts, scheduled narrative, HTTP endpoint, node actions | `convex/schema.ts`, `convex/surveys.ts`, `convex/chat.ts`, `convex/catalog.ts`, `convex/http.ts` |
| **Mastra** | Agent runtime + tools for the verdict narrative and the desk clerk | `convex/desk.ts` (`@mastra/core/agent`, `@mastra/core/tools`, `createTool`, zod schemas) |
| **Sentry** | React error boundary / context / spans and node-action exception capture — **inert until a DSN is set** | `src/main.tsx`, `src/Verdict.tsx`, `convex/desk.ts` |

Convex features used: schema, indexes, queries, mutations, actions,
`"use node"` actions, internal queries/mutations/actions, scheduled functions
(`ctx.scheduler.runAfter`), HTTP actions, realtime subscriptions.

## Run it locally

```bash
git clone https://github.com/wronglebowsk/survey-desk
cd survey-desk
npm install

# Convex: this creates or selects a dev deployment and writes .env.local
npx convex dev --once
npx convex run catalog:seed

# Frontend
npm run dev
```

Optional — a model for the agent (any OpenAI-compatible endpoint, no auth needed
for a local llama.cpp / Ollama / LM Studio):

```bash
npx convex env set LLM_BASE_URL http://127.0.0.1:11434/v1
npx convex env set LLM_MODEL qwen3:8b
npx convex env set LLM_API_KEY local
```

Without those, the desk answers from templates.

### Tests

```bash
npm test          # 28 tests: assessment core, template desk, Convex functions
npx tsc -b        # frontend types
npx convex dev --once --typecheck enable   # convex function types
```

## Deploy

```bash
# 1. Convex production deployment + env
npx convex deploy --typecheck enable
npx convex env set --prod APP_URL https://surveydesk.suchprotech.com
npx convex env set --prod LLM_BASE_URL https://llm.suchprotech.com/v1
npx convex env set --prod LLM_MODEL nemochonk-nano-95b-a7b-ud-q4_k_xl
npx convex env set --prod LLM_API_KEY <proxy-token>
npx convex run --prod catalog:seed

# 2. Frontend → Cloudflare Workers static assets (wrangler.jsonc)
VITE_CONVEX_URL=https://<prod>.convex.cloud \
VITE_CONVEX_SITE_URL=https://<prod>.convex.site \
  npm run build
npx wrangler deploy
```

### Environment variables

| Name | Where | Purpose |
|---|---|---|
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Convex deployment | the site's default OpenAI-compatible model |
| `APP_URL` | Convex deployment | base URL returned by the one-liner endpoint |
| `VITE_CONVEX_URL`, `VITE_CONVEX_SITE_URL` | Vite build | Convex client + HTTP actions endpoints |
| `VITE_SENTRY_DSN`, `SENTRY_DSN` | Vite build / Convex | enable Sentry (off when unset) |
| `TARGET_URL`, `PROXY_TOKEN`, `PORT` | `scripts/llm-proxy.mjs` | bearer-token gate in front of a LAN model |

## One-line survey from any Linux box

```bash
curl -fsSL https://surveydesk.suchprotech.com/collect.py \
  | python3 - --stdout \
  | curl -fsS -X POST -H 'content-type: application/json' --data-binary @- \
      https://tangible-nightingale-848.convex.site/survey
```

Returns `{"id": "...", "url": "https://surveydesk.suchprotech.com/s/..."}`.
The collector is stdlib-only and read-only by construction — it reads `/proc`,
`lsblk`, `lspci`, `dmidecode`, `smartctl` and writes nothing but stdout.

## Repo map

```
convex/
  schema.ts        surveys, catalog, messages
  lib/assess.ts    assessment core (three buckets, units, evidence rules)
  lib/template.ts  deterministic narrative/answers when no model is connected
  surveys.ts       create/ingest, verdict, context, setRole, setNarrative
  catalog.ts       list, seed (13 entries), lexical search ("Google Photos" → Immich)
  catalogData.ts   13 catalog entries (requirements, replaces, depends, requires)
  desk.ts          "use node": Mastra explain + ask (tools, timeout, fallback, Sentry)
  chat.ts          message list + append
  config.ts        what this deployment has (names only, never keys)
  http.ts          POST /survey, GET /health
src/
  App.tsx, Home.tsx, Verdict.tsx, Catalog.tsx, ModelPanel.tsx, router.tsx, model.ts
public/
  collect.py       survey collector (from Denstead, MIT)
  samples/         five real surveys from my fleet
scripts/
  llm-proxy.mjs    bearer-token gate for a LAN model
  screenshots.mjs  Playwright capture of the flows
tests/             vitest: assessment, templates, convex-test functions
```

## Attribution

The survey collector (`public/collect.py`), the catalog data and the assessment
rules are ported from **Denstead** — my own local-first homelab project (MIT,
Python/Hermes). Survey Desk is a new, separate, cloud-native app: TypeScript on
Convex, a web UI, an agent, and a hosted catalog. The collector is reused as-is.

## What is not here yet

- **Firecrawl** catalog growth ("paste a docs URL → draft catalog entry") — planned; no key yet.
- **Daytona** "digital twin": create a sandbox sized like the surveyed machine and test the plan — planned; no key yet.
- **AssemblyAI** voice role drafting, **Supermemory** fleet memory, **WorkOS** shared custody — discussed, not built.

Screenshots: `docs/screenshots/`.
