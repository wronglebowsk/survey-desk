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
  const first = await t.mutation(api.catalog.seed, {});
  expect(first.added).toBe(CATALOG_SEED.length);
  const second = await t.mutation(api.catalog.seed, {});
  expect(second.added).toBe(0);
  expect(second.updated).toBe(CATALOG_SEED.length);
  const list = await t.query(api.catalog.list, {});
  expect(list).toHaveLength(CATALOG_SEED.length);
});

test("create stores a survey and the verdict derives three buckets", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(api.catalog.seed, {});
  const created = await t.mutation(api.surveys.create, {
    raw: tinySurvey(1.8 * 1024 ** 3),
    source: "paste",
    label: "tiny box",
  });
  expect(created.returning).toBe(false);

  const v = await t.query(api.surveys.verdict, { id: created.id });
  expect(v).not.toBeNull();
  expect(v!.label).toBe("tiny box");
  expect(v!.describe).toContain("RAM 1.8 GiB usable");
  // 2 cores / 32 GB / 1.8 GiB: small apps fit, 4 GiB apps miss, none unknown
  expect(v!.counts.catalog).toBe(CATALOG_SEED.length);
  expect(v!.counts.fits).toBeGreaterThan(0);
  expect(v!.counts.misses).toBeGreaterThan(0);
  expect(v!.counts.unknown).toBe(0);
  const immich = v!.misses.find((m) => m.slug === "immich");
  expect(immich?.why[0]).toContain("needs 4 GiB RAM");
  // The baseline narrative is written in code when the survey is stored —
  // no model is needed and no scheduler is involved.
  expect(v!.narrativeBy).toBe("template");
  expect(v!.narrative).toContain("catalog apps fit");
});

test("the same machine twice is reported as returning, with the earlier survey attached", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(api.catalog.seed, {});
  const a = await t.mutation(api.surveys.create, { raw: tinySurvey(1.8 * 1024 ** 3), source: "paste" });
  const b = await t.mutation(api.surveys.create, { raw: tinySurvey(1.8 * 1024 ** 3), source: "paste" });
  expect(b.returning).toBe(true);
  const v = await t.query(api.surveys.verdict, { id: b.id });
  expect(v!.previous).not.toBeNull();
  expect(v!.previous!.id).toBe(a.id);
});

test("a survey that measured nothing lands in the could-not-tell bucket, not misses", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(api.catalog.seed, {});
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

test("setRole saves the owner's role sentence", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(api.catalog.seed, {});
  const created = await t.mutation(api.surveys.create, { raw: tinySurvey(1.8 * 1024 ** 3), source: "paste" });
  await t.mutation(api.surveys.setRole, { id: created.id, role: "  DNS for the whole house.  " });
  const v = await t.query(api.surveys.verdict, { id: created.id });
  expect(v!.role).toBe("DNS for the whole house.");
});

test("chat messages append and list per survey", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(api.catalog.seed, {});
  const created = await t.mutation(api.surveys.create, { raw: tinySurvey(1.8 * 1024 ** 3), source: "paste" });
  await t.mutation(internal.chat.append, { surveyId: created.id, role: "user", text: "Can it run Immich?" });
  await t.mutation(internal.chat.append, { surveyId: created.id, role: "assistant", text: "No — 4 GiB needed.", model: "template" });
  const msgs = await t.query(api.chat.list, { surveyId: created.id });
  expect(msgs.map((m) => m.role)).toEqual(["user", "assistant"]);
  expect(msgs[1].model).toBe("template");
});

test("catalog search finds an app by what it replaces", async () => {
  const t = convexTest(schema, modules);
  await t.mutation(api.catalog.seed, {});
  const hits = await t.query(api.catalog.search, { q: "Google Photos" });
  expect(hits[0].slug).toBe("immich");
});
