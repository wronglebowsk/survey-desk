import { expect, test } from "vitest";
import { CATALOG_SEED } from "../convex/catalogData";

test("catalog seed is well-formed: unique slugs, resolvable depends, sane numbers", () => {
  const slugs = new Set<string>();
  for (const e of CATALOG_SEED) {
    expect(e.slug, `slug ${e.slug}`).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(slugs.has(e.slug), `duplicate slug ${e.slug}`).toBe(false);
    slugs.add(e.slug);
    expect(e.name.length, `name for ${e.slug}`).toBeGreaterThan(1);
    expect(e.url, `url for ${e.slug}`).toMatch(/^https:\/\//);
    expect(e.summary.length, `summary for ${e.slug}`).toBeGreaterThan(20);
    expect(e.ramMinGb, `ram for ${e.slug}`).toBeGreaterThan(0);
    expect(e.diskGb, `disk for ${e.slug}`).toBeGreaterThan(0);
    expect(e.cores, `cores for ${e.slug}`).toBeGreaterThanOrEqual(1);
    expect(["required", "optional", "none"]).toContain(e.gpu);
    expect(e.replaces.length, `replaces for ${e.slug}`).toBeGreaterThan(0);
    expect(e.roleExamples.length, `role example for ${e.slug}`).toBeGreaterThan(0);
  }
  // depends names only catalog entries — a dangling name would be a promise with nothing behind it
  for (const e of CATALOG_SEED) {
    for (const d of e.depends) {
      expect(slugs.has(d), `${e.slug} depends on missing ${d}`).toBe(true);
    }
  }
  expect(CATALOG_SEED.length).toBeGreaterThanOrEqual(30);
});

test("catalog covers distinct households, not only servers", () => {
  const categories = new Set(CATALOG_SEED.map((e) => e.category));
  for (const e of CATALOG_SEED) {
    expect(e.category, `category for ${e.slug}`).toBeTruthy();
  }
  expect(categories.size).toBeGreaterThanOrEqual(10);
  const text = CATALOG_SEED.map((e) => [...e.replaces, e.summary].join(" ")).join(" ").toLowerCase();
  for (const word of ["photos", "password", "budget", "recipe", "camera", "comics", "printer", "vpn", "podcast", "3d printer"]) {
    expect(text, `expected the catalog to cover ${word}`).toContain(word);
  }
});
