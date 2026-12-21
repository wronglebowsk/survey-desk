# Survey Desk

**Give it a machine's hardware survey; it tells you, in plain words, what that machine can be.**

Built for [Build Break 2026](https://buildbreak.sh). Live at **https://surveydesk.suchprotech.com**

![Survey Desk home](docs/screenshots/home.png)

A survey goes in. A verdict comes out: what the machine can run, what misses by
exactly how much, what nobody measured yet, and what to run first. Then you tell
it what you want — or ask for suggestions — and the answers come from the same
measured facts, never from a guess. Add services to the machine and the desk
keeps a running RAM/disk/core budget, refuses what would run out, and hands you
a markdown install plan for an agent.

## What it does

| Step | What happens |
|---|---|
| **Survey** | Drop a `survey.json` (the file a survey stick writes, or the output of the one-line collector), paste JSON, or click one of the real fleet surveys. |
| **Assess** | The verdict is computed in code against a 44-service catalog across 13 household categories, in realtime, from the survey's measured sections. |
| **Explain** | Every survey gets a baseline verdict narrative assembled in code from the measured facts. Add a model (your own) and a Mastra agent redrafts it in plain prose. |
| **Stack** | Add services to the machine — the desk keeps the running budget (RAM, disk, largest core ask), refuses an addition that would run out with the reason, and writes a markdown install plan (order, needs, dependencies, upstream links, budget) to hand to an agent. |
| **Ask** | "Can it run Immich?" "What should I run first?" After you add a model, the Mastra clerk answers through tools over the same facts: `machine_facts`, `catalog_fit`, `run_plan`. |

### Three buckets, never two

- **Fits** — every prerequisite was measured and met.
- **Close but not a fit** — measured and not met, with both sides of the gap:
  *"needs 4 GiB RAM, this machine has 2.00 GiB"*.
- **Could not tell** — a prerequisite was not measured. That is a missing
  reading, **not a no**. A survey that read almost nothing (the bundled
  `partial` sample) lands all 44 services here instead of claiming any of them fail.

The rules behind that live in `convex/lib/assess.ts` (ported from my local-first
project Denstead):

- absent sections / errored reads are `null`, never `0` or `false`;
- RAM requirements compare against fitted capacity (firmware, or usable + a
  recorded shortage margin), while the display leads with usable GiB;
- disks are decimal GB as sold, excluding USB sticks and SMART-failed drives;
- GPUs are read by model (vendor, dedicated VRAM where measurable, core count on
  Apple, integrated vs discrete); entries with `gpuNeeds` get a code-composed
  note — *"LLM inference on NVIDIA GeForce RTX 5070 Ti (15.9 GiB)"* or
  *"no NVIDIA / AMD / APPLE GPU for LLM inference — runs on CPU"* — and a
  `required` GPU whose vendor/VRAM does not match becomes a miss that names both
  sides;
- `describe()` and `requirement()` label every number and print unmeasured
  values as `not measured`.

![Verdict — n100](docs/screenshots/verdict-n100.png)

## Bring your own model — a model is required

Survey Desk does not ship a model, and there is no "use the site's model"
option. The verdict (buckets, role examples, plan) and the baseline narrative
are computed in code; the agent — the model-drafted verdict and "Ask the desk" —
requires a model the visitor adds.

1. **Add a model** — the model chip in the header ("add a model") opens the
   panel: base URL, model name, API key (optional). Any OpenAI-compatible
   endpoint works (OpenAI, OpenRouter, vLLM, llama.cpp, Ollama, LM Studio…).
   The key stays in `localStorage` and is sent with each request to the Convex
   action for that one call; it is never stored in the database.
2. **Reachable from the cloud** — the Convex action calls your endpoint from
   Convex's cloud, so the endpoint must be reachable from the public internet.
   A LAN model needs a tunnel in front of it: `scripts/llm-proxy.mjs` adds a
   bearer-token gate, and a Cloudflare Tunnel (or similar) exposes it.
3. **Before a model is added** — the verdict page still shows everything
   computed in code: the three buckets, the plan, role examples, and the
   baseline narrative (stamped `code draft`). "Ask the desk" is gated behind
   an "Add a model" button, and adding one triggers `desk.explain` once to
   redraft the narrative in prose.

The model never emits a number: figures come from tool output / the assessment,
and each answer is stamped with the model that wrote it (`template` for the
code-drafted baseline narrative).

## Partner stack

| Partner | What it does here | Evidence |
|---|---|---|
| **Convex** | Schema, reactive verdicts, HTTP endpoint, node actions | `convex/schema.ts`, `convex/surveys.ts`, `convex/chat.ts`, `convex/catalog.ts`, `convex/http.ts` |
| **Mastra** | Agent runtime + tools for the verdict narrative and the desk clerk | `convex/desk.ts` (`@mastra/core/agent`, `@mastra/core/tools`, `createTool`, zod schemas) |
| **Sentry** | React error boundary / context / spans and node-action exception capture — **inert until a DSN is set** | `src/main.tsx`, `src/Verdict.tsx`, `convex/desk.ts` |

Convex features used: schema, indexes, queries, mutations, actions,
`"use node"` actions, internal queries/mutations, HTTP actions, realtime
subscriptions.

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

There is no server-side model to configure. Open the app, click **add a model**
in the header, and enter an OpenAI-compatible endpoint. For a LAN model, run
`TARGET_URL=http://192.168.1.12:8080 PROXY_TOKEN=<token> PORT=8901 node scripts/llm-proxy.mjs`
behind a tunnel and use the tunnel URL as the base URL.

### Tests

```bash
npm test          # 26 tests: assessment core, baseline narrative, Convex functions
npx tsc -b        # frontend types
npx convex dev --once --typecheck enable   # convex function types
```

## Deploy

```bash
# 1. Convex production deployment + env
npx convex deploy --typecheck enable
npx convex env set --prod APP_URL https://surveydesk.suchprotech.com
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
The collector is stdlib-only and read-only by construction — on Linux it reads
`/proc`, `lsblk`, `lspci`, `dmidecode`, `smartctl`; on macOS it reads `sysctl`,
`system_profiler`, `diskutil`, `ifconfig`, `networksetup`; on Windows it reads
PowerShell CIM (`Win32_*`, `Get-PhysicalDisk`/`Get-Partition`, `Get-NetAdapter`),
`tpmtool` and the Secure Boot registry state (no admin needed) — and writes
nothing but stdout.

## Repo map

```
convex/
  schema.ts        surveys, catalog, messages
  lib/assess.ts    assessment core (three buckets, units, evidence rules)
  lib/template.ts  baseline verdict narrative assembled in code from measured facts
  surveys.ts       create/ingest (stores baseline narrative), verdict, context, setStack, setRole, setNarrative
  catalog.ts       list, seed (44 entries), lexical search ("Google Photos" → Immich)
  catalogData.ts   44 catalog entries (requirements, replaces, depends, requires)
  desk.ts          "use node": Mastra explain (redraft narrative) + ask (tools, timeouts); model required per request
  chat.ts          message list + append
  config.ts        what this deployment has (names only, never keys)
  http.ts          POST /survey, GET /health
src/
  App.tsx, Home.tsx, Verdict.tsx, Catalog.tsx, ModelPanel.tsx, router.tsx, model.ts
public/
  collect.py       survey collector (from Denstead, MIT)
  samples/         six real machine surveys (Linux, macOS, Windows) and a partial (could-not-tell) sample
scripts/
  llm-proxy.mjs    bearer-token gate for a LAN model
  screenshots.mjs  Playwright capture of the flows
tests/             vitest: assessment, baseline narrative, convex-test functions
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
