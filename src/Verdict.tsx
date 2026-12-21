import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import * as Sentry from "@sentry/react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { Link } from "./router";
import { hasModel, modelArg, type ModelPref } from "./model";
import { errText, fmtDate } from "./types";

/** One-click asks that work for any survey — the first suggests and builds a live stack. */
const SUGGEST_PROMPT =
  "Suggest the best 2 or 3 services for this machine from what you measured, and add them to this machine's stack.";

const SUGGESTIONS = [
  "I want a photo library and Minecraft — build my stack",
  "What misses on this machine and why?",
  "What was not measured?",
];

/** Buckets show this many cards before a "Show all" toggle. */
const BUCKET_LIMIT = 6;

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

function prettySlug(slug: string): string {
  const key = slug.toLowerCase();
  if (INFRA_NAMES[key]) return INFRA_NAMES[key];
  return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : slug;
}

function fmt(n: number): string {
  return String(Math.round(n * 100) / 100);
}

function Meter(props: {
  label: string;
  used: number;
  available: number | null;
  unit: string;
  over: boolean;
  extra?: string;
}) {
  const pct = props.available && props.available > 0 ? Math.min(100, (props.used / props.available) * 100) : 0;
  return (
    <div className={`meter ${props.over ? "over" : ""}`}>
      <div className="meter-head">
        <span className="meter-label">{props.label}</span>
        <span className="meter-value">
          {props.available === null
            ? `${fmt(props.used)} ${props.unit} · not measured`
            : `${fmt(props.used)} / ${fmt(props.available)} ${props.unit}${props.over ? " — over" : ""}`}
        </span>
      </div>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
      {props.extra && <div className="meter-extra">{props.extra}</div>}
    </div>
  );
}

export default function Verdict(props: {
  id: string;
  pref: ModelPref | null;
  siteModelReady: boolean;
  siteModelName: string | null;
  openModel: () => void;
}) {
  const surveyId = props.id as Id<"surveys">;
  const verdict = useQuery(api.surveys.verdict, { id: surveyId });
  const messages = useQuery(api.chat.list, { surveyId });
  const setStack = useMutation(api.surveys.setStack);
  const ask = useAction(api.desk.ask);
  const explain = useAction(api.desk.explain);

  const [stackError, setStackError] = useState<string | null>(null);
  const [copiedPlan, setCopiedPlan] = useState(false);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  /** A message typed before a model was added — sent as soon as one is. */
  const [pendingAsk, setPendingAsk] = useState<string | null>(null);
  const [redrafting, setRedrafting] = useState(false);
  const explained = useRef<Set<string>>(new Set());
  const [expanded, setExpanded] = useState({ fits: false, misses: false, unknown: false });

  useEffect(() => {
    if (!verdict) return;
    Sentry.setContext("survey", {
      id: verdict.id,
      source: verdict.source,
      label: verdict.label,
      fits: verdict.counts.fits,
      misses: verdict.counts.misses,
      unknown: verdict.counts.unknown,
    });
  }, [verdict]);

  // When a model is added, redraft the baseline verdict narrative with it (once).
  useEffect(() => {
    if (!verdict || !hasModel(props.pref)) return;
    if (verdict.narrativeBy && verdict.narrativeBy !== "template") return;
    const pref = props.pref;
    const key = `${verdict.id}|${pref.baseUrl}|${pref.model}`;
    if (explained.current.has(key)) return;
    explained.current.add(key);
    setRedrafting(true);
    explain({ surveyId, model: modelArg(pref) })
      .catch((e) => Sentry.captureException(e))
      .finally(() => setRedrafting(false));
  }, [verdict, props.pref, explain, surveyId]);

  // A message typed before a model was ready goes out the moment one is available.
  useEffect(() => {
    const ready = hasModel(props.pref) || props.siteModelReady;
    if (!ready || !pendingAsk || asking) return;
    const text = pendingAsk;
    setPendingAsk(null);
    void onAsk(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pref, props.siteModelReady, pendingAsk, asking]);

  if (verdict === undefined) {
    return (
      <div className="page">
        <div className="loading">Reading the survey…</div>
      </div>
    );
  }
  if (verdict === null) {
    return (
      <div className="page">
        <div className="card">
          <h2>No such survey</h2>
          <p className="muted">
            This link does not match a survey on the desk. <Link to="/">Start again</Link>.
          </p>
        </div>
      </div>
    );
  }

  const agentReady = hasModel(props.pref) || props.siteModelReady;

  async function onAsk(q: string) {
    const text = q.trim();
    if (!text || asking) return;
    if (!agentReady) {
      // Keep the message and ask for a model; it sends as soon as one is saved.
      setPendingAsk(text);
      setQuestion("");
      setChatError(null);
      props.openModel();
      return;
    }
    setQuestion("");
    setAsking(true);
    setChatError(null);
    try {
      await ask({
        surveyId,
        question: text,
        ...(hasModel(props.pref) ? { model: modelArg(props.pref) } : {}),
      });
      Sentry.logger.info("Submitted desk question", {
        surveyId: String(surveyId),
        mode: hasModel(props.pref) ? "byo" : "demo",
      });
      Sentry.metrics.count("ui.desk.ask", 1);
    } catch (e) {
      Sentry.captureException(e);
      setChatError(errText(e));
    } finally {
      setAsking(false);
    }
  }

  async function onRedraft() {
    if (redrafting || !agentReady) return;
    setRedrafting(true);
    setChatError(null);
    try {
      const res = await explain({
        surveyId,
        ...(hasModel(props.pref) ? { model: modelArg(props.pref) } : {}),
      });
      if (!res.ok && res.error) setChatError(res.error);
    } catch (e) {
      Sentry.captureException(e);
      setChatError(errText(e));
    } finally {
      setRedrafting(false);
    }
  }

  const stack = (verdict.stack ?? []) as string[];
  const stackSet = new Set(stack);
  const fitBySlug = new Map(verdict.fits.map((e) => [e.slug, e] as const));
  const stackPlan = verdict.stackPlan ?? [];
  const budget = verdict.budget;
  const agentPlan: string | null = verdict.agentPlan ?? null;

  function closure(slugs: string[]): string[] {
    const next = [...stack];
    const queue = [...slugs];
    while (queue.length) {
      const s0 = queue.shift() as string;
      if (next.includes(s0)) continue;
      const e = fitBySlug.get(s0);
      if (!e) continue;
      next.push(s0);
      for (const d of e.depends ?? []) if (fitBySlug.has(d) && !next.includes(d)) queue.push(d);
    }
    return next;
  }

  async function onAddMany(slugs: string[]) {
    setStackError(null);
    const next = closure(slugs);
    if (next.length === stack.length) return;
    try {
      const res = await setStack({ id: surveyId, stack: next });
      if (!res.ok) setStackError(res.error ?? "That would not fit on this machine.");
      else {
        Sentry.logger.info("Updated machine stack", {
          surveyId: String(surveyId),
          size: res.stack.length,
        });
        Sentry.metrics.count("ui.stack.add", 1);
      }
    } catch (e) {
      Sentry.captureException(e);
      setStackError(errText(e));
    }
  }

  async function onRemove(slug: string) {
    setStackError(null);
    const dependents = stackPlan
      .filter((p) => p.slug !== slug && (p.depends ?? []).includes(slug))
      .map((p) => p.name);
    const name = fitBySlug.get(slug)?.name ?? slug;
    if (dependents.length > 0) {
      setStackError(
        `${dependents.join(" and ")} depend${dependents.length === 1 ? "s" : ""} on ${name} — remove ${
          dependents.length === 1 ? "it" : "them"
        } first.`,
      );
      return;
    }
    try {
      const res = await setStack({ id: surveyId, stack: stack.filter((x) => x !== slug) });
      if (!res.ok) setStackError(res.error ?? "Could not update the stack.");
    } catch (e) {
      Sentry.captureException(e);
      setStackError(errText(e));
    }
  }

  async function copyPlan() {
    if (!agentPlan) return;
    try {
      await navigator.clipboard.writeText(agentPlan);
      setCopiedPlan(true);
      setTimeout(() => setCopiedPlan(false), 1600);
    } catch {
      setStackError("Clipboard is blocked — select the plan text and copy it by hand.");
    }
  }

  const modelLine = hasModel(props.pref)
    ? props.pref.model.trim()
    : props.siteModelReady
      ? "demo (bring yours)"
      : "no model yet";
  const narrativeBy = verdict.narrativeBy ?? null;
  const narrativeIsTemplate = !narrativeBy || narrativeBy === "template";

  return (
    <div className="page verdict">
      <div className="v-top">
        <div>
          <div className="eyebrow">
            survey · {verdict.source} · {fmtDate(verdict.createdAt)}
          </div>
          <h1>{verdict.label ?? "This machine"}</h1>
          <p className="spec-line">{verdict.describe}</p>
        </div>
        <div className="v-stats">
          <div className="stat fit">
            <strong>{verdict.counts.fits}</strong>
            <span>fit</span>
          </div>
          <div className="stat miss">
            <strong>{verdict.counts.misses}</strong>
            <span>miss</span>
          </div>
          <div className="stat unk">
            <strong>{verdict.counts.unknown}</strong>
            <span>could not tell</span>
          </div>
          <div className="stat total">
            <strong>{verdict.counts.catalog}</strong>
            <span>in catalog</span>
          </div>
        </div>
      </div>

      <section className="card desk">
        <div className="card-head">
          <h2>Tell the desk what you want to do</h2>
          <button className="link-btn" onClick={props.openModel}>
            model: {modelLine}
          </button>
        </div>
        <p className="lede small">
          The survey is in. Say what this machine should become — a photo library, a Minecraft
          server for the kids, a VPN you can reach home from — and the desk wires it to what it
          measured. Or let it suggest from the readings below.
        </p>

        <div className="chat">
          {(messages ?? []).length === 0 && !asking && (
            <p className="muted small">
              No conversation yet. The desk answers from the same measured facts and tools — a model
              phrases the answer, it never invents a number.
            </p>
          )}
          {(messages ?? []).map((m) => (
            <div className={`msg ${m.role}`} key={m.id}>
              <span className="msg-text">{m.text}</span>
              {m.role === "assistant" && m.model && <span className="msg-model">{m.model}</span>}
            </div>
          ))}
          {asking && <div className="msg assistant pending">Thinking…</div>}
        </div>
        {chatError && <div className="alert small">{chatError}</div>}

        <form
          className="ask-row"
          onSubmit={(e) => {
            e.preventDefault();
            void onAsk(question);
          }}
        >
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="I want it to replace Google Photos and Dropbox, and run a Minecraft server for the kids…"
            maxLength={1000}
            disabled={asking}
          />
          <button className="btn" type="submit" disabled={asking || !question.trim()}>
            Tell the desk
          </button>
        </form>

        <div className="examples">
          <button
            className="chip clickable chip-primary"
            onClick={() => void onAsk(SUGGEST_PROMPT)}
            disabled={asking}
          >
            Suggest &amp; build a stack
          </button>
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              className="chip clickable"
              onClick={() => void onAsk(s)}
              disabled={asking}
            >
              {s}
            </button>
          ))}
        </div>

        {!agentReady && (
          <div className="model-gate">
            <p>
              {pendingAsk
                ? `Your message is held: “${pendingAsk.slice(0, 120)}”. Add a model and it sends straight away.`
                : "Answers come from a model you add — any HTTPS OpenAI-compatible endpoint; your key stays in this browser. The verdict below stands on its own without one."}
            </p>
            <button className="btn" onClick={props.openModel}>
              Add a model
            </button>
          </div>
        )}
      </section>

      <section className="card narrative">
        <div className="card-head">
          <h2>What this machine can be</h2>
          <div className="narrative-head-right">
            <span className="badge" title="Who wrote this paragraph">
              {redrafting
                ? "model is drafting…"
                : narrativeIsTemplate
                  ? "code draft"
                  : `drafted by ${narrativeBy}`}
            </span>
            {narrativeIsTemplate && agentReady && !redrafting && (
              <button className="link-btn" onClick={() => void onRedraft()}>
                Redraft with AI
              </button>
            )}
          </div>
        </div>
        {verdict.narrative ? (
          <p className="narrative-text">{verdict.narrative}</p>
        ) : (
          <p className="muted">The desk is drafting the plain-language verdict…</p>
        )}
        <p className="fineprint">
          Every number in this verdict is computed from the survey; a model may phrase it, never
          invent it. Without a redraft this paragraph is assembled in code from the same facts.
        </p>
      </section>

      <section className="card stack">
        <div className="card-head">
          <h2>This machine's stack</h2>
          <span className="badge">
            {stack.length === 0
              ? "nothing added yet"
              : `${stack.length} service${stack.length === 1 ? "" : "s"}`}
          </span>
        </div>
        {stack.length === 0 ? (
          <>
            <p className="lede small">
              A machine can do more than one job. Add services from “What to run first” or the Fits
              list below — the desk keeps a running budget and tells you when this machine would run
              out.
            </p>
            {verdict.plan.length > 0 && (
              <button className="btn" onClick={() => void onAddMany(verdict.plan.map((x) => x.slug))}>
                Add the suggested plan
              </button>
            )}
          </>
        ) : (
          <>
            <div className="meters">
              <Meter
                label="RAM"
                used={budget.ramUsedGb}
                available={budget.ramAvailableGb}
                unit="GiB"
                over={budget.ramOver}
                extra={
                  budget.ramUsableGb !== null &&
                  budget.ramAvailableGb !== null &&
                  Math.abs(budget.ramUsableGb - budget.ramAvailableGb) >= 0.4
                    ? `${budget.ramUsableGb.toFixed(1)} GiB usable after the OS`
                    : undefined
                }
              />
              <Meter
                label="Disk"
                used={budget.diskUsedGb}
                available={budget.diskAvailableGb}
                unit="GB"
                over={budget.diskOver}
              />
              <Meter
                label="Cores"
                used={budget.coresLargest}
                available={budget.coresAvailable}
                unit="cores"
                over={budget.coresOver}
                extra="largest single ask — the services share cores"
              />
            </div>
            <ul className="stack-list">
              {stackPlan.map((x) => (
                <li key={x.slug}>
                  <div className="stack-row">
                    <div>
                      <span className="stack-name">{x.name}</span>{" "}
                      <span className="app-needs">{x.needs}</span>
                    </div>
                    <button className="link-btn" onClick={() => void onRemove(x.slug)}>
                      Remove
                    </button>
                  </div>
                  {x.gpu && <div className={`gpu-note ${x.gpu.state}`}>{x.gpu.text}</div>}
                  {x.requires.length > 0 && (
                    <div className="stack-requires">
                      Needs {x.requires.map(prettySlug).join(", ")} underneath — not shipped by the catalog
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {stackError && <div className="alert small">{stackError}</div>}
        {agentPlan && (
          <div className="agent-plan">
            <div className="card-head">
              <h2>Hand this plan to your agent</h2>
              <button className="btn" onClick={() => void copyPlan()}>
                {copiedPlan ? "Copied" : "Copy plan"}
              </button>
            </div>
            <p className="muted small">
              A markdown brief for an agent on this machine: install order, measured needs,
              dependencies, upstream links and the summed budget.
            </p>
            <pre className="plan-text">{agentPlan}</pre>
          </div>
        )}
      </section>

      <section className="card plan">
        <h2>What to run first</h2>
        {verdict.plan.length === 0 ? (
          <p className="muted">
            No catalog app fits on the readings this survey has
            {verdict.unmeasured.length > 0
              ? ` (not measured: ${verdict.unmeasured.join(", ")})`
              : ""}.
          </p>
        ) : (
          <ol className="plan-list">
            {verdict.plan.map((p) => (
              <li key={p.slug}>
                <div className="plan-name">{p.name}</div>
                {p.story && <p className="plan-story">{p.story}</p>}
                <div className="app-needs">{p.needs}</div>
                <div className="plan-actions">
                  {stackSet.has(p.slug) ? (
                    <span className="badge">in stack ✓</span>
                  ) : (
                    <button className="link-btn" onClick={() => void onAddMany([p.slug])}>
                      + Add to stack
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="buckets">
        <div className="bucket-col fits">
          <h2>
            Fits <span className="count">{verdict.counts.fits}</span>
          </h2>
          {verdict.fits.length === 0 && <p className="muted small">Nothing fits on these readings.</p>}
          {(expanded.fits ? verdict.fits : verdict.fits.slice(0, BUCKET_LIMIT)).map((e) => (
            <article className="app-card" key={e.slug}>
              <div className="app-name">{e.name}</div>
              <div className="app-needs">{e.needs}</div>
              <p className="app-summary">{e.summary}</p>
              {e.gpu && (
                <div className={`gpu-note ${e.gpu.state}`}>{e.gpu.text}</div>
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
              <div className="app-actions">
                {stackSet.has(e.slug) ? (
                  <span className="badge">in stack ✓</span>
                ) : (
                  <button className="link-btn" onClick={() => void onAddMany([e.slug])}>
                    + Add to stack
                  </button>
                )}
              </div>
            </article>
          ))}
          {verdict.fits.length > BUCKET_LIMIT && (
            <button
              className="link-btn bucket-more"
              onClick={() => setExpanded((s) => ({ ...s, fits: !s.fits }))}
            >
              {expanded.fits ? "Show fewer" : `Show all ${verdict.fits.length}`}
            </button>
          )}
        </div>

        <div className="bucket-col misses">
          <h2>
            Close but not a fit <span className="count">{verdict.counts.misses}</span>
          </h2>
          {(expanded.misses ? verdict.misses : verdict.misses.slice(0, BUCKET_LIMIT)).map((e) => (
            <article className="app-card" key={e.slug}>
              <div className="app-name">{e.name}</div>
              <div className="app-needs">{e.needs}</div>
              <ul className="why">
                {e.why.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
              {e.gpu && (
                <div className={`gpu-note ${e.gpu.state}`}>{e.gpu.text}</div>
              )}
            </article>
          ))}
          {verdict.misses.length > BUCKET_LIMIT && (
            <button
              className="link-btn bucket-more"
              onClick={() => setExpanded((s) => ({ ...s, misses: !s.misses }))}
            >
              {expanded.misses ? "Show fewer" : `Show all ${verdict.misses.length}`}
            </button>
          )}
        </div>

        <div className="bucket-col unknown">
          <h2>
            Could not tell <span className="count">{verdict.counts.unknown}</span>
          </h2>
          {verdict.unknown.length > 0 && (
            <p className="muted small">
              Not a no.{" "}
              {verdict.unmeasured.length > 0
                ? `Not measured: ${verdict.unmeasured.join(", ")}.`
                : ""}
            </p>
          )}
          {(expanded.unknown ? verdict.unknown : verdict.unknown.slice(0, BUCKET_LIMIT)).map((e) => (
            <article className="app-card" key={e.slug}>
              <div className="app-name">{e.name}</div>
              <div className="app-needs">{e.needs}</div>
              <ul className="why unknown-why">
                {e.unknown.map((u) => (
                  <li key={u}>{u} not measured</li>
                ))}
              </ul>
              {e.gpu && (
                <div className={`gpu-note ${e.gpu.state}`}>{e.gpu.text}</div>
              )}
            </article>
          ))}
          {verdict.unknown.length > BUCKET_LIMIT && (
            <button
              className="link-btn bucket-more"
              onClick={() => setExpanded((s) => ({ ...s, unknown: !s.unknown }))}
            >
              {expanded.unknown ? "Show fewer" : `Show all ${verdict.unknown.length}`}
            </button>
          )}
        </div>
      </section>

      <p className="backline">
        <Link to="/">← Survey another machine</Link> ·{" "}
        <Link to="/catalog">Browse catalog or add an app via Firecrawl →</Link>
      </p>
    </div>
  );
}
