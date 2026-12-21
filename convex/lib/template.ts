/**
 * The baseline verdict narrative, written in code.
 *
 * Every word here is assembled from measured facts — nothing is invented. It
 * is stored with every survey so the verdict is complete before any model is
 * added; a visitor's own model can redraft it in prose via `desk.explain`.
 */
import type { MachineSpec, StackBudget } from "./assess";

export type DeskContext = {
  id: string;
  label: string | null;
  describe: string;
  spec: MachineSpec;
  unread: string[];
  unmeasured: string[];
  fits: Array<{ slug: string; name: string; needs: string; depends: string[]; replaces: string[]; gpu?: string | null }>;
  misses: Array<{ slug: string; name: string; needs: string; replaces: string[]; why: string[]; gpu?: string | null }>;
  unknown: Array<{ slug: string; name: string; needs: string; replaces: string[]; unknown: string[]; gpu?: string | null }>;
  plan: Array<{
    slug: string;
    name: string;
    needs: string;
    replaces: string[];
    requires: string[];
    why: string[];
    gpu?: string | null;
    story?: string;
  }>;
  stack?: string[];
  budget?: StackBudget;
  examples: Array<{ name: string; sentence: string }>;
  counts: { catalog: number; fits: number; misses: number; unknown: number };
};

function joinNames(items: Array<{ name: string }>, max = 2): string {
  const names = items.slice(0, max).map((i) => i.name);
  if (names.length === 0) return "";
  if (names.length === 1) return names[0];
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

function listWords(items: string[]): string {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  return items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
}

function missingBits(c: DeskContext): string[] {
  return c.unmeasured.length ? c.unmeasured : c.unread;
}

/** A plain-language verdict assembled entirely from measured facts. */
export function templateNarrative(c: DeskContext): string {
  const { counts: n } = c;
  const opener = c.label ? `${c.label}: ` : "";
  const specLine = `${opener}${c.describe}.`;
  const missing = missingBits(c);

  if (n.fits === 0 && n.misses === 0) {
    const need = missing.length ? listWords(missing) : "the required readings";
    return (
      `${specLine} None of the ${n.catalog} apps in the catalog could be judged: ` +
      `each needs a reading of ${need}, and this survey does not have one. ` +
      `That is a missing reading, not a no — re-run the collector on the machine to fill it in.`
    );
  }

  const parts: string[] = [specLine];
  if (n.fits === n.catalog) {
    parts.push(`Every app in the catalog (${n.catalog}) fits this machine.`);
  } else if (n.fits === 0) {
    parts.push(`None of the ${n.catalog} catalog apps fit this machine.`);
  } else {
    parts.push(`${n.fits} of ${n.catalog} catalog apps fit this machine.`);
  }

  if (c.misses.length > 0) {
    const top = c.misses.slice(0, 2);
    const lines = top.map((m) => `${m.name} (${m.why[0] ?? "requirements not met"})`);
    const more = c.misses.length > top.length ? `, and ${c.misses.length - top.length} more` : "";
    parts.push(`Not a fit: ${lines.join("; ")}${more}.`);
  }

  if (c.unknown.length > 0) {
    const why = missing.length ? listWords(missing) : "one required reading";
    parts.push(
      `${c.unknown.length} app${c.unknown.length === 1 ? "" : "s"} could not be judged because ${why} was not measured — ` +
        `${joinNames(c.unknown, 3)}${c.unknown.length > 3 ? " and others" : ""}.`,
    );
  }

  if (c.plan.length > 0) {
    const first = c.plan[0];
    parts.push(
      `A sensible first service is ${first.name}` +
        (first.replaces.length ? ` — it replaces ${listWords(first.replaces)}` : "") +
        ".",
    );
  }

  return parts.join(" ");
}
