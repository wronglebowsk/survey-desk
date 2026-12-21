/**
 * The desk without a model.
 *
 * Every word here is assembled from measured facts — nothing is invented, so
 * the app is complete when no model is connected and a model's draft is a
 * richer version of the same shape, not a prerequisite for it.
 */
import type { MachineSpec } from "./assess";

export type DeskContext = {
  id: string;
  label: string | null;
  describe: string;
  spec: MachineSpec;
  unread: string[];
  unmeasured: string[];
  fits: Array<{ slug: string; name: string; needs: string; replaces: string[] }>;
  misses: Array<{ slug: string; name: string; needs: string; why: string[] }>;
  unknown: Array<{ slug: string; name: string; needs: string; unknown: string[] }>;
  plan: Array<{
    slug: string;
    name: string;
    needs: string;
    replaces: string[];
    requires: string[];
    why: string[];
  }>;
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
      `That is a missing reading, not a no — re-run the survey on a Linux box to fill it in.`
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

function squash(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function findApp(question: string, c: DeskContext) {
  const q = squash(question);
  const all = [
    ...c.fits.map((e) => ({ kind: "fits" as const, e })),
    ...c.misses.map((e) => ({ kind: "misses" as const, e })),
    ...c.unknown.map((e) => ({ kind: "unknown" as const, e })),
  ];
  for (const item of all) {
    if (q.includes(squash(item.e.name)) || q.includes(squash(item.e.slug))) return item;
  }
  return null;
}

/** A deterministic answer used when no model is connected. */
export function templateAnswer(question: string, c: DeskContext): string {
  const hit = findApp(question, c);
  if (hit) {
    if (hit.kind === "fits") {
      return (
        `${hit.e.name} fits: it needs ${hit.e.needs}, and this machine meets every requirement that was measured.` +
        (hit.e.replaces.length ? ` It replaces ${listWords(hit.e.replaces)}.` : "")
      );
    }
    if (hit.kind === "misses") {
      const m = hit.e as { why: string[]; needs: string };
      return `${hit.e.name} does not fit: ${m.why.join("; ")}. It needs ${m.needs}.`;
    }
    const u = hit.e as { unknown: string[]; needs: string };
    return (
      `${hit.e.name} is undecided, not a no: ${listWords(u.unknown)} ${u.unknown.length === 1 ? "was" : "were"} not measured in this survey, ` +
      `so the desk will not call it a miss. It needs ${u.needs}.`
    );
  }
  const q = question.toLowerCase();
  if (/(first|start|run|deploy|install|next)/.test(q) && c.plan.length > 0) {
    return (
      `Start with ${c.plan[0].name} (${c.plan[0].needs}). ` +
      `Then: ${c.plan
        .slice(1)
        .map((p) => p.name)
        .join(", ") || "nothing else is needed yet"}.`
    );
  }
  if (/(fit|run|host|can it|what can)/.test(q)) {
    return c.fits.length
      ? `It fits ${c.fits.length} of ${c.counts.catalog} catalog apps: ${listWords(c.fits.map((f) => f.name).slice(0, 12))}. ` +
          (c.misses.length ? `Not a fit: ${c.misses.map((m) => m.name).join(", ")}.` : "")
      : `None of the ${c.counts.catalog} catalog apps fit on the readings this survey has.`;
  }
  if (/(unknown|not measured|missing|could not tell)/.test(q)) {
    const miss = missingBits(c);
    return c.unknown.length
      ? `${c.unknown.length} app${c.unknown.length === 1 ? "" : "s"} could not be judged because ${listWords(miss)} ${miss.length === 1 ? "was" : "were"} not measured: ${c.unknown
          .map((u) => `${u.name} (${u.unknown.join(", ")})`)
          .join("; ")}.`
      : "Every prerequisite the catalog asks about was measured in this survey.";
  }
  if (c.examples.length > 0) {
    return `This desk has no model connected, so here is the measured summary: ${c.describe}. ${c.counts.fits} of ${c.counts.catalog} catalog apps fit. Connect a model (top right) to ask follow-up questions, or try: "What can it run?"`;
  }
  return `This desk has no model connected, so here is the measured summary: ${c.describe}. ${c.counts.fits} of ${c.counts.catalog} catalog apps fit.`;
}
