import { expect, test } from "vitest";
import m1 from "../public/samples/m1-mini.json";
import desktop from "../public/samples/desktop.json";
import partial from "../public/samples/partial.json";
import onelv from "../public/samples/258v.json";
import n100 from "../public/samples/n100.json";
import { assess, buildPlan, describe as describeSpec, machine, unmeasured } from "../convex/lib/assess";
import { CATALOG_SEED } from "../convex/catalogData";

test("the macOS sample reads the Mac mini and fits the catalog", () => {
  const spec = machine(m1);
  expect(describeSpec(spec)).toBe(
    "RAM 7.5 GiB usable (8 GiB fitted) · disk 251 GB · 8 cores · GPU Apple M1 (8 GPU cores)",
  );
  const v = assess(m1, CATALOG_SEED);
  expect(v.unknown).toHaveLength(0);
  expect(v.misses).toHaveLength(0);
  expect(v.fits).toHaveLength(CATALOG_SEED.length);
  const ollama = v.fits.find((e) => e.slug === "ollama");
  expect(ollama?.gpuAdvice).toEqual({ state: "accelerated", text: "LLM inference on Apple M1 (8 GPU cores)" });
  const frigate = v.fits.find((e) => e.slug === "frigate");
  expect(frigate?.gpuAdvice?.state).toBe("cpu");
});

test("the Windows sample reads the desktop and fits the catalog", () => {
  const spec = machine(desktop);
  expect(describeSpec(spec)).toBe(
    "RAM 63.7 GiB usable · disk 4001 GB · 16 cores · GPU NVIDIA GeForce RTX 5070 Ti (15.9 GiB) + Intel UHD Graphics 770",
  );
  const v = assess(desktop, CATALOG_SEED);
  expect(v.unknown).toHaveLength(0);
  expect(v.misses).toHaveLength(0);
  expect(v.fits).toHaveLength(CATALOG_SEED.length);
  const ollama = v.fits.find((e) => e.slug === "ollama");
  expect(ollama?.gpuAdvice).toEqual({
    state: "accelerated",
    text: "LLM inference on NVIDIA GeForce RTX 5070 Ti (15.9 GiB)",
  });
  const jellyfin = v.fits.find((e) => e.slug === "jellyfin");
  expect(jellyfin?.gpuAdvice?.state).toBe("accelerated");
});

test("an Intel iGPU gets a CPU-path note for Ollama, not a false acceleration", () => {
  const v = assess(onelv, CATALOG_SEED);
  const ollama = v.fits.find((e) => e.slug === "ollama");
  expect(ollama?.gpuAdvice?.state).toBe("cpu");
  expect(ollama?.gpuAdvice?.text).toContain("no NVIDIA / AMD / APPLE GPU for LLM inference");
  const jellyfin = v.fits.find((e) => e.slug === "jellyfin");
  expect(jellyfin?.gpuAdvice?.state).toBe("accelerated");
});

test("the partial sample lands every service in could-not-tell", () => {
  const spec = machine(partial);
  expect(unmeasured(spec)).toEqual(["RAM", "disk", "cores", "GPU"]);
  const v = assess(partial, CATALOG_SEED);
  expect(v.fits).toHaveLength(0);
  expect(v.misses).toHaveLength(0);
  expect(v.unknown).toHaveLength(CATALOG_SEED.length);
  const ollama = v.unknown.find((e) => e.slug === "ollama");
  expect(ollama?.gpuAdvice).toEqual({ state: "unmeasured", text: "GPU not measured" });
});

test("the n100 gets no Ollama recommendation — its Intel iGPU cannot accelerate it", () => {
  const v = assess(n100, CATALOG_SEED);
  const plan = buildPlan(v).map((e) => e.slug);
  expect(plan).not.toContain("ollama");
  expect(plan).not.toContain("open-webui");
  expect(plan).toContain("caddy");
  const desktopPlan = buildPlan(assess(desktop, CATALOG_SEED)).map((e) => e.slug);
  expect(desktopPlan).toContain("ollama");
});
