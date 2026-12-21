export type ModelPref =
  | { mode: "default" }
  | { mode: "own"; baseUrl: string; model: string; apiKey: string }
  | { mode: "off" };

const KEY = "surveydesk.model.v1";

export function loadModelPref(): ModelPref {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { mode: "default" };
    const parsed = JSON.parse(raw) as Partial<ModelPref> & { mode?: string };
    if (parsed.mode === "own") {
      return {
        mode: "own",
        baseUrl: String((parsed as { baseUrl?: string }).baseUrl ?? ""),
        model: String((parsed as { model?: string }).model ?? ""),
        apiKey: String((parsed as { apiKey?: string }).apiKey ?? ""),
      };
    }
    if (parsed.mode === "off") return { mode: "off" };
    return { mode: "default" };
  } catch {
    return { mode: "default" };
  }
}

export function saveModelPref(pref: ModelPref): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(pref));
  } catch {
    /* private mode: the preference just does not persist */
  }
}

/** The part of the ask() arguments that comes from the visitor's model choice. */
export function askModelArgs(pref: ModelPref): {
  model?: { baseUrl: string; model: string; apiKey: string };
  noModel?: boolean;
} {
  if (pref.mode === "off") return { noModel: true };
  if (pref.mode === "own" && pref.baseUrl.trim() && pref.model.trim()) {
    return {
      model: {
        baseUrl: pref.baseUrl.trim(),
        model: pref.model.trim(),
        apiKey: pref.apiKey.trim(),
      },
    };
  }
  return {};
}
