# Survey Desk

**Give it a machine's hardware survey; it tells you, in plain words, what that machine can be.**

Built for [Build Break 2026](https://buildbreak.sh). Live at **https://surveydesk.suchprotech.com**

![Survey Desk home](docs/screenshots/home.png)

A survey goes in — dropped as a file, pasted, or streamed straight from a terminal into an open browser tab via Convex realtime. A verdict comes out: what the machine can run, what misses by exactly how much, what nobody measured yet, and what to run first. Tell the Mastra desk clerk what you want the machine to do and it maps your goal to the 50-service catalog, builds the machine's live stack with validated RAM/disk/core budget meters, and hands you a markdown install plan for your local agent.

## What it does

| Step | What happens |
|---|---|
| **Survey** | Drop a `survey.json`, paste JSON, run the one-line collector on Linux, macOS, or Windows (auto-opens the verdict in your listening browser tab), or try one of the 8 bundled surveys. |
| **Assess** | The verdict is computed in code against a 50-service catalog (expandable live from any docs/GitHub URL via Firecrawl) across 13 household categories, in realtime, from the survey's measured sections. |
| **Grow** | Paste any self-hosted app's docs or GitHub README on `/catalog` — Firecrawl scrapes the page, Mastra drafts its hardware minimums with source citations for human review, and saving it updates every open verdict live. |
| **Explain** | Every survey gets a baseline verdict narrative assembled in code from the measured facts. Click **Redraft with AI** (or connect your own model) and a Mastra agent redrafts it in plain prose. |
| **Stack** | Add services manually — or let the Mastra clerk build the stack from your goal. Convex validates fit and running RAM/disk/core budget transactionally, refuses what would run out with both sides of the gap, and writes a copyable markdown install plan for an agent. |
| **Ask** | *"I want a photo library and Minecraft — build my stack."* The Mastra clerk keeps conversation history and calls tools over the same measured facts: `machine_facts`, `catalog_fit`, `run_plan`, `stack_status`, and `add_to_stack`. |

### Three buckets, never two

- **Fits** — every prerequisite was measured and met.
- **Close but not a fit** — measured and not met, with both sides of the gap:
  *"needs 16 GiB RAM, this machine has 4.00 GiB"* or *"needs a NVIDIA GPU with 6 GiB VRAM for real-time speech transcription; this machine has UHD Graphics"*.
- **Could not tell** — a prerequisite was not measured. That is a missing
  reading, **not a no**. The `old-mini` specimen lights up all three buckets at
  once (39 fit, 10 miss, 1 could not tell — Sunshine, because GPU was not
  measured), and the `partial` sample lands all 50 services here.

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

![Verdict — n100 with Mastra stack builder](docs/screenshots/verdict-n100.png)

## Models: works out of the box + bring your own

The live deployment includes a **rate-limited demo model** (8 calls per survey / 80 per hour, tracked in Convex's `demoUsage` table) so visitors can try the Mastra clerk and stack builder immediately on click #1 with zero setup.

You can override it at any time with your own endpoint:

1. **Bring your own model** — click the model chip in the header to enter a public `https://` OpenAI-compatible base URL, model name, and optional API key (OpenAI, OpenRouter, vLLM, llama.cpp, Ollama behind a tunnel…).
   The key stays in `localStorage` and is sent per request to the Convex action — never written to the database.
2. **HTTPS & SSRF validation** — `validateModelBaseUrl` (`convex/lib/assess.ts`) requires `https://` and blocks loopback, private LAN, and cloud metadata hosts. For a LAN model, put `scripts/llm-proxy.mjs` behind a Cloudflare Tunnel (or similar).
3. **Deterministic core** — the model never emits a number: figures come from tool output and `assess.ts`, and every answer is stamped with the model that wrote it (`template` for the code-drafted baseline narrative).

## Partner stack

| Partner | What it does here | Evidence |
|---|---|---|
| **Convex** | Schema, indexes, reactive verdicts & live terminal-to-browser handoff (`bySession`), transactional stack budget validation (`setStack`), demo rate limiting (`demoUsage`), HTTP endpoint (`POST /survey`), `"use node"` actions | `convex/schema.ts`, `convex/surveys.ts`, `convex/usage.ts`, `convex/chat.ts`, `convex/catalog.ts`, `convex/http.ts`, `convex/config.ts` |
| **Firecrawl** | Live catalog growth from any docs or GitHub URL (`firecrawl` Node SDK `/v2/scrape`, works keyless or with `FIRECRAWL_API_KEY`) → Mastra extraction → human-reviewed save into Convex (`origin: "firecrawl"`) that updates verdicts in realtime | `convex/firecrawl.ts`, `convex/catalog.ts`, `src/Catalog.tsx` |
| **Mastra** | Agent runtime + 5 clerk tools (`machine_facts`, `catalog_fit`, `run_plan`, `stack_status`, `add_to_stack`) for narrative redrafts and multi-turn goal-to-stack planning, plus structured extraction from Firecrawl markdown | `convex/desk.ts`, `convex/firecrawl.ts` (`@mastra/core/agent`, `@mastra/core/tools`, `@mastra/observability`, `createTool`, zod schemas) |
| **Revyl** | Cloud browser E2E verification (`build tooling` / CI) — intent-level YAML tests for the 3-bucket verdict + Mastra stack builder and Firecrawl catalog flow, `@revyl/verify` TypeScript script, and GitHub Actions workflow | `.revyl/config.yaml`, `.revyl/tests/verdict-stack.yaml`, `.revyl/tests/catalog-firecrawl.yaml`, `verify/smoke.ts`, `.github/workflows/revyl.yml` |
| **Sentry** | Live error monitoring, React 19 error hooks + ErrorBoundary, Browser Tracing, Session Replay, Vite source maps (`@sentry/bundler-plugins`), structured logs & metrics, and Mastra AI Agent Tracing (`SentryMastraExporter` + `@mastra/observability`) | `src/instrument.ts`, `src/main.tsx`, `src/Verdict.tsx`, `src/Catalog.tsx`, `vite.config.ts`, `convex/desk.ts`, `convex/firecrawl.ts` |

Convex features used: schema, indexes, queries, mutations, internal mutations, actions,
`"use node"` actions, HTTP actions, realtime subscriptions.

## Run it locally

```bash
git clone https://github.com/wronglebowsk/survey-desk
cd survey-desk
npm install

# Convex: creates or selects a dev deployment and writes .env.local
npx convex dev --once --typecheck enable
npx convex run catalog:seed

# Optional: configure a deployment demo model (or bring your own in the UI)
npx convex env set LLM_BASE_URL https://<your-endpoint>/v1
npx convex env set LLM_MODEL <model-id>
npx convex env set LLM_API_KEY <token>

# Frontend
npm run dev
```

For a LAN model, run
`TARGET_URL=http://192.168.1.12:8080 PROXY_TOKEN=<token> PORT=8901 node scripts/llm-proxy.mjs`
behind a tunnel and point `LLM_BASE_URL` (or the header panel) at the tunnel's `https://.../v1` URL.

### Tests

```bash
npm test                                   # 58 tests: assessment core, catalog, Firecrawl save, samples, Convex functions
npm run verify:revyl                       # live cloud-browser E2E via @revyl/verify (requires revyl auth or REVYL_API_KEY)
npx tsc -b                                 # frontend types
npx convex dev --once --typecheck enable   # convex function types
```

## Deploy

```bash
# 1. Convex production deployment + env
npx convex deploy --typecheck enable --yes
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
| `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | Convex deployment | optional rate-limited demo model (visitors can always override with BYO) |
| `VITE_CONVEX_URL`, `VITE_CONVEX_SITE_URL` | Vite build | Convex client + HTTP actions endpoints |
| `VITE_SENTRY_DSN`, `SENTRY_DSN` | Vite build / Convex | live Sentry DSNs (frontend React project + backend `node-mastra` project) |
| `VITE_SENTRY_RELEASE`, `SENTRY_RELEASE`, `SENTRY_AUTH_TOKEN` | Vite build / Convex | release tagging and automatic hidden source-map uploads via `@sentry/bundler-plugins/vite` |
| `FIRECRAWL_API_KEY` | Convex deployment | optional Firecrawl API key for higher rate limits (works keyless by default) |
| `REVYL_API_KEY` | GitHub Actions / local CI | Revyl CLI + `@revyl/verify` auth for PR E2E checks (`.github/workflows/revyl.yml`) |
| `TARGET_URL`, `PROXY_TOKEN`, `PORT` | `scripts/llm-proxy.mjs` | bearer-token gate in front of a LAN model |

## One-line survey from any machine (Linux, macOS, or Windows)

**Linux / macOS:**

```bash
curl -fsSL https://surveydesk.suchprotech.com/collect.py \
  | python3 - --stdout \
  | curl -fsS -X POST -H 'content-type: application/json' --data-binary @- \
      https://tangible-nightingale-848.convex.site/survey
```

**Windows (PowerShell, no admin needed):**

```powershell
$s = (irm https://surveydesk.suchprotech.com/collect.py | python - --stdout) | Out-String
irm -Method Post -ContentType 'application/json' -Body $s 'https://tangible-nightingale-848.convex.site/survey'
```

Returns `{"id": "...", "url": "https://surveydesk.suchprotech.com/s/..."}` — and when copied from the Home page (which appends `?session=<token>`), your open browser tab automatically navigates straight to the verdict via Convex's `surveys.bySession` realtime query.

The collector is stdlib-only and read-only by construction — on Linux it reads `/proc`, `lsblk`, `lspci`, `dmidecode`, `smartctl`; on macOS it reads `sysctl`, `system_profiler`, `diskutil`, `ifconfig`, `networksetup`; on Windows it reads PowerShell CIM (`Win32_*`, `Get-PhysicalDisk`/`Get-Partition`, `Get-NetAdapter`), `tpmtool`, and the Secure Boot registry state — and writes nothing but stdout.

## Repo map

```
convex/
  schema.ts        surveys (by_created, by_session), catalog (by_slug), messages, demoUsage
  lib/assess.ts    assessment core (three buckets, GPU matching, stack budget/closure, URL validation)
  lib/template.ts  baseline verdict narrative assembled in code from measured facts
  surveys.ts       create/ingest, bySession (live handoff), verdict, context, setStack, setNarrative
  usage.ts         per-survey + hourly rate limiter for the built-in demo model
  catalog.ts       list, internal seed (50 entries), lexical search, addFromFirecrawl
  catalogData.ts   50 seed catalog entries across 13 categories (requirements, gpuNeeds, replaces, depends, requires)
  firecrawl.ts     "use node": Firecrawl scrape + Mastra catalog-entry extraction for human review
  desk.ts          "use node": Mastra explain + multi-turn ask with 5 tools (incl. add_to_stack)
  chat.ts          message list + append
  config.ts        what this deployment has switched on (names only, never keys)
  http.ts          POST /survey (?session=), GET /health
src/
  instrument.ts, main.tsx, App.tsx, Home.tsx, Verdict.tsx, Catalog.tsx, ModelPanel.tsx, router.tsx, model.ts
public/
  collect.py       multi-OS read-only survey collector (Linux, macOS, Windows; from Denstead, MIT)
  samples/         6 real fleet surveys (Linux, macOS, Windows) + old-mini (all 3 buckets) + partial
scripts/
  llm-proxy.mjs    bearer-token gate for a LAN model
  screenshots.mjs  Playwright capture + live handoff & Mastra stack-builder verification
.revyl/
  config.yaml      Revyl Web preview profile (Survey Desk)
  tests/           YAML E2E tests (verdict-stack.yaml, catalog-firecrawl.yaml)
verify/
  smoke.ts         @revyl/verify cloud-browser verification script
.github/workflows/
  revyl.yml        PR CI workflow running Revyl smoke-tests
tests/             58 vitest tests (assessment core, catalog, Firecrawl save, real samples, Convex functions)
```

## Attribution

The Linux survey collector base (`public/collect.py`), the initial 13 catalog entries, and the assessment rules are ported from **Denstead** — my own local-first homelab project (MIT, Python/Hermes). Survey Desk is a new, separate, cloud-native app built for Build Break: TypeScript on Convex, a React 19 web UI, a Mastra stack-building agent, live terminal-to-browser handoff, macOS/Windows collector branches, GPU VRAM/vendor rules, and a 50-service hosted catalog.

## Planned next (Week 2+)

- **Daytona** "digital twin": create a sandbox sized to the surveyed machine's CPU/RAM/disk and dry-run the stack install plan.
- **Supermemory** fleet memory: coordinate stacks across multiple surveyed machines in a homelab.

Screenshots: `docs/screenshots/` (including `verdict-old-mini.png` for all three buckets and `verdict-ask.png` for live Mastra stack building).
