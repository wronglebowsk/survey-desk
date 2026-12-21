import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ConvexProvider, ConvexReactClient } from "convex/react";
import * as Sentry from "@sentry/react";
import App from "./App";
import "./styles.css";

const convexUrl = (import.meta.env.VITE_CONVEX_URL as string | undefined) ?? "";
const convex = new ConvexReactClient(convexUrl);

const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
    environment: import.meta.env.MODE,
  });
}

function Crash() {
  return (
    <div className="crash">
      <h1>Something went wrong on the desk.</h1>
      <p>
        Reload the page. If it keeps happening, the survey link may be wrong — go back to the{" "}
        <a href="/">front desk</a>.
      </p>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Sentry.ErrorBoundary fallback={<Crash />} showDialog={false}>
      <ConvexProvider client={convex}>
        <App />
      </ConvexProvider>
    </Sentry.ErrorBoundary>
  </StrictMode>,
);
