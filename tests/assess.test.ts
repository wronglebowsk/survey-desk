import { describe, expect, test } from "vitest";
import {
  GIB,
  GB,
  assess,
  buildPlan,
  describe as describeSpec,
  examples,
  gpuShortName,
  machine,
  planStory,
  prettySlug,
  requirement,
  stackBudget,
  stackClosure,
  stackFits,
  stackPlanText,
  unmeasured,
  unreadSections,
  validateModelBaseUrl,
  type CatalogEntry,
} from "../convex/lib/assess";
import { templateNarrative, type DeskContext } from "../convex/lib/template";

const CATALOG: CatalogEntry[] = [
  {
    slug: "proxy",
    name: "Proxy",
    kind: "service",
    url: "https://example.test/proxy",
    summary: "A reverse proxy.",
    ramMinGb: 0.25,
    diskGb: 2,
    cores: 1,
    gpu: "none",
    depends: [],
    requires: [],
    replaces: ["a paid tunnel"],
    roleExamples: ["One front door for the web apps on this box."],
  },
  {
    slug: "tiny",
    name: "Tiny",
    kind: "service",
    url: "https://example.test/tiny",
    summary: "A tiny service.",
    ramMinGb: 0.5,
    diskGb: 4,
    cores: 1,
    gpu: "none",
    depends: [],
    requires: [],
    replaces: ["a DNS subscription"],
    roleExamples: ["DNS for the whole house."],
  },
  {
    slug: "photos",
    name: "Photos",
    kind: "service",
    url: "https://example.test/photos",
    summary: "A photo library.",
    ramMinGb: 4,
    diskGb: 50,
    cores: 2,
    gpu: "optional",
    depends: ["proxy"],
    requires: ["postgres", "redis"],
    replaces: ["Google Photos"],
    roleExamples: ["Photo library for the family phones."],
  },
  {
    slug: "gpubox",
    name: "GpuBox",
    kind: "service",
    url: "https://example.test/gpu",
    summary: "Needs a GPU.",
    ramMinGb: 1,
    diskGb: 10,
    cores: 1,
    gpu: "required",
    depends: [],
    requires: [],
    replaces: [],
    roleExamples: [],
  },
];

function survey(opts: {
  ramBytes?: number | null;
  physBytes?: number | null;
  cores?: number | null;
  devices?: Array<Record<string, unknown>>;
  storageNote?: string;
  gpu?: Record<string, unknown>;
  dropGroup?: "compute" | "storage" | "gpu" | "firmware" | "network";
  errors?: Array<{ section: string; error: string }>;
}) {
  const s: Record<string, any> = {
    schema_version: 1,
    identity: { product: "Test Box" },
    compute: {
      cpu: { model: "Test CPU", cores: opts.cores === undefined ? 4 : opts.cores, threads: 8, virt: [] },
      memory: {
        total_bytes: opts.ramBytes === undefined ? 1.8 * GIB : opts.ramBytes,
        physical_bytes: opts.physBytes ?? null,
      },
    },
    storage: opts.storageNote
      ? { devices: opts.devices ?? [], note: opts.storageNote }
      : {
          devices: opts.devices ?? [
            { name: "sda", size_bytes: 32 * GB, transport: "sata", smart: { health: "PASSED" } },
          ],
        },
    network: { interfaces: [] },
    gpu: opts.gpu ?? { igpu: [], dgpu: [], note: "lspci unavailable" },
    firmware: { mode: "uefi" },
    sensors: {},
    errors: opts.errors ?? [],
  };
  if (opts.dropGroup) delete s[opts.dropGroup];
  return s;
}

const BIG_DISK = [{ name: "nvme0", size_bytes: 100 * GB, transport: "nvme", smart: { health: "PASSED" } }];
const IGPU = { igpu: [{ description: "test igpu" }], dgpu: [], note: "" };

describe("assessment core", () => {
  test("a 2 GiB box fits 2 GiB apps and quotes both sides of the 4 GiB miss", () => {
    const v = assess(survey({}), CATALOG);
    const fitSlugs = v.fits.map((e) => e.slug);
    expect(fitSlugs).toContain("proxy");
    expect(fitSlugs).toContain("tiny");
    const photos = v.misses.find((e) => e.slug === "photos");
    expect(photos).toBeDefined();
    expect(photos!.why[0]).toBe("needs 4 GiB RAM, this machine has 2.80 GiB");
  });

  test("firmware capacity wins over usable+margin and is recorded as the basis", () => {
    const s = survey({ ramBytes: 3.6 * GIB, physBytes: 4 * GIB, devices: BIG_DISK });
    const spec = machine(s);
    expect(spec.ramGib).toBeCloseTo(3.6, 1);
    expect(spec.ramCapacityGib).toBe(4);
    expect(spec.ramBasis).toBe("firmware");
    const v = assess(s, CATALOG);
    expect(v.fits.map((e) => e.slug)).toContain("photos");
  });

  test("usable without a firmware reading adds the shortage margin", () => {
    const spec = machine(survey({ ramBytes: 1.8 * GIB }));
    expect(spec.ramCapacityGib).toBeCloseTo(2.8, 5);
    expect(spec.ramBasis).toBe("usable_plus_margin");
  });

  test("a USB stick never qualifies a box for a bigger photo library", () => {
    const spec = machine(
      survey({
        devices: [
          { name: "sda", size_bytes: 32 * GB, transport: "sata", smart: { health: "PASSED" } },
          { name: "sdb", size_bytes: 64 * GB, transport: "usb", smart: { health: "PASSED" } },
        ],
      }),
    );
    expect(spec.diskGb).toBeCloseTo(32, 5);
  });

  test("a SMART-failed drive is excluded and UNKNOWN health is kept", () => {
    const spec = machine(
      survey({
        devices: [
          { name: "sda", size_bytes: 100 * GB, transport: "sata", smart: { health: "FAILED" } },
          { name: "sdb", size_bytes: 30 * GB, transport: "nvme", smart: { health: "UNKNOWN" } },
        ],
      }),
    );
    expect(spec.diskGb).toBeCloseTo(30, 5);
  });

  test("an absent section routes apps to unknown, never to misses", () => {
    const v = assess(survey({ dropGroup: "compute", devices: BIG_DISK, gpu: IGPU }), CATALOG);
    expect(v.misses).toHaveLength(0);
    expect(v.fits).toHaveLength(0);
    expect(v.unknown.map((e) => e.slug).sort()).toEqual(["gpubox", "photos", "proxy", "tiny"]);
    for (const e of v.unknown) expect(e.unknown).toContain("RAM");
  });

  test("a note with no device list is unread, not a zero-disk reading", () => {
    const s = survey({ devices: [], storageNote: "lsblk unavailable", ramBytes: 8 * GIB, physBytes: 8 * GIB, gpu: IGPU });
    expect(machine(s).diskGb).toBeNull();
    const v = assess(s, CATALOG);
    expect(v.misses).toHaveLength(0);
    expect(v.unknown).toHaveLength(4);
  });

  test("an empty internal disk list with no error is a real zero", () => {
    const spec = machine(survey({ devices: [] }));
    expect(spec.diskGb).toBe(0);
    const v = assess(survey({ devices: [] }), CATALOG);
    expect(v.fits).toHaveLength(0);
  });

  test("gpu required with no GPU is a miss that says so", () => {
    const v = assess(survey({ gpu: { igpu: [], dgpu: [], note: "" } }), CATALOG);
    const g = v.misses.find((e) => e.slug === "gpubox");
    expect(g?.why).toContain("needs a GPU");
  });

  test("gpu not measured is unknown for a GPU-required app", () => {
    const s = survey({ dropGroup: "gpu" });
    const v = assess(s, CATALOG);
    const g = v.unknown.find((e) => e.slug === "gpubox");
    expect(g?.unknown).toContain("GPU");
  });

  test("unreadSections lists errored and absent groups", () => {
    const s = survey({ dropGroup: "network", errors: [{ section: "gpu", error: "lspci" }] });
    expect(unreadSections(s)).toEqual(["gpu", "network"]);
  });

  test("describe() labels every number and names holes instead of zeroing them", () => {
    expect(
      describeSpec({
        ramGib: 7.5,
        ramCapacityGib: 8,
        ramBasis: "firmware",
        diskGb: 512,
        cores: 4,
        gpu: true,
      }),
    ).toBe("RAM 7.5 GiB usable (8 GiB fitted) · disk 512 GB · 4 cores · GPU present");
    expect(
      describeSpec({
        ramGib: null,
        ramCapacityGib: null,
        ramBasis: "unread",
        diskGb: null,
        cores: null,
        gpu: null,
      }),
    ).toBe("RAM not measured · disk not measured · cores not measured · GPU not measured");
  });

  test("requirement() formats RAM, disk, cores and optional GPU", () => {
    expect(requirement(CATALOG[0])).toBe("RAM 0.25 GiB · disk 2 GB · 1 core");
    expect(requirement(CATALOG[2])).toBe("RAM 4 GiB · disk 50 GB · 2 cores · GPU optional");
  });

  test("unmeasured() names the prerequisites that had no reading", () => {
    expect(unmeasured(machine(survey({ dropGroup: "compute" })))).toEqual(["RAM", "cores", "GPU"]);
    expect(unmeasured(machine(survey({ gpu: { igpu: [], dgpu: [] } })))).toEqual([]);
  });

  test("buildPlan puts a dependency provider before its consumers", () => {
    const s = survey({ ramBytes: 8 * GIB, physBytes: 8 * GIB, cores: 4, devices: [{ name: "sda", size_bytes: 100 * GB, transport: "nvme", smart: { health: "PASSED" } }], gpu: { igpu: [], dgpu: [{ description: "x" }] } });
    const v = assess(s, CATALOG);
    expect(v.fits.length).toBe(4);
    const plan = buildPlan(v);
    expect(plan[0].slug).toBe("proxy");
  });

  test("examples() returns one sentence per fitting app, in order", () => {
    const v = assess(survey({}), CATALOG);
    const ex = examples(v);
    expect(ex.length).toBeGreaterThan(0);
    expect(ex[0].sentence).toContain("front door");
  });
});

function deskContext(s: Record<string, any>): DeskContext {
  const spec = machine(s);
  const v = assess(s, CATALOG);
  const plan = buildPlan(v);
  const ex = examples(v);
  return {
    id: "x",
    label: "Test Box",
    describe: describeSpec(spec),
    spec,
    unread: unreadSections(s),
    unmeasured: unmeasured(spec),
    fits: v.fits.map((e) => ({ slug: e.slug, name: e.name, needs: requirement(e), depends: e.depends, replaces: e.replaces })),
    misses: v.misses.map((e) => ({ slug: e.slug, name: e.name, needs: requirement(e), replaces: e.replaces, why: e.why })),
    unknown: v.unknown.map((e) => ({ slug: e.slug, name: e.name, needs: requirement(e), replaces: e.replaces, unknown: e.unknown })),
    plan: plan.map((e) => ({
      slug: e.slug,
      name: e.name,
      needs: requirement(e),
      replaces: e.replaces,
      requires: e.requires,
      why: e.why,
    })),
    examples: ex.map((e) => ({ name: e.name, sentence: e.sentence })),
    counts: { catalog: CATALOG.length, fits: v.fits.length, misses: v.misses.length, unknown: v.unknown.length },
  };
}

describe("template desk (no model)", () => {
  test("narrative states fit counts and the quoted miss", () => {
    const text = templateNarrative(deskContext(survey({})));
    expect(text).toContain("2 of 4 catalog apps fit this machine.");
    expect(text).toContain("Photos (needs 4 GiB RAM, this machine has 2.80 GiB)");
  });

  test("narrative for a survey with no readings says nothing could be judged and it is not a no", () => {
    const s = survey({ ramBytes: null, cores: null, devices: [], storageNote: "lsblk unavailable", dropGroup: "gpu" });
    const text = templateNarrative(deskContext(s));
    expect(text).toContain("None of the 4 apps in the catalog could be judged");
    expect(text).toContain("not a no");
  });
});

describe("gpu model detail", () => {
  const gpuCatalog: CatalogEntry[] = [
    {
      slug: "llm",
      name: "LLM",
      kind: "service",
      url: "https://example.test/llm",
      summary: "A local LLM runtime.",
      ramMinGb: 0.5,
      diskGb: 4,
      cores: 1,
      gpu: "optional",
      gpuNeeds: { purpose: "LLM inference", vendors: ["nvidia", "amd", "apple"], minVramGb: 8 },
      depends: [],
      requires: [],
      replaces: [],
      roleExamples: [],
    },
    {
      slug: "cuda",
      name: "CudaBox",
      kind: "service",
      url: "https://example.test/cuda",
      summary: "Needs an NVIDIA GPU.",
      ramMinGb: 0.5,
      diskGb: 4,
      cores: 1,
      gpu: "required",
      gpuNeeds: { purpose: "CUDA compute", vendors: ["nvidia"] },
      depends: [],
      requires: [],
      replaces: [],
      roleExamples: [],
    },
  ];
  const DGPU = {
    igpu: [{ description: "Intel(R) UHD Graphics 770", vendor: "intel", vram_mb: null }],
    dgpu: [{ description: "NVIDIA GeForce RTX 5070 Ti", vendor: "nvidia", vram_mb: 16303 }],
  };

  test("gpuShortName trims vendor noise but keeps real model names", () => {
    expect(gpuShortName("Intel Corporation Alder Lake-P GT2 [Iris Xe Graphics]")).toBe("Iris Xe Graphics");
    expect(gpuShortName("NVIDIA Corporation GA104M [GeForce RTX 3070 Mobile / Max-Q]")).toBe(
      "GeForce RTX 3070 Mobile / Max-Q",
    );
    expect(gpuShortName("Intel(R) UHD Graphics 770")).toBe("Intel UHD Graphics 770");
    expect(gpuShortName("Apple M1")).toBe("Apple M1");
  });

  test("describe names the GPUs and their VRAM", () => {
    const s = survey({ ramBytes: 64 * GIB, physBytes: 64 * GIB, cores: 16, devices: BIG_DISK, gpu: DGPU });
    expect(describeSpec(machine(s))).toBe(
      "RAM 64.0 GiB usable · disk 100 GB · 16 cores · GPU NVIDIA GeForce RTX 5070 Ti (15.9 GiB) + Intel UHD Graphics 770",
    );
  });

  test("optional gpuNeeds reports the device that accelerates it", () => {
    const v = assess(survey({ gpu: DGPU }), gpuCatalog);
    const llm = v.fits.find((e) => e.slug === "llm");
    expect(llm?.gpuAdvice).toEqual({
      state: "accelerated",
      text: "LLM inference on NVIDIA GeForce RTX 5070 Ti (15.9 GiB)",
    });
    const cuda = v.fits.find((e) => e.slug === "cuda");
    expect(cuda?.gpuAdvice).toEqual({
      state: "accelerated",
      text: "CUDA compute on NVIDIA GeForce RTX 5070 Ti (15.9 GiB)",
    });
  });

  test("a required GPU whose vendor does not match is a miss that names both sides", () => {
    const s = survey({ gpu: { igpu: [{ description: "Intel(R) UHD Graphics 770", vendor: "intel" }], dgpu: [] } });
    const v = assess(s, gpuCatalog);
    expect(v.fits.map((e) => e.slug)).toContain("llm");
    const cuda = v.misses.find((e) => e.slug === "cuda");
    expect(cuda?.why).toContain("needs a NVIDIA GPU for CUDA compute; this machine has Intel UHD Graphics 770");
  });

  test("an Intel iGPU without a matching vendor is a CPU-path note, not a miss", () => {
    const s = survey({ gpu: { igpu: [{ description: "Intel(R) UHD Graphics 770", vendor: "intel" }], dgpu: [] } });
    const v = assess(s, gpuCatalog);
    const llm = v.fits.find((e) => e.slug === "llm");
    expect(llm?.gpuAdvice).toEqual({
      state: "cpu",
      text: "no NVIDIA / AMD / APPLE GPU for LLM inference — runs on CPU (has Intel UHD Graphics 770)",
    });
  });

  test("minVramGb gates the accelerated path", () => {
    const s = survey({ gpu: { dgpu: [{ description: "NVIDIA GeForce RTX 3060", vendor: "nvidia", vram_mb: 6144 }], igpu: [] } });
    const v = assess(s, [gpuCatalog[0]]);
    expect(v.fits[0].gpuAdvice).toEqual({
      state: "cpu",
      text: "LLM inference wants 8+ GiB VRAM — NVIDIA GeForce RTX 3060 (6 GiB) is short, CPU path",
    });
  });

  test("Apple unified memory is compared against capacity for minVramGb", () => {
    const s = survey({
      ramBytes: 7.5 * GIB,
      physBytes: 8 * GIB,
      gpu: { dgpu: [], igpu: [{ description: "Apple M1", vendor: "apple", gpu_cores: 8 }] },
    });
    const v = assess(s, [gpuCatalog[0]]);
    expect(v.fits[0].gpuAdvice).toEqual({ state: "accelerated", text: "LLM inference on Apple M1 (8 GPU cores)" });
  });

  test("an unmeasured GPU gives an unmeasured note, not a CPU claim", () => {
    const v = assess(survey({ dropGroup: "gpu" }), [gpuCatalog[0]]);
    expect(v.fits[0].gpuAdvice).toEqual({ state: "unmeasured", text: "GPU not measured" });
  });
});

describe("plan story", () => {
  const big = () => survey({ ramBytes: 32 * GIB, physBytes: 32 * GIB, cores: 8, devices: BIG_DISK, gpu: IGPU });

  test("the first step tells what it is for, who leans on it and what it replaces", () => {
    const v = assess(big(), CATALOG);
    const plan = buildPlan(v);
    expect(plan[0].slug).toBe("proxy");
    expect(planStory(plan[0], v)).toBe(
      "One front door for the web apps on this box. Photos leans on it, so it goes in before that. It takes the place of a paid tunnel.",
    );
  });

  test("a step that needs infrastructure and a dependency says both", () => {
    const v = assess(big(), CATALOG);
    const photos = v.fits.find((e) => e.slug === "photos")!;
    expect(planStory(photos, v)).toBe(
      "Photo library for the family phones. It will want PostgreSQL and Redis underneath first — infrastructure the catalog does not ship. It expects Proxy to already be running. It takes the place of Google Photos.",
    );
  });

  test("a GPU note becomes a sentence in the story", () => {
    const llm: CatalogEntry = {
      slug: "llm",
      name: "LLM",
      kind: "service",
      url: "https://example.test/llm",
      summary: "A local LLM runtime.",
      ramMinGb: 0.5,
      diskGb: 4,
      cores: 1,
      gpu: "optional",
      gpuNeeds: { purpose: "LLM inference", vendors: ["nvidia", "amd", "apple"], minVramGb: 8 },
      depends: [],
      requires: [],
      replaces: ["a metered API bill"],
      roleExamples: ["Local models for notes and summaries."],
    };
    const s = survey({ gpu: { igpu: [{ description: "Intel(R) UHD Graphics 770", vendor: "intel" }], dgpu: [] } });
    const v = assess(s, [llm]);
    expect(planStory(v.fits[0], v)).toBe(
      "Local models for notes and summaries. It takes the place of a metered API bill. No NVIDIA / AMD / APPLE GPU for LLM inference — runs on CPU (has Intel UHD Graphics 770).",
    );
  });
});

describe("plan gpu rule", () => {
  const llm: CatalogEntry = {
    slug: "llm",
    name: "LLM",
    kind: "service",
    url: "https://example.test/llm",
    summary: "A local LLM runtime.",
    ramMinGb: 0.5,
    diskGb: 4,
    cores: 1,
    gpu: "optional",
    gpuNeeds: { purpose: "LLM inference", vendors: ["nvidia"], minVramGb: 8 },
    depends: [],
    requires: [],
    replaces: ["a metered API bill"],
    roleExamples: ["Local models for notes."],
  };
  const webui: CatalogEntry = {
    slug: "webui",
    name: "WebUI",
    kind: "service",
    url: "https://example.test/webui",
    summary: "A chat UI for the local LLM.",
    ramMinGb: 0.5,
    diskGb: 4,
    cores: 1,
    gpu: "none",
    depends: ["llm"],
    requires: [],
    replaces: [],
    roleExamples: ["Chat in the browser."],
  };
  const plans = buildPlan(assess(survey({ gpu: { igpu: [{ description: "Intel(R) UHD Graphics 770", vendor: "intel" }], dgpu: [] } }), [llm, webui]));
  const withNvidia = buildPlan(
    assess(survey({ gpu: { dgpu: [{ description: "NVIDIA GeForce RTX 5070 Ti", vendor: "nvidia", vram_mb: 16303 }], igpu: [] } }), [llm, webui]),
  );

  test("a CPU-path GPU app and its dependents drop out of the plan", () => {
    expect(plans.map((e) => e.slug)).toEqual([]);
  });

  test("with the right GPU the app and its dependent are back, provider first", () => {
    expect(withNvidia.map((e) => e.slug)).toEqual(["llm", "webui"]);
  });

  test("an unmeasured GPU does not drop a GPU app from the plan", () => {
    const v = assess(survey({ dropGroup: "gpu" }), [llm]);
    expect(buildPlan(v).map((e) => e.slug)).toEqual(["llm"]);
  });
});

describe("stack budget and agent plan", () => {
  const spec = machine(survey({ ramBytes: 8 * GIB, physBytes: 8 * GIB, cores: 4, devices: BIG_DISK, gpu: IGPU }));
  const a = { ramMinGb: 2, diskGb: 20, cores: 2 };
  const b = { ramMinGb: 4, diskGb: 50, cores: 1 };
  const c = { ramMinGb: 4, diskGb: 40, cores: 4 };

  test("sums RAM and disk, takes the largest core ask", () => {
    const bud = stackBudget(spec, [a, b]);
    expect(bud.ramUsedGb).toBe(6);
    expect(bud.diskUsedGb).toBe(70);
    expect(bud.coresLargest).toBe(2);
    expect(bud.ramAvailableGb).toBe(8);
    expect(bud.ok).toBe(true);
  });

  test("runs out when RAM or disk would be exceeded, and says by how much", () => {
    const over = stackBudget(spec, [a, b, c]);
    expect(over.ramOver).toBe(true);
    expect(over.diskOver).toBe(true);
    expect(over.ok).toBe(false);
    const fit = stackFits(spec, [a, b], c);
    expect(fit.ok).toBe(false);
    expect(fit.reasons[0]).toBe("RAM would reach 10 GiB — this machine has 8 GiB fitted");
    expect(fit.reasons[1]).toBe("disk would reach 110 GB — the largest disk here is 100 GB");
  });

  test("the agent plan orders by dependency, sums the budget and names every need", () => {
    const s = survey({ ramBytes: 32 * GIB, physBytes: 32 * GIB, cores: 8, devices: BIG_DISK, gpu: IGPU });
    const v = assess(s, CATALOG);
    const stack = v.fits.filter((e) => ["proxy", "photos"].includes(e.slug));
    const text = stackPlanText("test box", machine(s), stack);
    expect(text).toContain("# Survey Desk install plan — test box");
    expect(text).toContain("Machine: RAM 32.0 GiB usable · disk 100 GB · 8 cores · GPU test igpu");
    expect(text).toContain(
      "Budget for this stack: RAM 4.25 of 32 GiB fitted · disk 52 of 100 GB · largest core ask 2 of 8 (cores are shared)",
    );
    expect(text).toContain("1. Proxy");
    expect(text).toContain("   needs: RAM 0.25 GiB · disk 2 GB · 1 core");
    expect(text).toContain("   upstream: https://example.test/proxy");
    expect(text).toContain("2. Photos");
    expect(text).toContain("   depends on: Proxy");
    expect(text).toContain("   requires: PostgreSQL, Redis — infrastructure the catalog does not ship; provide it before this step");
    expect(text).toContain("   replaces: Google Photos");
    expect(text).toContain("Notes for the agent:");
    expect(text.indexOf("1. Proxy")).toBeLessThan(text.indexOf("2. Photos"));
  });

  test("stackClosure expands transitive dependencies without duplicates", () => {
    const bySlug = new Map(CATALOG.map((e) => [e.slug, e]));
    expect(stackClosure([], ["photos"], bySlug)).toEqual(["photos", "proxy"]);
    expect(stackClosure(["proxy"], ["photos", "tiny"], bySlug)).toEqual(["proxy", "photos", "tiny"]);
  });
});

describe("URL validation and slug formatting", () => {
  test("validateModelBaseUrl accepts public HTTPS endpoints and rejects HTTP / private / metadata hosts", () => {
    expect(validateModelBaseUrl("https://api.openai.com/v1/")).toBe("https://api.openai.com/v1");
    expect(validateModelBaseUrl("https://llm.suchprotech.com/v1")).toBe("https://llm.suchprotech.com/v1");
    for (const bad of [
      "not-a-url",
      "http://api.openai.com/v1",
      "https://localhost:8080/v1",
      "https://127.0.0.1:8080/v1",
      "https://169.254.169.254/latest/meta-data",
      "https://192.168.1.12:8080/v1",
      "https://10.0.0.5/v1",
      "https://172.16.0.1/v1",
      "https://[::1]/v1",
      "https://metadata.google.internal/computeMetadata/v1",
    ]) {
      expect(() => validateModelBaseUrl(bad), bad).toThrow();
    }
  });

  test("prettySlug formats infrastructure slugs for humans", () => {
    expect(prettySlug("postgres")).toBe("PostgreSQL");
    expect(prettySlug("redis")).toBe("Redis");
    expect(prettySlug("mqtt")).toBe("MQTT");
    expect(prettySlug("minio")).toBe("MinIO");
    expect(prettySlug("java")).toBe("Java");
  });
});
