import { convexTest } from "convex-test";
import { expect, test } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import { CATALOG_SEED } from "../convex/catalogData";

const modules = import.meta.glob("../convex/**/*.*s");

function tinySurvey(ramBytes: number) {
  return {
    schema_version: 1,
    identity: { uuid: "test-uuid-1", product: "Test Box" },
    compute: {
      cpu: { model: "Test CPU", cores: 2, threads: 4, virt: [] },
      memory: { total_bytes: ramBytes, physical_bytes: null },
    },
    storage: {
      devices: [
        { name: "sda", size_bytes: 32_000_000_000, transport: "sata", smart: { health: "PASSED" } },
      ],
    },
    network: { interfaces: [] },
    gpu: { igpu: [], dgpu: [], note: "lspci unavailable" },
    firmware: { mode: "uefi" },
    sensors: {},
    errors: [],
  };
}

test("seed is idempotent and fills the catalog", async () => {
  const t = convexTest(schema, modules);
  const first = await t.mutation(internal.catalog.seed, {});
  expect(first.added).toBe(CATALOG_SEED.length);
  const second = await t.mutation(internal.catalog.seed, {});
  expect(second.added).toBe(0);
  expect(second.updated).toBe(CATALOG_SEED.length);
  const list = await t.query(api.catalog.list, {});
  expect(list).toHaveLength(CATALOG_SEED.length);
});

test("create stores a survey and the verdict derives three buckets", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.catalog.seed, {});
  const created = await t.mutation(api.surveys.create, {
    raw: tinySurvey(1.8 * 1024 ** 3),
    source: "paste",
    label: "tiny box",
  });

  const v = await t.query(api.surveys.verdict, { id: created.id });
  expect(v).not.toBeNull();
  expect(v!.label).toBe("tiny box");
  expect(v!.describe).toContain("RAM 1.8 GiB usable");
  // 2 cores / 32 GB / 1.8 GiB (2.8 GiB capacity) + unread GPU: small apps fit, 4 GiB apps miss, Sunshine is unknown
  expect(v!.counts.catalog).toBe(CATALOG_SEED.length);
  expect(v!.counts.fits).toBeGreaterThan(0);
  expect(v!.counts.misses).toBeGreaterThan(0);
  expect(v!.counts.unknown).toBe(1);
  const immich = v!.misses.find((m) => m.slug === "immich");
  expect(immich?.why[0]).toContain("needs 4 GiB RAM");
  // The baseline narrative is written in code when the survey is stored —
  // no model is needed and no scheduler is involved.
  expect(v!.narrativeBy).toBe("template");
  expect(v!.narrative).toContain("catalog apps fit");
});

test("a survey that measured nothing lands in the could-not-tell bucket, not misses", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.catalog.seed, {});
  const raw = {
    schema_version: 1,
    identity: {},
    compute: { cpu: { model: "arm64", cores: null, threads: null, virt: [] }, memory: { total_bytes: null, physical_bytes: null } },
    storage: { devices: [], note: "lsblk unavailable" },
    network: { interfaces: [], note: "ip tool unavailable" },
    gpu: { igpu: [], dgpu: [], note: "lspci unavailable" },
    firmware: { mode: "legacy/bios" },
    sensors: {},
    errors: [],
  };
  const created = await t.mutation(api.surveys.create, { raw, source: "demo" });
  const v = await t.query(api.surveys.verdict, { id: created.id });
  expect(v!.counts.fits).toBe(0);
  expect(v!.counts.misses).toBe(0);
  expect(v!.counts.unknown).toBe(CATALOG_SEED.length);
  expect(v!.unmeasured).toEqual(["RAM", "disk", "cores", "GPU"]);
});

test("a bad schema_version is refused with a readable error", async () => {
  const t = convexTest(schema, modules);
  await expect(
    t.mutation(api.surveys.create, { raw: { schema_version: 2 }, source: "paste" }),
  ).rejects.toThrow(/schema_version/);
});

test("bySession hands off a collector survey straight to a waiting browser", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.catalog.seed, {});
  const token = "deadbeef12345678";
  expect(await t.query(api.surveys.bySession, { token })).toBeNull();
  const id = await t.mutation(internal.surveys.ingest, {
    raw: tinySurvey(1.8 * 1024 ** 3),
    source: "collector",
    sessionToken: token,
  });
  expect(await t.query(api.surveys.bySession, { token })).toEqual({ id });
});

test("demo model usage is rate-limited per survey", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.catalog.seed, {});
  const created = await t.mutation(api.surveys.create, { raw: tinySurvey(1.8 * 1024 ** 3), source: "paste" });
  for (let i = 0; i < 8; i++) {
    const r = await t.mutation(internal.usage.checkAndRecordDemoCall, { surveyId: created.id, kind: "ask" });
    expect(r.allowed).toBe(true);
  }
  const blocked = await t.mutation(internal.usage.checkAndRecordDemoCall, { surveyId: created.id, kind: "ask" });
  expect(blocked.allowed).toBe(false);
  expect(blocked.reason).toContain("built-in demo calls");
});

test("chat messages append and list per survey", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.catalog.seed, {});
  const created = await t.mutation(api.surveys.create, { raw: tinySurvey(1.8 * 1024 ** 3), source: "paste" });
  await t.mutation(internal.chat.append, { surveyId: created.id, role: "user", text: "Can it run Immich?" });
  await t.mutation(internal.chat.append, { surveyId: created.id, role: "assistant", text: "No — 4 GiB needed.", model: "template" });
  const msgs = await t.query(api.chat.list, { surveyId: created.id });
  expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
  expect(msgs[1].model).toBe("template");
});

test("catalog search finds an app by what it replaces", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.catalog.seed, {});
  const hits = await t.query(api.catalog.search, { q: "Google Photos" });
  expect(hits[0].slug).toBe("immich");
});

test("setStack stores the validated stack, updates desk context, and refuses over-budget additions", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(internal.catalog.seed, {});
  const created = await t.mutation(api.surveys.create, { raw: tinySurvey(1.8 * 1024 ** 3), source: "paste" });

  const ok = await t.mutation(api.surveys.setStack, { id: created.id, stack: ["caddy"] });
  expect(ok.ok).toBe(true);
  const v = await t.query(api.surveys.verdict, { id: created.id });
  expect(v!.stack).toEqual(["caddy"]);
  expect(v!.agentPlan).toContain("# Survey Desk install plan");
  expect(v!.budget.ramUsedGb).toBe(0.25);

  const dctx = await t.query(api.surveys.context, { id: created.id });
  expect(dctx!.stack).toEqual(["caddy"]);
  expect(dctx!.budget?.ramUsedGb).toBe(0.25);

  // a catalog app that does not fit this tiny box is refused
  const notFit = await t.mutation(api.surveys.setStack, { id: created.id, stack: ["caddy", "ollama"] });
  expect(notFit.ok).toBe(false);

  // fitting entries, accumulated until the measured RAM would run out
  const seedBySlug = new Map(CATALOG_SEED.map((e) => [e.slug, e]));
  const acc: string[] = [];
  let ram = 0;
  for (const f of v!.fits) {
    acc.push(f.slug);
    ram += seedBySlug.get(f.slug)?.ramMinGb ?? 0;
    if (ram > 2.8) break;
  }
  const over = await t.mutation(api.surveys.setStack, { id: created.id, stack: acc });
  expect(over.ok).toBe(false);
  expect(over.error).toContain("RAM would reach");
  const still = await t.query(api.surveys.verdict, { id: created.id });
  expect(still!.stack).toEqual(["caddy"]);
});
