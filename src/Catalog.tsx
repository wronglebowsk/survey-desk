import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../convex/_generated/api";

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
  checkedAt: number | null;
  origin: string;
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

export default function Catalog() {
  const entries = useQuery(api.catalog.list);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState<string>("all");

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
            </dl>
            <div className="catalog-foot">
              <span>{e.origin === "seed" ? "seed entry" : `${e.origin} entry`}</span>
              {e.upgrade && <span>upgrade: {e.upgrade}</span>}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
