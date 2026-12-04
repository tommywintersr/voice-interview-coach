// Remembered per-viewer choices (docs/plans/ui-overhaul.md §2.2 R14). JSON in localStorage, every read and write in
// try/catch, so a blocked or full storage only means the choice is not remembered. Search text (`q`) is never stored here.

function storage(): Storage | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

/**
 * The stored value for `key`, or `fallback` when nothing is stored, storage is blocked, the JSON is bad, or the stored
 * value's shape does not match the fallback's (primitive type, or array vs object). `fallback` may be null.
 */
export function readPref<T>(key: string, fallback: T): T {
  try {
    const raw = storage()?.getItem(key);
    if (raw === null || raw === undefined) return fallback;
    const v: unknown = JSON.parse(raw);
    if (v === null || v === undefined) return fallback;
    if (fallback !== null && fallback !== undefined) {
      if (typeof v !== typeof fallback) return fallback;
      if (Array.isArray(fallback) !== Array.isArray(v)) return fallback;
    }
    return v as T;
  } catch {
    return fallback;
  }
}

/** Stores `value` as JSON under `key`; `undefined` or `null` removes the key. Never throws. */
export function writePref(key: string, value: unknown): void {
  try {
    const st = storage();
    if (!st) return;
    if (value === undefined || value === null) st.removeItem(key);
    else st.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable or full: the choice lasts for this page view only */
  }
}
