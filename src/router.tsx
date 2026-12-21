import { useEffect, useState } from "react";

export type Route = { name: "home" } | { name: "verdict"; id: string } | { name: "catalog" };

export function parseRoute(path: string): Route {
  if (path === "/catalog" || path.startsWith("/catalog/")) return { name: "catalog" };
  const m = path.match(/^\/s\/([^/]+)\/?$/);
  if (m) return { name: "verdict", id: m[1] };
  return { name: "home" };
}

const EVENT = "survey-navigate";

export function navigate(to: string): void {
  if (window.location.pathname !== to) {
    window.history.pushState({}, "", to);
    window.dispatchEvent(new Event(EVENT));
  }
  window.scrollTo(0, 0);
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener("popstate", on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener(EVENT, on);
    };
  }, []);
  return route;
}

export function Link(props: {
  to: string;
  className?: string;
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <a
      href={props.to}
      className={props.className}
      title={props.title}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(props.to);
      }}
    >
      {props.children}
    </a>
  );
}
