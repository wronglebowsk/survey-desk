import { useState } from "react";
import type { ModelPref } from "./model";

type Config = {
  defaultModel: string | null;
  hasDefaultModel: boolean;
  firecrawl: boolean;
  sentry: boolean;
  appUrl: string | null;
};

export default function ModelPanel(props: {
  pref: ModelPref;
  config: Config | undefined;
  onSave: (p: ModelPref) => void;
  onClose: () => void;
}) {
  const { pref, config } = props;
  const [mode, setMode] = useState<ModelPref["mode"]>(pref.mode);
  const [baseUrl, setBaseUrl] = useState(pref.mode === "own" ? pref.baseUrl : "");
  const [model, setModel] = useState(pref.mode === "own" ? pref.model : "");
  const [apiKey, setApiKey] = useState(pref.mode === "own" ? pref.apiKey : "");

  const save = () => {
    if (mode === "own") {
      props.onSave({
        mode: "own",
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim(),
      });
    } else if (mode === "off") {
      props.onSave({ mode: "off" });
    } else {
      props.onSave({ mode: "default" });
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Model settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="modal">
        <div className="modal-head">
          <h2>Which model answers?</h2>
          <button className="icon-btn" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <p className="modal-lede">
          Survey Desk works with no model at all — the verdict, the buckets and the first-run plan
          come from measured facts. A model adds plain-language verdicts and follow-up answers.
        </p>

        <label className={`choice ${mode === "default" ? "on" : ""}`}>
          <input
            type="radio"
            name="model-mode"
            checked={mode === "default"}
            onChange={() => setMode("default")}
          />
          <span>
            <strong>Use the site's model</strong>
            <em>
              {config?.hasDefaultModel
                ? config.defaultModel
                : "No default model is configured on this deployment."}
            </em>
          </span>
        </label>

        <label className={`choice ${mode === "own" ? "on" : ""}`}>
          <input
            type="radio"
            name="model-mode"
            checked={mode === "own"}
            onChange={() => setMode("own")}
          />
          <span>
            <strong>Bring your own model</strong>
            <em>Any OpenAI-compatible endpoint — your key stays in this browser.</em>
          </span>
        </label>

        {mode === "own" && (
          <div className="own-fields">
            <label>
              Base URL
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://localhost:11434/v1"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <label>
              Model
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="qwen3:8b"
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
              The key is sent with each question to this site's Convex backend, which forwards it
              to your endpoint for that one request. It is never written to the database.
            </p>
          </div>
        )}

        <label className={`choice ${mode === "off" ? "on" : ""}`}>
          <input
            type="radio"
            name="model-mode"
            checked={mode === "off"}
            onChange={() => setMode("off")}
          />
          <span>
            <strong>No model — deterministic answers only</strong>
            <em>Templates assembled from the measured facts.</em>
          </span>
        </label>

        <div className="modal-actions">
          <button className="btn ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn" onClick={save}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
