export type ModelPref = { baseUrl: string; model: string; apiKey: string };

const KEY = "surveydesk.model.v1";

/** A configured model, or null when the visitor has not added one yet. */
export function loadModelPref(): ModelPref | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const baseUrl = String(parsed.baseUrl ?? "").trim();
    const model = String(parsed.model ?? "").trim();
    if (!baseUrl || !model) return null;
    return { baseUrl, model, apiKey: String(parsed.apiKey ?? "").trim() };
  } catch {
    return null;
  }
}

export function saveModelPref(pref: ModelPref | null): void {
  try {
    if (pref) window.localStorage.setItem(KEY, JSON.stringify(pref));
    else window.localStorage.removeItem(KEY);
  } catch {
    /* private mode: the preference just does not persist */
  }
}

export function hasModel(pref: ModelPref | null): pref is ModelPref {
  return Boolean(pref && pref.baseUrl.trim() && pref.model.trim());
}

/** The model argument sent with every desk request. */
export function modelArg(pref: ModelPref): { baseUrl: string; model: string; apiKey: string } {
  return {
    baseUrl: pref.baseUrl.trim(),
    model: pref.model.trim(),
    apiKey: pref.apiKey.trim(),
  };
}
