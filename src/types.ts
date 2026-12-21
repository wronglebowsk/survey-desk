export type Config = {
  siteModel: boolean;
  siteModelName: string | null;
  firecrawl: boolean;
  firecrawlMode?: string;
  sentry: boolean;
  appUrl: string | null;
};

export function errText(e: unknown): string {
  if (e && typeof e === "object") {
    const data = (e as { data?: unknown }).data;
    if (typeof data === "string" && data.length > 0) return data;
    if (data && typeof data === "object" && typeof (data as { message?: unknown }).message === "string") {
      return (data as { message: string }).message;
    }
    const msg = (e as { message?: unknown }).message;
    if (typeof msg === "string") return msg.replace(/^Uncaught ConvexError: /, "");
  }
  return String(e);
}

export function fmtDate(ts: number): string {
  try {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  } catch {
    return "";
  }
}
