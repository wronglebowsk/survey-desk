import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import * as Sentry from "@sentry/react";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { Link } from "./router";
import { hasModel, modelArg, type ModelPref } from "./model";
import { errText, fmtDate } from "./types";

/** One-click asks that work for any survey — the first is the hardware suggestion. */
const SUGGEST_PROMPT = "Suggest what I should run on this machine, based on what you measured.";

const SUGGESTIONS = ["What can this machine be?", "What should I run first?", "What was not measured?"];

/** Buckets show this many cards before a "Show all" toggle. */
const BUCKET_LIMIT = 6;

function fmtNum(n: number | null, unit: string): string {
  return n === null ? "not measured" : `${n.toFixed(1)} ${unit}`;
}

export default function Verdict(props: {
  id: string;
  pref: ModelPref | null;
  openModel: () => void;
}) {
  const surveyId = props.id as Id<"surveys">;
  const verdict = useQuery(api.surveys.verdict, { id: surveyId });
  const messages = useQuery(api.chat.list, { surveyId });
  const setRole = useMutation(api.surveys.setRole);
  const ask = useAction(api.desk.ask);
  const explain = useAction(api.desk.explain);

  const [roleDraft, setRoleDraft] = useState<string | null>(null);
  const [roleSaving, setRoleSaving] = useState(false);
  const [roleMsg, setRoleMsg] = useState<string | null>(null);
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

  useEffect(() => {
    if (verdict && roleDraft === null) {
      setRoleDraft(verdict.role ?? verdict.examples[0]?.sentence ?? "");
    }
  }, [verdict, roleDraft]);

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

  // A message typed before the model existed goes out the moment it is added.
  useEffect(() => {
    if (!hasModel(props.pref) || !pendingAsk || asking) return;
    const text = pendingAsk;
    setPendingAsk(null);
    void onAsk(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pref, pendingAsk, asking]);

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

  const draft = roleDraft ?? "";
  const savedRole = (verdict.role ?? "").trim();
  const dirty = draft.trim() !== savedRole;

  async function onSaveRole() {
    setRoleSaving(true);
    setRoleMsg(null);
    try {
      await setRole({ id: surveyId, role: draft });
      setRoleMsg("Role saved.");
    } catch (e) {
      Sentry.captureException(e);
      setRoleMsg(errText(e));
    } finally {
      setRoleSaving(false);
    }
  }

  async function onAsk(q: string) {
    const text = q.trim();
    if (!text || asking) return;
    if (!hasModel(props.pref)) {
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
      await ask({ surveyId, question: text, model: modelArg(props.pref) });
    } catch (e) {
      Sentry.captureException(e);
      setChatError(errText(e));
    } finally {
      setAsking(false);
    }
  }

  const changes: string[] = [];
  if (verdict.previous) {
    const p = verdict.previous;
    const c = verdict;
    if (p.spec.ramGib !== c.spec.ramGib) changes.push(`RAM: ${fmtNum(p.spec.ramGib, "GiB usable")} → ${fmtNum(c.spec.ramGib, "GiB usable")}`);
    if (p.spec.diskGb !== c.spec.diskGb) changes.push(`Disk: ${fmtNum(p.spec.diskGb, "GB")} → ${fmtNum(c.spec.diskGb, "GB")}`);
    if (p.spec.cores !== c.spec.cores) changes.push(`Cores: ${p.spec.cores ?? "not measured"} → ${c.spec.cores ?? "not measured"}`);
    if (p.spec.gpu !== c.spec.gpu) changes.push(`GPU: ${p.spec.gpu === null ? "not measured" : p.spec.gpu ? "present" : "no GPU"} → ${c.spec.gpu === null ? "not measured" : c.spec.gpu ? "present" : "no GPU"}`);
    if (p.counts.fits !== c.counts.fits) changes.push(`Apps that fit: ${p.counts.fits} → ${c.counts.fits} of ${c.counts.catalog}`);
    if (p.counts.unknown !== c.counts.unknown) changes.push(`Could not tell: ${p.counts.unknown} → ${c.counts.unknown}`);
  }

  const modelReady = hasModel(props.pref);
  const modelLine = hasModel(props.pref) ? props.pref.model.trim() : "no model yet";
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
            Suggest what to run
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

        {!modelReady && (
          <div className="model-gate">
            <p>
              {pendingAsk
                ? `Your message is held: “${pendingAsk.slice(0, 120)}”. Add a model and it sends straight away.`
                : "Answers come from a model you add — any OpenAI-compatible endpoint; your key stays in this browser. The verdict below stands on its own without one."}
            </p>
            <button className="btn" onClick={props.openModel}>
              Add a model
            </button>
          </div>
        )}
      </section>

      {verdict.previous && (
        <section className="card previous">
          <div className="card-head">
            <h2>Seen before</h2>
            <span className="badge">
              <Link to={`/s/${verdict.previous.id}`}>earlier survey</Link> ·{" "}
              {fmtDate(verdict.previous.createdAt)}
            </span>
          </div>
          {changes.length > 0 ? (
            <ul className="changes">
              {changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : (
            <p className="muted">No measured change since the earlier survey of this machine.</p>
          )}
        </section>
      )}

      <section className="card narrative">
        <div className="card-head">
          <h2>What this machine can be</h2>
          <span className="badge" title="Who wrote this paragraph">
            {redrafting
              ? "your model is drafting…"
              : narrativeIsTemplate
                ? "code draft — add a model to redraft"
                : `drafted by ${narrativeBy}`}
          </span>
        </div>
        {verdict.narrative ? (
          <p className="narrative-text">{verdict.narrative}</p>
        ) : (
          <p className="muted">The desk is drafting the plain-language verdict…</p>
        )}
        <p className="fineprint">
          Every number in this verdict is computed from the survey; a model may phrase it, never
          invent it. Without a model this paragraph is assembled in code from the same facts — add a
          model to redraft it in prose.
        </p>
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
                <div className="app-needs">{p.needs}</div>
                <div className="plan-notes">
                  {p.replaces.length > 0 && <span>replaces {p.replaces.join(", ")}</span>}
                  {p.requires.length > 0 && (
                    <span className="warn">
                      needs {p.requires.join(", ")} first — infrastructure the catalog does not
                      ship
                    </span>
                  )}
                  {p.depends.length > 0 && <span>depends on {p.depends.join(", ")}</span>}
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

      <section className="card role">
        <div className="card-head">
          <h2>A role it could have</h2>
          <span className="badge">you decide the why — the probe drafts</span>
        </div>
        <input
          className="role-input"
          value={draft}
          onChange={(e) => setRoleDraft(e.target.value)}
          placeholder="e.g. DNS for the whole house; if this is down nothing resolves, so uptime is the whole job."
          maxLength={400}
        />
        <div className="examples">
          {verdict.examples.map((x) => (
            <button
              key={x.sentence}
              className="chip clickable"
              onClick={() => setRoleDraft(x.sentence)}
              title={`example for ${x.name}`}
            >
              {x.sentence}
            </button>
          ))}
        </div>
        <div className="row">
          <button className="btn" disabled={!dirty || roleSaving} onClick={() => void onSaveRole()}>
            {roleSaving ? "Saving…" : "Save this role"}
          </button>
          {!dirty && savedRole && <span className="ok">Saved</span>}
          {roleMsg && !dirty && <span className="muted small">{roleMsg}</span>}
        </div>
      </section>

      <p className="backline">
        <Link to="/">← Survey another machine</Link> · <Link to="/catalog">Browse the catalog</Link>
      </p>
    </div>
  );
}
