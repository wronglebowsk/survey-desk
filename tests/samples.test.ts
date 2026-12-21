import { expect, test } from "vitest";
import m1 from "../public/samples/m1-mini.json";
import desktop from "../public/samples/desktop.json";
import partial from "../public/samples/partial.json";
import { assess, describe as describeSpec, machine, unmeasured } from "../convex/lib/assess";
import { CATALOG_SEED } from "../convex/catalogData";

test("the macOS sample reads the Mac mini and fits the catalog", () => {
  const spec = machine(m1);
  expect(describeSpec(spec)).toBe("RAM 7.5 GiB usable (8 GiB fitted) · disk 251 GB · 8 cores · GPU present");
  const v = assess(m1, CATALOG_SEED);
  expect(v.unknown).toHaveLength(0);
  expect(v.misses).toHaveLength(0);
  expect(v.fits).toHaveLength(CATALOG_SEED.length);
});

test("the Windows sample reads the desktop and fits the catalog", () => {
  const spec = machine(desktop);
  expect(describeSpec(spec)).toBe("RAM 63.7 GiB usable · disk 4001 GB · 16 cores · GPU present");
  const v = assess(desktop, CATALOG_SEED);
  expect(v.unknown).toHaveLength(0);
  expect(v.misses).toHaveLength(0);
  expect(v.fits).toHaveLength(CATALOG_SEED.length);
});

test("the partial sample lands every service in could-not-tell", () => {
  const spec = machine(partial);
  expect(unmeasured(spec)).toEqual(["RAM", "disk", "cores", "GPU"]);
  const v = assess(partial, CATALOG_SEED);
  expect(v.fits).toHaveLength(0);
  expect(v.misses).toHaveLength(0);
  expect(v.unknown).toHaveLength(CATALOG_SEED.length);
});
