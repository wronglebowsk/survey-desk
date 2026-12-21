import { useState } from "react";
import type { ModelPref } from "./model";

export default function ModelPanel(props: {
  pref: ModelPref | null;
  siteModelReady: boolean;
  siteModelName: string | null;
  onSave: (p: ModelPref | null) => void;
  onClose: () => void;
}) {
  const { pref } = props;
  const [baseUrl, setBaseUrl] = useState(pref?.baseUrl ?? "");
  const [model, setModel] = useState(pref?.model ?? "");
  const [apiKey, setApiKey] = useState(pref?.apiKey ?? "");

  const trimmedUrl = baseUrl.trim();
  const urlWarning =
    trimmedUrl.length > 0 && !/^https:\/\//i.test(trimmedUrl)
      ? "Must start with https:// — Convex calls your endpoint from the cloud."
      : null;
  const ready = trimmedUrl.length > 0 && !urlWarning && model.trim().length > 0;

  const save = () => {
    if (!ready) return;
    props.onSave({
      baseUrl: baseUrl.trim(),
      model: model.trim(),
      apiKey: apiKey.trim(),
    });
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Add a model"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="modal">
        <div className="modal-head">
          <h2>{pref ? "Your model" : "Bring your own model"}</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <p className="modal-lede">
          {props.siteModelReady
            ? `This deployment includes a rate-limited demo model (${props.siteModelName ?? "hosted"}) so you can try the desk right away. Add your own HTTPS OpenAI-compatible endpoint below to override it with no demo cap.`
            : "Connect any HTTPS OpenAI-compatible endpoint to get a model-drafted verdict and answers to questions. The verdict itself (fits, misses, could not tell, the plan) is computed in code and works without one."}
        </p>

        <div className="own-fields">
          <label>
            Base URL
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
              spellCheck={false}
              autoComplete="off"
              autoFocus
            />
            {urlWarning && <span className="field-warn">{urlWarning}</span>}
          </label>
          <label>
            Model
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="gpt-4o-mini"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <label>
            API key <span className="optional">(optional if your endpoint has none)</span>
            <input
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="sk-..."
              type="password"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <p className="fineprint">
            The key stays in this browser. It is sent with each request to this site's Convex
            backend, which forwards it to your endpoint for that one call — it is never written to
            the database. The endpoint must be reachable from the public internet: this site calls
            it from Convex's cloud, so a bare localhost URL will not answer (expose it with a
            tunnel — <code>scripts/llm-proxy.mjs</code> in the repo does that).
          </p>
        </div>

        <div className="modal-actions">
          {pref && (
            <button className="btn ghost" onClick={() => props.onSave(null)}>
              Remove model
            </button>
          )}
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn" onClick={save} disabled={!ready}>
            Save model
          </button>
        </div>
      </div>
    </div>
  );
}
