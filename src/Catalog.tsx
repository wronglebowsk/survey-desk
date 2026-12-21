import { useMemo, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import * as Sentry from "@sentry/react";
import { api } from "../convex/_generated/api";
import { hasModel, modelArg, type ModelPref } from "./model";
import { errText, fmtDate } from "./types";

const EXAMPLE_URLS = [
  { label: "Linkwarden", url: "https://docs.linkwarden.app/self-hosting/installation" },
  { label: "Calibre-Web", url: "https://github.com/janeczku/calibre-web" },
  { label: "Karakeep", url: "https://docs.karakeep.app/installation/docker" },
];

const ALL_CATEGORIES = [
  "ai",
  "chat",
  "dev",
  "files",
  "home",
  "knowledge",
  "life",
  "making",
  "media",
  "network",
  "ops",
  "play",
  "reading & docs",
];

type Entry = {
  slug: string;
  name: string;
  kind: string;
  category: string | null;
  url: string;
  summary: string;
  ramMinGb: number;
  diskGb: number;
  cores: number;
  gpu: "required" | "optional" | "none";
  gpuNeeds: { purpose: string; vendors: string[]; minVramGb?: number } | null;
  depends: string[];
  requires: string[];
  replaces: string[];
  upgrade: string | null;
  roleExamples: string[];
  sourceUrl: string | null;
  sourceNote: string | null;
  checkedAt: number | null;
  origin: string;
};

type DraftState = {
  slug: string;
  name: string;
  category: string;
  url: string;
  summary: string;
  ramMinGb: string;
  diskGb: string;
  cores: string;
  gpu: "required" | "optional" | "none";
  depends: string;
  requires: string;
  replaces: string;
  roleExample: string;
  sourceUrl: string;
  sourceNote: string;
  scrapedChars: number;
  extractedBy: string;
};

function num(n: number): string {
  return Number.isInteger(n) ? String(n) : String(n);
}

function needs(e: Entry): string {
  const bits = [
    `RAM ${num(e.ramMinGb)} GiB`,
    `disk ${num(e.diskGb)} GB`,
    `${e.cores} core${e.cores === 1 ? "" : "s"}`,
  ];
  if (e.gpu !== "none") bits.push(`GPU ${e.gpu}`);
  return bits.join(" · ");
}

function prettySlug(slug: string): string {
  const names: Record<string, string> = {
    postgres: "PostgreSQL",
    mariadb: "MariaDB",
    mysql: "MySQL",
    redis: "Redis",
    sqlite: "SQLite",
    mqtt: "MQTT",
    minio: "MinIO",
    java: "Java",
  };
  const key = slug.toLowerCase();
  if (names[key]) return names[key];
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

export default function Catalog(props: { pref: ModelPref | null }) {
  const entries = useQuery(api.catalog.list);
  const draftFromUrl = useAction(api.firecrawl.draftFromUrl);
  const addFromFirecrawl = useMutation(api.catalog.addFromFirecrawl);

  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");
  const [docUrl, setDocUrl] = useState("");
  const [crawling, setCrawling] = useState(false);
  const [saving, setSaving] = useState(false);
  const [crawlError, setCrawlError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);

  async function onCrawl(targetUrl: string) {
    const u = targetUrl.trim();
    if (!u || crawling) return;
    setDocUrl(u);
    setCrawlError(null);
    setSavedNotice(null);
    setCrawling(true);
    try {
      const res = await draftFromUrl({
        url: u,
        ...(hasModel(props.pref) ? { model: modelArg(props.pref) } : {}),
      });
      const d = res.draft;
      setDraft({
        slug: d.slug,
        name: d.name,
        category: d.category,
        url: d.url,
        summary: d.summary,
        ramMinGb: String(d.ramMinGb),
        diskGb: String(d.diskGb),
        cores: String(d.cores),
        gpu: d.gpu,
        depends: d.depends.join(", "),
        requires: d.requires.join(", "),
        replaces: d.replaces.join(", "),
        roleExample: d.roleExample,
        sourceUrl: d.sourceUrl,
        sourceNote: d.sourceNote,
        scrapedChars: res.scrapedChars,
        extractedBy: res.extractedBy,
      });
      Sentry.logger.info("Drafted catalog entry via Firecrawl", {
        url: u,
        slug: d.slug,
      });
      Sentry.metrics.count("ui.firecrawl.draft", 1);
    } catch (e) {
      Sentry.captureException(e);
      setCrawlError(errText(e));
    } finally {
      setCrawling(false);
    }
  }

  async function onSaveDraft() {
    if (!draft || saving) return;
    setCrawlError(null);
    setSaving(true);
    try {
      const splitList = (s: string) =>
        s
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      const res = await addFromFirecrawl({
        slug: draft.slug,
        name: draft.name,
        category: draft.category,
        url: draft.url,
        summary: draft.summary,
        ramMinGb: Number(draft.ramMinGb),
        diskGb: Number(draft.diskGb),
        cores: Number(draft.cores),
        gpu: draft.gpu,
        depends: splitList(draft.depends),
        requires: splitList(draft.requires),
        replaces: splitList(draft.replaces),
        roleExample: draft.roleExample,
        sourceUrl: draft.sourceUrl,
        sourceNote: draft.sourceNote,
      });
      Sentry.logger.info("Saved Firecrawl catalog entry", { slug: res.slug });
      Sentry.metrics.count("ui.firecrawl.save", 1);
      setSavedNotice(
        `Saved ${draft.name} (${res.slug}) to the live catalog — every open verdict now judges against it.`,
      );
      setDraft(null);
      setDocUrl("");
    } catch (e) {
      Sentry.captureException(e);
      setCrawlError(errText(e));
    } finally {
      setSaving(false);
    }
  }

  const all = (entries ?? []) as Entry[];
  const nameBySlug = useMemo(() => new Map(all.map((e) => [e.slug, e.name])), [all]);
  const categories = useMemo(
    () => Array.from(new Set(all.map((e) => e.category).filter(Boolean))).sort() as string[],
    [all],
  );

  const needle = q.trim().toLowerCase();
  const shown = all.filter((e) => {
    if (cat !== "all" && e.category !== cat) return false;
    if (!needle) return true;
    return [e.name, e.slug, e.summary, e.category ?? "", ...e.replaces, ...e.requires, ...e.depends]
      .join(" ")
      .toLowerCase()
      .includes(needle);
  });

  return (
    <div className="page catalog">
      <div className="eyebrow">the service catalog</div>
      <h1>What the desk knows how to place</h1>
      <p className="lede">
        {all.length > 0
          ? `${all.length} self-hosted services across ${categories.length} parts of the house`
          : "Every self-hosted service"}{" "}
        — with measured requirements, what each replaces, and what it needs underneath. Every
        verdict is computed against this list.
      </p>

      <section className="card firecrawl-box">
        <div className="card-head">
          <h2>Add an app from a docs or GitHub URL</h2>
          <span className="badge">Firecrawl + Mastra</span>
        </div>
        <p className="lede small">
          Missing a self-hosted service? Paste its docs or README URL — Firecrawl scrapes the page,
          Mastra drafts its hardware minimums for you to review, and saving it updates every open
          verdict live.
        </p>
        <form
          className="ask-row"
          onSubmit={(e) => {
            e.preventDefault();
            void onCrawl(docUrl);
          }}
        >
          <input
            value={docUrl}
            onChange={(e) => setDocUrl(e.target.value)}
            placeholder="https://docs.linkwarden.app/self-hosting/installation"
            spellCheck={false}
            disabled={crawling}
          />
          <button className="btn" type="submit" disabled={crawling || !docUrl.trim()}>
            {crawling ? "Reading with Firecrawl…" : "Read with Firecrawl"}
          </button>
        </form>
        <div className="examples">
          <span className="muted small">Try one:</span>
          {EXAMPLE_URLS.map((ex) => (
            <button
              key={ex.label}
              type="button"
              className="chip clickable"
              disabled={crawling}
              onClick={() => void onCrawl(ex.url)}
            >
              {ex.label}
            </button>
          ))}
        </div>
        {crawlError && <div className="alert small">{crawlError}</div>}
        {savedNotice && <div className="ok-banner">{savedNotice}</div>}

        {draft && (
          <div className="draft-review">
            <div className="card-head">
              <strong>Review draft before saving</strong>
              <span className="badge">
                {draft.scrapedChars.toLocaleString()} chars scraped · {draft.extractedBy}
              </span>
            </div>
            {draft.sourceNote && <p className="draft-note">{draft.sourceNote}</p>}
            <div className="draft-grid">
              <label>
                Name
                <input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                Slug
                <input
                  value={draft.slug}
                  onChange={(e) => setDraft({ ...draft, slug: e.target.value })}
                />
              </label>
              <label>
                Category
                <select
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                >
                  {ALL_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                RAM min (GiB)
                <input
                  type="number"
                  step="0.25"
                  min="0.1"
                  value={draft.ramMinGb}
                  onChange={(e) => setDraft({ ...draft, ramMinGb: e.target.value })}
                />
              </label>
              <label>
                Disk (GB)
                <input
                  type="number"
                  step="1"
                  min="1"
                  value={draft.diskGb}
                  onChange={(e) => setDraft({ ...draft, diskGb: e.target.value })}
                />
              </label>
              <label>
                Cores
                <input
                  type="number"
                  step="1"
                  min="1"
                  value={draft.cores}
                  onChange={(e) => setDraft({ ...draft, cores: e.target.value })}
                />
              </label>
              <label>
                GPU
                <select
                  value={draft.gpu}
                  onChange={(e) =>
                    setDraft({ ...draft, gpu: e.target.value as DraftState["gpu"] })
                  }
                >
                  <option value="none">none</option>
                  <option value="optional">optional</option>
                  <option value="required">required</option>
                </select>
              </label>
              <label>
                Replaces (comma-separated)
                <input
                  value={draft.replaces}
                  onChange={(e) => setDraft({ ...draft, replaces: e.target.value })}
                />
              </label>
              <label>
                Requires infra (comma-separated)
                <input
                  value={draft.requires}
                  onChange={(e) => setDraft({ ...draft, requires: e.target.value })}
                />
              </label>
            </div>
            <label className="draft-full">
              Summary
              <input
                value={draft.summary}
                onChange={(e) => setDraft({ ...draft, summary: e.target.value })}
              />
            </label>
            <label className="draft-full">
              Role sentence
              <input
                value={draft.roleExample}
                onChange={(e) => setDraft({ ...draft, roleExample: e.target.value })}
              />
            </label>
            <div className="modal-actions">
              <button type="button" className="btn ghost" onClick={() => setDraft(null)}>
                Discard
              </button>
              <button
                type="button"
                className="btn"
                disabled={saving}
                onClick={() => void onSaveDraft()}
              >
                {saving ? "Saving…" : "Save to live catalog"}
              </button>
            </div>
          </div>
        )}
      </section>

      <div className="catalog-search">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search… try Google Photos, a printer, a game night, DNS"
          spellCheck={false}
        />
        <span className="muted small">
          {shown.length} of {all.length}
        </span>
      </div>

      {categories.length > 0 && (
        <div className="cat-filter">
          <button
            className={`chip clickable ${cat === "all" ? "chip-on" : ""}`}
            onClick={() => setCat("all")}
          >
            all
          </button>
          {categories.map((c) => (
            <button
              key={c}
              className={`chip clickable ${cat === c ? "chip-on" : ""}`}
              onClick={() => setCat(c)}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      {entries === undefined && <div className="loading">Loading catalog…</div>}

      <div className="catalog-grid">
        {shown.map((e) => (
          <article className="catalog-card" key={e.slug}>
            <div className="catalog-head">
              <h2>
                <a href={e.url} target="_blank" rel="noreferrer">
                  {e.name}
                </a>
              </h2>
              <span className="cat-tag">{e.category ?? "misc"}</span>
            </div>
            <p className="summary">{e.summary}</p>
            <div className="needs">{needs(e)}</div>
            {e.gpuNeeds && (
              <div className="gpu-needs">
                GPU {e.gpu}: {e.gpuNeeds.purpose} on {e.gpuNeeds.vendors.join(" / ")}
                {e.gpuNeeds.minVramGb ? ` · ${e.gpuNeeds.minVramGb}+ GiB VRAM` : ""}
              </div>
            )}
            {e.replaces.length > 0 && (
              <div className="replaces">
                {e.replaces.map((r) => (
                  <span className="chip" key={r}>
                    replaces {r}
                  </span>
                ))}
              </div>
            )}
            <dl className="meta">
              {e.depends.length > 0 && (
                <>
                  <dt>Depends on</dt>
                  <dd>{e.depends.map((d) => nameBySlug.get(d) ?? prettySlug(d)).join(", ")}</dd>
                </>
              )}
              {e.requires.length > 0 && (
                <>
                  <dt>Requires</dt>
                  <dd>{e.requires.map(prettySlug).join(", ")}</dd>
                </>
              )}
              {e.roleExamples.length > 0 && (
                <>
                  <dt>Role example</dt>
                  <dd className="example">“{e.roleExamples[0]}”</dd>
                </>
              )}
              {e.sourceNote && (
                <>
                  <dt>Source note</dt>
                  <dd>{e.sourceNote}</dd>
                </>
              )}
            </dl>
            <div className="catalog-foot">
              <span className={e.origin === "firecrawl" ? "origin-fc" : undefined}>
                {e.origin === "seed" ? "seed entry" : "firecrawl entry"}
                {e.sourceUrl && (
                  <>
                    {" · "}
                    <a href={e.sourceUrl} target="_blank" rel="noreferrer">
                      source
                    </a>
                  </>
                )}
                {e.checkedAt && <> · {fmtDate(e.checkedAt)}</>}
              </span>
              {e.upgrade && <span>upgrade: {e.upgrade}</span>}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
