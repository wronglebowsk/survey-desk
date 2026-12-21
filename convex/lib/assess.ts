/**
 * The assessment core — a TypeScript port of Denstead's catalog assessment
 * (`catalog.py` + `provision/survey.py`), kept faithful to the rules that make
 * the verdict honest:
 *
 *   - Absence is not a reading. A prerequisite the survey never measured sends
 *     an app to `unknown`, never to `fits` and never to `misses`.
 *   - One truth for capacity. Requirements mean DIMM capacity; comparisons use
 *     fitted capacity (falling back to usable + shortage margin, with the basis
 *     recorded). Display leads with usable.
 *   - Disks are decimal GB (as sold), memory is GiB. Every number is labelled.
 *
 * Pure functions only — no Convex imports — so this runs in queries, actions
 * and tests alike.
 */

export const GIB = 1024 ** 3;
export const GB = 1000 ** 3;
export const RAM_MARGIN_GIB = 1.0;
export const REQUIRED_GROUPS = ["compute", "storage", "network", "gpu", "firmware"] as const;
const USB_TRANSPORTS = new Set(["usb", "sdmmc"]);

export type GpuNeed = "required" | "optional" | "none";
export type GpuReading = "required" | "optional" | "none";

/** What an entry wants from a GPU when it says gpu !== "none". */
export type GpuNeeds = {
  /** what the GPU accelerates, e.g. "video transcoding" */
  purpose: string;
  /** vendors whose GPU accelerates it: "nvidia" | "amd" | "intel" | "apple" */
  vendors: string[];
  /** minimum VRAM (GiB) for the accelerated path; Apple compares unified memory */
  minVramGb?: number;
};

/** One GPU reading from the survey, normalised for the verdict. */
export type GpuDevice = {
  /** full model string from the survey */
  name: string;
  /** compact label ("RTX 5070 Ti", "Apple M1") */
  short: string;
  vendor: string; // nvidia | amd | intel | apple | other
  /** dedicated VRAM in GiB; null when shared with system RAM or not reported */
  vramGb: number | null;
  /** Apple GPU cores when the survey reported them */
  cores: number | null;
  integrated: boolean;
};

/** Code-composed GPU note for an entry whose gpuNeeds the machine was judged against. */
export type GpuAdvice = {
  state: "accelerated" | "cpu" | "unmeasured";
  text: string;
};

export type CatalogEntry = {
  slug: string;
  name: string;
  kind: string;
  category?: string | null;
  url: string;
  summary: string;
  ramMinGb: number;
  diskGb: number;
  cores: number;
  gpu: GpuNeed;
  gpuNeeds?: GpuNeeds | null;
  depends: string[];
  requires: string[];
  replaces: string[];
  upgrade?: string | null;
  roleExamples: string[];
  sourceUrl?: string | null;
  sourceNote?: string | null;
  checkedAt?: number | null;
  origin?: string | null;
};

export type MachineSpec = {
  /** usable RAM in GiB — what a process can allocate (displayed) */
  ramGib: number | null;
  /** capacity in GiB — what requirements are compared against */
  ramCapacityGib: number | null;
  ramBasis: "firmware" | "usable_plus_margin" | "unread";
  /** largest internal disk, decimal GB */
  diskGb: number | null;
  cores: number | null;
  gpu: boolean | null;
  /** every GPU the survey named, discrete first then integrated */
  gpuDevices?: GpuDevice[];
};

export type AssessedEntry = CatalogEntry & {
  why: string[];
  unknown: string[];
  gpuAdvice?: GpuAdvice | null;
};

export type Verdict = {
  fits: AssessedEntry[];
  misses: AssessedEntry[];
  unknown: AssessedEntry[];
};

type AnyObj = Record<string, any>;

function isObj(v: unknown): v is AnyObj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

/** Paragraph-sized view of a survey's required sections. */
export type SurveyShape = {
  schema_version?: number;
  collector?: string;
  generated_at?: string;
  kernel?: string;
  identity?: AnyObj;
  compute?: AnyObj;
  storage?: AnyObj;
  network?: AnyObj;
  gpu?: AnyObj;
  firmware?: AnyObj;
  sensors?: AnyObj;
  errors?: AnyObj[];
};

/**
 * Required sections we have *no reading for*: declared failed by the collector
 * (errors[]) or simply absent. Zero and empty are evidence; none is not.
 */
export function unreadSections(survey: SurveyShape | AnyObj): string[] {
  const failed = new Set<string>();
  for (const e of Array.isArray(survey?.errors) ? survey.errors : []) {
    if (isObj(e) && e.section) failed.add(String(e.section));
  }
  for (const group of REQUIRED_GROUPS) {
    if (!isObj((survey as AnyObj)?.[group])) failed.add(group);
  }
  return [...failed].sort();
}

function ramOf(
  survey: AnyObj,
  unread: Set<string>,
): [number | null, number | null, MachineSpec["ramBasis"]] {
  if (unread.has("compute")) return [null, null, "unread"];
  const compute = isObj(survey?.compute) ? survey.compute : {};
  const mem = isObj(compute.memory) ? compute.memory : {};
  const total = mem.total_bytes;
  const phys = mem.physical_bytes;
  const usable = typeof total === "number" ? round1(total / GIB) : null;
  if (typeof phys === "number" && (usable === null || phys >= usable * GIB)) {
    return [usable, round1(phys / GIB), "firmware"];
  }
  if (usable !== null) {
    return [usable, round1(usable + RAM_MARGIN_GIB), "usable_plus_margin"];
  }
  return [null, null, "unread"];
}

function diskOf(survey: AnyObj, unread: Set<string>): number | null {
  if (unread.has("storage")) return null;
  const storage = isObj(survey?.storage) ? survey.storage : {};
  const devices = storage.devices;
  if (!Array.isArray(devices)) return null;
  if (String(storage.note ?? "").trim() && devices.length === 0) return null; // "lsblk unavailable"
  const sizes: number[] = [];
  for (const d of devices) {
    if (!isObj(d) || !d.size_bytes) continue;
    if (USB_TRANSPORTS.has(String(d.transport ?? "").toLowerCase())) continue;
    const smart = isObj(d.smart) ? d.smart : {};
    const health = String(smart.health ?? "").trim().toUpperCase();
    // Exclude only a drive that reported FAILURE — "PASSED" is healthy and "UNKNOWN" is unreadable.
    if (health.startsWith("FAIL") || health === "BAD" || health === "CRITICAL") continue;
    if (smart.prefail || String(smart.state ?? "").toLowerCase() === "bad") continue;
    sizes.push(d.size_bytes);
  }
  return sizes.length ? Math.max(...sizes) / GB : 0;
}

function coresOf(survey: AnyObj, unread: Set<string>): number | null {
  if (unread.has("compute")) return null;
  const compute = isObj(survey?.compute) ? survey.compute : {};
  const cpu = isObj(compute.cpu) ? compute.cpu : {};
  const cores = cpu.cores;
  return typeof cores === "number" && cores > 0 ? Math.trunc(cores) : null;
}

function gpuOf(survey: AnyObj, unread: Set<string>): boolean | null {
  if (unread.has("gpu")) return null;
  const gpu = survey?.gpu;
  if (!isObj(gpu)) return null;
  if (String(gpu.note ?? "").trim() && !(gpu.igpu?.length || gpu.dgpu?.length)) return null;
  return Boolean(gpu.igpu?.length || gpu.dgpu?.length);
}

/** Compact GPU label: "Intel Corporation Alder Lake-P GT2 [Iris Xe Graphics]" → "Iris Xe Graphics". */
export function gpuShortName(description: string): string {
  let s = String(description ?? "").trim();
  const bracket = s.match(/\[([^\]]+)\]\s*$/);
  if (bracket) s = bracket[1].trim();
  else s = s.replace(/^(?:Intel|NVIDIA|AMD\/ATI|AMD|Advanced Micro Devices, Inc\.|Apple Inc\.)\s+Corporation\s+/i, "");
  s = s.replace(/\((?:R|TM)\)/gi, "").replace(/\s+/g, " ").trim();
  return s || String(description ?? "").trim();
}

function gpuDevicesOf(survey: AnyObj, unread: Set<string>): GpuDevice[] {
  if (unread.has("gpu")) return [];
  const gpu = isObj(survey?.gpu) ? survey.gpu : {};
  const out: GpuDevice[] = [];
  const add = (list: unknown, integrated: boolean) => {
    if (!Array.isArray(list)) return;
    for (const g of list) {
      if (!isObj(g)) continue;
      const name = String(g.description ?? g.name ?? "").trim();
      if (!name) continue;
      const vramMb = typeof g.vram_mb === "number" && g.vram_mb > 0 ? g.vram_mb : null;
      const cores = typeof g.gpu_cores === "number" && g.gpu_cores > 0 ? Math.trunc(g.gpu_cores) : null;
      out.push({
        name,
        short: gpuShortName(name),
        vendor: String(g.vendor ?? "other").toLowerCase(),
        vramGb: vramMb === null ? null : round1(vramMb / 1024),
        cores,
        integrated,
      });
    }
  };
  add(gpu.dgpu, false);
  add(gpu.igpu, true);
  return out;
}

/** "RTX 5070 Ti (15.9 GiB)" / "Apple M1 (8 GPU cores)" / "UHD Graphics 770". */
function gpuLabel(dev: GpuDevice): string {
  let label = dev.short;
  if (!dev.integrated && dev.vramGb !== null) {
    label += ` (${Number.isInteger(dev.vramGb) ? dev.vramGb : dev.vramGb.toFixed(1)} GiB)`;
  } else if (dev.cores !== null) {
    label += ` (${dev.cores} GPU cores)`;
  }
  return label;
}

function gpuText(spec: MachineSpec): string {
  if (spec.gpu === null) return "GPU not measured";
  if (spec.gpu === false) return "no GPU";
  const devs = spec.gpuDevices ?? [];
  if (!devs.length) return "GPU present";
  return "GPU " + devs.slice(0, 3).map(gpuLabel).join(" + ");
}

function gpuMatch(devices: GpuDevice[], needs: GpuNeeds, spec: MachineSpec): GpuDevice | null {
  const vendors = (needs.vendors ?? []).map((v) => String(v).toLowerCase());
  for (const dev of devices) {
    if (!vendors.includes(dev.vendor)) continue;
    if (needs.minVramGb !== undefined) {
      if (dev.vendor === "apple") {
        const unified = spec.ramCapacityGib ?? spec.ramGib;
        if (unified === null || unified < needs.minVramGb) continue;
      } else if (dev.vramGb === null || dev.vramGb < needs.minVramGb) continue;
    }
    return dev;
  }
  return null;
}

function gpuAdviceOf(entry: CatalogEntry, spec: MachineSpec): GpuAdvice | null {
  const needs = entry.gpuNeeds;
  if (!needs || entry.gpu === "none") return null;
  if (spec.gpu === null) return { state: "unmeasured", text: "GPU not measured" };
  const devices = spec.gpuDevices ?? [];
  const match = gpuMatch(devices, needs, spec);
  if (match) {
    return { state: "accelerated", text: `${needs.purpose} on ${gpuLabel(match)}` };
  }
  const vendors = (needs.vendors ?? []).map((v) => String(v).toUpperCase());
  const vendorsText = vendors.join(" / ");
  if (!devices.length) {
    return { state: "cpu", text: `no GPU — ${needs.purpose} runs on CPU (wants ${vendorsText})` };
  }
  const vendorMatch = devices.find((d) => vendors.some((v) => v.toLowerCase() === d.vendor));
  if (vendorMatch && needs.minVramGb !== undefined) {
    return {
      state: "cpu",
      text: `${needs.purpose} wants ${needs.minVramGb}+ GiB VRAM — ${gpuLabel(vendorMatch)} is short, CPU path`,
    };
  }
  const shortList = devices.slice(0, 2).map((d) => d.short).join(" + ");
  return { state: "cpu", text: `no ${vendorsText} GPU for ${needs.purpose} — runs on CPU (has ${shortList})` };
}

function gpuNeedText(needs: GpuNeeds, spec: MachineSpec): string {
  const vendors = (needs.vendors ?? []).map((v) => String(v).toUpperCase()).join(" / ");
  const ask = needs.minVramGb !== undefined
    ? `needs a ${vendors} GPU with ${needs.minVramGb} GiB VRAM for ${needs.purpose}`
    : `needs a ${vendors} GPU for ${needs.purpose}`;
  const devs = spec.gpuDevices ?? [];
  const has = devs.length ? devs.map(gpuLabel).join(" + ") : "no GPU";
  return `${ask}; this machine has ${has}`;
}

/** Which prerequisites machine() could not read — RAM/disk/cores/GPU, not section names. */
export function unmeasured(spec: MachineSpec): string[] {
  const out: string[] = [];
  if (spec.ramCapacityGib === null) out.push("RAM");
  if (spec.diskGb === null) out.push("disk");
  if (spec.cores === null) out.push("cores");
  if (spec.gpu === null) out.push("GPU");
  return out;
}

export function machine(survey: SurveyShape | AnyObj): MachineSpec {
  const unread = new Set(unreadSections(survey));
  const [usable, capacity, basis] = ramOf(survey, unread);
  return {
    ramGib: usable,
    ramCapacityGib: capacity,
    ramBasis: basis,
    diskGb: diskOf(survey, unread),
    cores: coresOf(survey, unread),
    gpu: gpuOf(survey, unread),
    gpuDevices: gpuDevicesOf(survey, unread),
  };
}

function num(n: number): string {
  return Number.isInteger(n) ? String(n) : String(n);
}

/** One line of machine facts, holes named rather than zeroed. */
export function describe(spec: MachineSpec): string {
  let ram: string;
  if (spec.ramGib) {
    ram = `RAM ${spec.ramGib.toFixed(1)} GiB usable`;
    const capacity = spec.ramCapacityGib;
    if (capacity && Math.abs(capacity - spec.ramGib) >= 0.4) {
      ram += ` (${capacity.toFixed(0)} GiB fitted)`;
    }
  } else if (spec.ramCapacityGib) {
    ram = `RAM ${spec.ramCapacityGib.toFixed(1)} GiB (usable not reported)`;
  } else {
    ram = "RAM not measured";
  }
  const disk = spec.diskGb !== null ? `disk ${spec.diskGb.toFixed(0)} GB` : "disk not measured";
  const bits = [ram, disk];
  if (spec.cores) bits.push(`${spec.cores} core${spec.cores === 1 ? "" : "s"}`);
  else if (spec.cores === null) bits.push("cores not measured");
  bits.push(gpuText(spec));
  return bits.join(" · ");
}

/** An entry's needs, every number labelled: "RAM 2 GiB · disk 20 GB · 2 cores". */
export function requirement(entry: CatalogEntry): string {
  const bits = [
    `RAM ${num(entry.ramMinGb)} GiB`,
    `disk ${num(entry.diskGb)} GB`,
    `${entry.cores} core${entry.cores === 1 ? "" : "s"}`,
  ];
  if (entry.gpu !== "none") bits.push(`GPU ${entry.gpu}`);
  return bits.join(" · ");
}

/**
 * Which catalog entries this machine can host, and why not for the rest.
 *
 *   fits    — every prerequisite was measured and met
 *   misses  — measured and not met; the reason quotes both sides of the comparison
 *   unknown — a prerequisite could not be measured. Not a miss, and not a fit either.
 */
export function assess(survey: SurveyShape | AnyObj, entries: CatalogEntry[]): Verdict {
  const spec = machine(survey);
  const ram = spec.ramCapacityGib;
  const disk = spec.diskGb;
  const cores = spec.cores;
  const gpu = spec.gpu;

  const fits: AssessedEntry[] = [];
  const misses: AssessedEntry[] = [];
  const unknown: AssessedEntry[] = [];

  for (const entry of entries) {
    const reasons: string[] = [];
    const unknownBits: string[] = [];
    if (ram === null) unknownBits.push("RAM");
    else if (ram < entry.ramMinGb) {
      reasons.push(`needs ${num(entry.ramMinGb)} GiB RAM, this machine has ${ram.toFixed(2)} GiB`);
    }
    if (disk === null) unknownBits.push("disk");
    else if (disk < entry.diskGb) {
      reasons.push(`needs ${num(entry.diskGb)} GB disk, largest here is ${disk.toFixed(2)} GB`);
    }
    if (cores === null) unknownBits.push("cores");
    else if (cores < entry.cores) {
      reasons.push(`needs ${entry.cores} cores, this machine has ${cores}`);
    }
    if (entry.gpu === "required") {
      if (gpu === null) unknownBits.push("GPU");
      else if (gpu === false) reasons.push("needs a GPU");
      else if (entry.gpuNeeds && !gpuMatch(spec.gpuDevices ?? [], entry.gpuNeeds, spec)) {
        reasons.push(gpuNeedText(entry.gpuNeeds, spec));
      }
    }
    const item: AssessedEntry = {
      ...entry,
      why: reasons,
      unknown: unknownBits,
      gpuAdvice: gpuAdviceOf(entry, spec),
    };
    if (reasons.length) misses.push(item);
    else if (unknownBits.length) unknown.push(item);
    else fits.push(item);
  }

  fits.sort((a, b) => a.ramMinGb - b.ramMinGb || a.name.localeCompare(b.name));
  misses.sort((a, b) => a.name.localeCompare(b.name));
  unknown.sort((a, b) => a.name.localeCompare(b.name));
  return { fits, misses, unknown };
}

/** Example role sentences for the machines this box can actually run. */
export function examples(
  verdict: Verdict,
  limit = 3,
): Array<{ id: string; name: string; sentence: string }> {
  const seen = new Set<string>();
  const out: Array<{ id: string; name: string; sentence: string }> = [];
  for (const entry of verdict.fits) {
    for (const line of entry.roleExamples ?? []) {
      if (seen.has(line)) continue;
      seen.add(line);
      out.push({ id: entry.slug, name: entry.name, sentence: line });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/**
 * What to run first: dependency providers before consumers, then smallest
 * requirements first. Capped so the verdict stays a first step, not a migration.
 *
 * A GPU-optional app whose accelerated path is not available on this machine
 * (its gpuAdvice says "cpu") is not a recommendation, and neither is anything
 * that depends on it — those stay in the fits bucket with their note but drop
 * out of the plan. An unmeasured GPU ("unmeasured") stays eligible: unknown is
 * not a no.
 */
export function buildPlan(verdict: Verdict, limit = 4): AssessedEntry[] {
  const blocked = new Set<string>();
  for (const e of verdict.fits) {
    if (e.gpuNeeds && e.gpuAdvice?.state === "cpu") blocked.add(e.slug);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of verdict.fits) {
      if (blocked.has(e.slug)) continue;
      if ((e.depends ?? []).some((d) => blocked.has(d))) {
        blocked.add(e.slug);
        changed = true;
      }
    }
  }
  const candidates = verdict.fits.filter((e) => !blocked.has(e.slug));
  const bySlug = new Map(candidates.map((e) => [e.slug, e]));
  const dependedOn = new Set<string>();
  for (const e of candidates) {
    for (const d of e.depends ?? []) if (bySlug.has(d)) dependedOn.add(d);
  }
  return [...candidates]
    .sort((a, b) => {
      const da = dependedOn.has(a.slug) ? 0 : 1;
      const db = dependedOn.has(b.slug) ? 0 : 1;
      if (da !== db) return da - db;
      if (a.ramMinGb !== b.ramMinGb) return a.ramMinGb - b.ramMinGb;
      return a.name.localeCompare(b.name);
    })
    .slice(0, limit);
}

const INFRA_NAMES: Record<string, string> = {
  postgres: "PostgreSQL",
  mariadb: "MariaDB",
  mysql: "MySQL",
  redis: "Redis",
  sqlite: "SQLite",
  mqtt: "MQTT",
  minio: "MinIO",
  java: "Java",
};

/**
 * Validate a visitor-supplied OpenAI-compatible base URL before a Convex Node
 * action calls it: require HTTPS and block loopback, private LAN and cloud
 * metadata addresses.
 */
export function validateModelBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? "").trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Base URL is not a valid URL — expected something like https://api.openai.com/v1.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Model base URL must use https:// (Convex calls it from the cloud).");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "metadata.google.internal" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    throw new Error(
      "Model base URL must be a public HTTPS host — localhost and private LAN addresses cannot be reached from Convex cloud.",
    );
  }
  return trimmed.replace(/\/+$/, "");
}

/** Expand a list of desired slugs with their fitting transitive dependencies, preserving existing stack order. */
export function stackClosure(
  current: string[],
  additions: string[],
  fitBySlug: Map<string, Pick<CatalogEntry, "slug" | "depends">>,
): string[] {
  const next = [...current];
  const queue = [...additions];
  while (queue.length) {
    const slug = queue.shift() as string;
    if (next.includes(slug)) continue;
    const entry = fitBySlug.get(slug);
    if (!entry) continue;
    next.push(slug);
    for (const dep of entry.depends ?? []) {
      if (fitBySlug.has(dep) && !next.includes(dep)) queue.push(dep);
    }
  }
  return next;
}

/** "postgres" → "PostgreSQL", "caddy" → "Caddy": a slug fit to show a person. */
export function prettySlug(slug: string): string {
  const key = String(slug ?? "").toLowerCase();
  if (INFRA_NAMES[key]) return INFRA_NAMES[key];
  const text = String(slug ?? "");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function joinWords(items: string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function sentenceCase(text: string): string {
  const t = String(text ?? "").trim();
  if (!t) return t;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * One plain-language paragraph for a "run first" step: what the app is for
 * (the catalog's role sentence), what leans on it, what it expects underneath,
 * what it replaces and how the GPU helps — assembled from catalog text and the
 * verdict, never invented.
 */
export function planStory(entry: AssessedEntry, verdict: Verdict): string {
  const parts: string[] = [];
  const role = (entry.roleExamples ?? []).map((s) => String(s).trim()).filter(Boolean)[0];
  if (role) parts.push(/[.!?]$/.test(role) ? role : `${role}.`);

  const consumers = verdict.fits
    .filter((e) => e.slug !== entry.slug && (e.depends ?? []).includes(entry.slug))
    .map((e) => e.name);
  if (consumers.length === 1) {
    parts.push(`${consumers[0]} leans on it, so it goes in before that.`);
  } else if (consumers.length === 2) {
    parts.push(`${consumers[0]} and ${consumers[1]} lean on it, so it goes in before them.`);
  } else if (consumers.length > 2) {
    parts.push(`${consumers[0]}, ${consumers[1]} and ${consumers.length - 2} more lean on it, so it goes in before them.`);
  }

  if (entry.requires.length > 0) {
    parts.push(`It will want ${joinWords(entry.requires.map(prettySlug))} underneath first — infrastructure the catalog does not ship.`);
  }
  if (entry.depends.length > 0) {
    const deps = entry.depends.map((d) => {
      const hit = [...verdict.fits, ...verdict.misses, ...verdict.unknown].find((e) => e.slug === d);
      return hit ? hit.name : prettySlug(d);
    });
    parts.push(`It expects ${joinWords(deps)} to already be running.`);
  }
  if (entry.replaces.length > 0) {
    parts.push(`It takes the place of ${joinWords(entry.replaces)}.`);
  }
  if (entry.gpuAdvice?.text) {
    parts.push(`${sentenceCase(entry.gpuAdvice.text)}.`);
  }
  return parts.join(" ");
}

function fmtN(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** Resource budget for a set of services added to one machine. */
export type StackBudget = {
  ramUsedGb: number;
  ramAvailableGb: number | null;
  ramUsableGb: number | null;
  ramOver: boolean;
  diskUsedGb: number;
  diskAvailableGb: number | null;
  diskOver: boolean;
  coresLargest: number;
  coresSum: number;
  coresAvailable: number | null;
  coresOver: boolean;
  ok: boolean;
};

type ResourceNeed = Pick<CatalogEntry, "ramMinGb" | "diskGb" | "cores">;

/**
 * Sum the service asks against what the survey measured. RAM and disk add up
 * (capacity for RAM, largest internal disk for disk); cores are shared, so the
 * largest single ask is what has to fit. Unmeasured resources never read "over".
 */
export function stackBudget(spec: MachineSpec, entries: ResourceNeed[]): StackBudget {
  const ramUsedGb = Math.round(entries.reduce((a, e) => a + e.ramMinGb, 0) * 100) / 100;
  const diskUsedGb = Math.round(entries.reduce((a, e) => a + e.diskGb, 0) * 100) / 100;
  const coresLargest = entries.reduce((a, e) => Math.max(a, e.cores), 0);
  const coresSum = entries.reduce((a, e) => a + e.cores, 0);
  const ramAvailableGb = spec.ramCapacityGib ?? spec.ramGib;
  const diskAvailableGb = spec.diskGb;
  const coresAvailable = spec.cores;
  const ramOver = ramAvailableGb !== null && ramUsedGb > ramAvailableGb;
  const diskOver = diskAvailableGb !== null && diskUsedGb > diskAvailableGb;
  const coresOver = coresAvailable !== null && coresLargest > coresAvailable;
  return {
    ramUsedGb,
    ramAvailableGb,
    ramUsableGb: spec.ramGib,
    ramOver,
    diskUsedGb,
    diskAvailableGb,
    diskOver,
    coresLargest,
    coresSum,
    coresAvailable,
    coresOver,
    ok: !ramOver && !diskOver && !coresOver,
  };
}

/** Would adding `candidate` on top of `current` still fit the measured resources? */
export function stackFits(
  spec: MachineSpec,
  current: ResourceNeed[],
  candidate: ResourceNeed,
): { ok: boolean; reasons: string[] } {
  const b = stackBudget(spec, [...current, candidate]);
  const reasons: string[] = [];
  if (b.ramOver && b.ramAvailableGb !== null) {
    reasons.push(
      `RAM would reach ${fmtN(b.ramUsedGb)} GiB — this machine has ${fmtN(b.ramAvailableGb)} GiB fitted`,
    );
  }
  if (b.diskOver && b.diskAvailableGb !== null) {
    reasons.push(
      `disk would reach ${fmtN(b.diskUsedGb)} GB — the largest disk here is ${fmtN(b.diskAvailableGb)} GB`,
    );
  }
  if (b.coresOver && b.coresAvailable !== null) {
    reasons.push(
      `needs ${candidate.cores} core${candidate.cores === 1 ? "" : "s"} — this machine has ${b.coresAvailable}`,
    );
  }
  return { ok: reasons.length === 0, reasons };
}

/** Dependency providers first, then smallest requirements first — same order as "what to run first". */
export function orderStack(entries: AssessedEntry[]): AssessedEntry[] {
  const bySlug = new Map(entries.map((e) => [e.slug, e]));
  const dependedOn = new Set<string>();
  for (const e of entries) {
    for (const d of e.depends ?? []) if (bySlug.has(d)) dependedOn.add(d);
  }
  return [...entries].sort((a, b) => {
    const da = dependedOn.has(a.slug) ? 0 : 1;
    const db = dependedOn.has(b.slug) ? 0 : 1;
    if (da !== db) return da - db;
    if (a.ramMinGb !== b.ramMinGb) return a.ramMinGb - b.ramMinGb;
    return a.name.localeCompare(b.name);
  });
}

/**
 * The hand-off plan: a markdown brief an agent can follow to install this stack
 * on this machine — dependency order, measured needs, requirements, upstream
 * links and the summed budget. Every number comes from the survey and catalog.
 */
export function stackPlanText(label: string | null, spec: MachineSpec, stack: AssessedEntry[]): string {
  const ordered = orderStack(stack);
  const b = stackBudget(spec, ordered);
  const nameOf = new Map<string, string>(ordered.map((e) => [e.slug, e.name]));
  const lines: string[] = [];
  lines.push(`# Survey Desk install plan — ${label ?? "this machine"}`);
  lines.push("");
  lines.push(`Machine: ${describe(spec)}`);
  const ramAvail =
    b.ramAvailableGb === null
      ? `${fmtN(b.ramUsedGb)} GiB (machine RAM not measured)`
      : `${fmtN(b.ramUsedGb)} of ${fmtN(b.ramAvailableGb)} GiB fitted` +
        (b.ramUsableGb !== null && Math.abs(b.ramUsableGb - b.ramAvailableGb) >= 0.4
          ? ` (${b.ramUsableGb.toFixed(1)} GiB usable)`
          : "");
  const diskAvail =
    b.diskAvailableGb === null
      ? `${fmtN(b.diskUsedGb)} GB (disk not measured)`
      : `${fmtN(b.diskUsedGb)} of ${fmtN(b.diskAvailableGb)} GB`;
  const coresAvail =
    b.coresAvailable === null
      ? `${b.coresLargest} (cores not measured)`
      : `${b.coresLargest} of ${b.coresAvailable} (cores are shared)`;
  lines.push(`Budget for this stack: RAM ${ramAvail} · disk ${diskAvail} · largest core ask ${coresAvail}`);
  lines.push("");
  lines.push("Install in this order:");
  lines.push("");
  ordered.forEach((e, i) => {
    lines.push(`${i + 1}. ${e.name}`);
    lines.push(`   needs: ${requirement(e)}`);
    if (e.gpuAdvice?.text) lines.push(`   gpu: ${e.gpuAdvice.text}`);
    if (e.replaces.length) lines.push(`   replaces: ${e.replaces.join(", ")}`);
    if (e.depends.length) {
      lines.push(`   depends on: ${e.depends.map((d) => nameOf.get(d) ?? prettySlug(d)).join(", ")}`);
    }
    if (e.requires.length) {
      lines.push(
        `   requires: ${e.requires.map(prettySlug).join(", ")} — infrastructure the catalog does not ship; provide it before this step`,
      );
    }
    if (e.upgrade) lines.push(`   upgrade: ${e.upgrade}`);
    lines.push(`   upstream: ${e.url}`);
    lines.push("");
  });
  lines.push("Notes for the agent:");
  lines.push('- Run the steps in this order; a step\'s "depends on" must be up before that step starts.');
  lines.push('- "requires" is infrastructure the catalog does not ship (databases, caches) — arrange it first.');
  lines.push('- "needs" is the catalog\'s measured requirement; the Budget line sums the whole stack.');
  lines.push("- Every number here comes from the machine's survey and the Survey Desk catalog.");
  return lines.join("\n") + "\n";
}
