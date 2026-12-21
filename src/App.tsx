import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import { Link, useRoute } from "./router";
import Home from "./Home";
import Verdict from "./Verdict";
import Catalog from "./Catalog";
import ModelPanel from "./ModelPanel";
import { loadModelPref, saveModelPref, hasModel, type ModelPref } from "./model";

export default function App() {
  const route = useRoute();
  const config = useQuery(api.config.get);
  const [pref, setPrefState] = useState<ModelPref | null>(() => loadModelPref());
  const [modelOpen, setModelOpen] = useState(false);

  const setPref = (p: ModelPref | null) => {
    setPrefState(p);
    saveModelPref(p);
  };

  const siteUrl =
    (import.meta.env.VITE_CONVEX_SITE_URL as string | undefined) ??
    ((import.meta.env.VITE_CONVEX_URL as string | undefined) ?? "").replace(
      ".convex.cloud",
      ".convex.site",
    );

  const siteModelReady = Boolean(config?.siteModel);
  const siteModelName = config?.siteModelName ?? null;
  const dotMode = hasModel(pref) ? "own" : siteModelReady ? "default" : "none";
  const modelLabel = hasModel(pref)
    ? pref.model.trim()
    : siteModelReady
      ? "demo model · bring yours"
      : "add a model";

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="brand">
            <span className="brand-mark" aria-hidden>
              ◧
            </span>{" "}
            Survey Desk
          </Link>
          <nav className="nav">
            <Link to="/" className="nav-link">
              Front desk
            </Link>
            <Link to="/catalog" className="nav-link">
              Catalog
            </Link>
            <button
              className="model-chip"
              onClick={() => setModelOpen(true)}
              title="Add or change the model that answers questions"
            >
              <span className="dot" data-mode={dotMode} />
              {modelLabel}
            </button>
          </nav>
        </div>
      </header>

      <main>
        {route.name === "home" && <Home siteUrl={siteUrl} />}
        {route.name === "verdict" && (
          <Verdict
            id={route.id}
            pref={pref}
            siteModelReady={siteModelReady}
            siteModelName={siteModelName}
            openModel={() => setModelOpen(true)}
          />
        )}
        {route.name === "catalog" && <Catalog pref={pref} />}
      </main>

      <footer className="footer">
        <div className="footer-inner">
          <span>
            Survey Desk · built for <a href="https://buildbreak.sh/">Build Break 2026</a> · Convex
            + Mastra + Firecrawl + Sentry ·{" "}
            <a href="https://github.com/wronglebowsk/survey-desk">source on GitHub</a>
          </span>
          <span className="footer-note">
            The collector is read-only by construction. Verdicts are computed from your survey and
            the catalog — nothing is guessed.
          </span>
        </div>
      </footer>

      {modelOpen && (
        <ModelPanel
          pref={pref}
          siteModelReady={siteModelReady}
          siteModelName={siteModelName}
          onSave={(p) => {
            setPref(p);
            setModelOpen(false);
          }}
          onClose={() => setModelOpen(false)}
        />
      )}
    </div>
  );
}
